/**
 * Wraps up a Run. Checks that the reviewed snapshot and the working tree are the same, shows the commit message
 * and the list of changes, and waits for confirmation. `--commit` runs `git add -A` → `git commit -F` (the
 * repository's git hooks run as usual).
 * In a Run with autoCommit=false, `--commit` is not possible without going through the confirmation first.
 *
 *   bun dist/finish-run.mjs [--run <run-id>] [--message-file <path>] [--commit] [--abort]
 *
 * If the only changes since the review are additions to the out-of-scope record file, they count as reviewed
 * (validating the dispositions requires those additions, so they always come after the review). Any other change
 * requires a new review with request-review.
 */
import { readTextIfExists } from '../lib/fs';
import {
	createGitRunner,
	getDiffStat,
	getStatusShort,
	listChangedPaths,
	type RunGit,
	readTreeFile,
	revParse,
	runGitOrThrow,
	snapshotWorkingTree,
	writeIndexTree,
} from '../lib/git';
import {
	PHASE_LABELS,
	type RunPhase,
	resolveRepoPath,
	resolveRunState,
	resolveWorkspace,
	runFileDisplayPath,
	runFilePath,
	TERMINAL_PHASES,
	writeRunState,
} from '../lib/state';
import { parseFlags, scriptCommand } from '../lib/util';
import { t } from '../lib/i18n';

const usage = (): string =>
	`Usage: ${scriptCommand('finish-run')} [--run <run-id>] [--message-file <path>] [--commit] [--abort]`;
/** Maximum length of the subject. Many tools wrap or truncate subjects longer than 72 characters */
const SUBJECT_MAX_LENGTH = 72;

export const validateCommitMessage = (message: string): string[] => {
	const problems: string[] = [];
	const lines = message.replace(/\r\n/g, '\n').split('\n');
	const subject = lines[0]?.trim() ?? '';
	if (subject === '') {
		problems.push(t('件名（1 行目）が空です', 'The subject (first line) is empty'));
	}
	if (subject.length > SUBJECT_MAX_LENGTH) {
		problems.push(
			t(
				`件名が ${SUBJECT_MAX_LENGTH} 文字を超えています（${subject.length} 文字）`,
				`The subject is longer than ${SUBJECT_MAX_LENGTH} characters (${subject.length})`,
			),
		);
	}
	if (lines.length > 1 && lines[1]?.trim() !== '') {
		problems.push(t('件名と本文の間に空行が必要です', 'A blank line is required between the subject and the body'));
	}
	return problems;
};

/**
 * Whether the out-of-scope record file is the only change since the review (not applicable when there are no
 * changes)
 */
export const isOnlyOutOfScopeRecordChange = (
	changedPaths: readonly string[],
	outOfScopeFile: string,
): boolean =>
	changedPaths.length > 0 &&
	changedPaths.every((path) => path === outOfScopeFile);

/**
 * Allows only additions at the end that keep the reviewed text unchanged at the start (deleting or rewriting
 * existing lines needs a new review)
 */
export const isAppendOnlyChange = (before: string, after: string): boolean =>
	after.length > before.length && after.startsWith(before);

/**
 * Whether the Run can be finished. Only ready_to_finish, or --commit while awaiting_confirmation, goes through. A
 * Run with autoCommit=false cannot --commit without going through the confirmation (so that commit and push do not
 * run before the requester sees the diff). Returns the reason when it cannot be finished.
 */
export const checkFinishable = (input: {
	runId: string;
	phase: RunPhase;
	commit: boolean;
	autoCommit: boolean;
}): string | null => {
	const canFinish =
		input.phase === 'ready_to_finish' ||
		(input.phase === 'awaiting_confirmation' && input.commit);
	if (!canFinish)
		return t(
			`Run ${input.runId} は「${PHASE_LABELS[input.phase]}」（${input.phase}）のため締められません。対応すべき所見が無くなった（ready_to_finish）後に実行してください`,
			`Run ${input.runId} cannot be finished yet: ${PHASE_LABELS[input.phase]} (${input.phase}). Run this after no findings need action (ready_to_finish)`,
		);
	if (
		input.commit &&
		!input.autoCommit &&
		input.phase !== 'awaiting_confirmation'
	)
		return t(
			'autoCommit=false の Run は確認待ちを経ずにコミットできません。先に --commit 無しで実行し、依頼者の承認を得てください',
			'A Run with autoCommit=false cannot commit without waiting for confirmation. Run this without --commit first and get the user\'s approval',
		);
	return null;
};

/**
 * Stages with `git add -A` and checks that the tree of the index is the same as the reviewed tree. The snapshot is
 * the contents of a temporary index made from HEAD, but the commit is made from the real index. If the index holds
 * contents missing from the snapshot, such as an ignored file added with `git add -f`, unreviewed contents would
 * be committed, so it stops.
 */
export const stageReviewedTree = async (
	git: RunGit,
	tree: string,
): Promise<void> => {
	await runGitOrThrow(git, ['add', '-A']);
	const stagedTree = await writeIndexTree(git);
	if (stagedTree !== tree) {
		throw new Error(
			t(
				`ステージした内容（${stagedTree.slice(0, 12)}）がレビュー済みのツリー（${tree.slice(0, 12)}）と一致しないため、コミットを中止しました。git add -f で追加された無視ファイルなど、スナップショットに含まれない内容が index にあります。git status で確かめて index から外し、再実行してください（git add -A は実行済みです）`,
				`The commit was cancelled because the staged content (${stagedTree.slice(0, 12)}) does not match the reviewed tree (${tree.slice(0, 12)}). The index contains something that is not in the snapshot, such as an ignored file added with git add -f. Check with git status, remove it from the index, and run this again (git add -A has already been run)`,
			),
		);
	}
};

/**
 * Message reporting whether upstream matches HEAD after the commit (whether a post-commit hook or the like has
 * pushed)
 */
export const describePushState = (
	upstream: { exitCode: number; stdout: string },
	headAfter: string,
): string =>
	upstream.exitCode !== 0
		? t('upstream が未設定のため push の確認はできません', 'cannot check, because no upstream is set')
		: upstream.stdout.trim() === headAfter
			? t('push 済み（upstream が HEAD と一致）', 'pushed (upstream matches HEAD)')
			: t(
				`upstream（${upstream.stdout.trim().slice(0, 12)}）が HEAD と一致しません。push されていない可能性があります。git status -sb で確かめてください`,
				`upstream (${upstream.stdout.trim().slice(0, 12)}) does not match HEAD. The commit may not have been pushed. Check with git status -sb`,
			);

export const main = async (args: readonly string[]): Promise<void> => {
	const { values, switches } = parseFlags(args, {
		valueFlags: ['--run', '--message-file'],
		switchFlags: ['--commit', '--abort'],
		usage: usage(),
	});
	const { root, workDir } = await resolveWorkspace();
	const state = await resolveRunState(values.get('--run'), workDir);

	if (switches.has('--abort')) {
		if (switches.has('--commit')) throw new Error(usage());
		if (TERMINAL_PHASES.has(state.phase)) {
			throw new Error(
				t(
					`Run ${state.runId} は既に「${PHASE_LABELS[state.phase]}」です`,
					`Run ${state.runId} is already ${PHASE_LABELS[state.phase]}`,
				),
			);
		}
		await writeRunState({ ...state, phase: 'aborted' }, workDir);
		console.log(
			t(
				`Run ${state.runId} を中止しました。作業ツリーはそのままです（${runFileDisplayPath(state.runId, '')} の証跡も残ります）`,
				`Aborted Run ${state.runId}. The working tree is unchanged (the records in ${runFileDisplayPath(state.runId, '')} are kept too)`,
			),
		);
		return;
	}

	const commit = switches.has('--commit');
	const notFinishable = checkFinishable({
		runId: state.runId,
		phase: state.phase,
		commit,
		autoCommit: state.config.autoCommit,
	});
	if (notFinishable !== null) throw new Error(notFinishable);

	const messageName = 'commit-message.txt';
	const messageArg = values.get('--message-file');
	const messagePath =
		messageArg === undefined
			? runFilePath(workDir, state.runId, messageName)
			: resolveRepoPath(root, messageArg);
	const message = await readTextIfExists(messagePath);
	if (message === null) {
		throw new Error(
			t(
				`コミットメッセージがありません: ${messagePath}。review-loop スキルの「Writing the commit message」に従って書き、${runFileDisplayPath(state.runId, messageName)} に保存してください`,
				`The commit message is missing: ${messagePath}. Write it following the "Writing the commit message" section of the review-loop skill and save it to ${runFileDisplayPath(state.runId, messageName)}`,
			),
		);
	}
	const problems = validateCommitMessage(message);
	if (problems.length > 0) {
		throw new Error(
			[
				t('コミットメッセージに問題があります:', 'The commit message has problems:'),
				...problems.map((p) => `- ${p}`),
			].join('\n'),
		);
	}

	const outOfScopeFile = state.config.outOfScopeFile;
	const git = createGitRunner(root);
	const reviewedTree = state.snapshots[String(state.round)];
	if (!reviewedTree) {
		throw new Error(
			t(`ラウンド ${state.round} のスナップショットが状態ファイルにありません`, `The state file has no snapshot for round ${state.round}`),
		);
	}
	const tree = await snapshotWorkingTree(git);
	let reviewNote: string;
	if (tree === reviewedTree) {
		reviewNote = t('レビュー済みの内容と作業ツリーは一致しています。', 'The working tree matches the reviewed content. ');
	} else {
		const changedPaths = await listChangedPaths(git, reviewedTree, tree);
		if (!isOnlyOutOfScopeRecordChange(changedPaths, outOfScopeFile)) {
			throw new Error(
				t(
					`レビュー後に作業ツリーが変わっています（${changedPaths.join(', ')}）。${scriptCommand('request-review')} --run ${state.runId} で変更分を再レビューしてください`,
					`The working tree changed after the review (${changedPaths.join(', ')}). Have the changes reviewed again with ${scriptCommand('request-review')} --run ${state.runId}`,
				),
			);
		}
		const before =
			(await readTreeFile(git, reviewedTree, outOfScopeFile)) ?? '';
		const after = await readTreeFile(git, tree, outOfScopeFile);
		if (after === null || !isAppendOnlyChange(before, after)) {
			throw new Error(
				t(
					`${outOfScopeFile} がレビュー後に追記以外の形で変わっています（削除、または既存の内容の書き換え）。${scriptCommand('request-review')} --run ${state.runId} で変更分を再レビューしてください`,
					`${outOfScopeFile} changed after the review in a way other than appending (it was deleted, or existing content was rewritten). Have the changes reviewed again with ${scriptCommand('request-review')} --run ${state.runId}`,
				),
			);
		}
		reviewNote = t(
			`レビュー後の変更は ${outOfScopeFile} の末尾への追記だけなので、レビュー済みとして扱います。`,
			`The only change after the review is content appended to ${outOfScopeFile}, so it is treated as reviewed. `,
		);
	}

	if (!commit) {
		await writeRunState({ ...state, phase: 'awaiting_confirmation' }, workDir);
		console.log(
			[
				t(
					`Run ${state.runId}: ${reviewNote}コミットの確認待ちにしました。`,
					`Run ${state.runId}: ${reviewNote}Now waiting for commit confirmation.`,
				),
				'',
				t('### コミットメッセージ', '### Commit message'),
				'```',
				message.trimEnd(),
				'```',
				'',
				t('### 変更ファイル（git status --short）', '### Changed files (git status --short)'),
				await getStatusShort(git),
				'',
				t('### 差分の統計（HEAD との比較）', '### Diff statistics (compared with HEAD)'),
				await getDiffStat(git, 'HEAD', tree),
				'',
				state.config.autoCommit
					? t(
						`autoCommit=true のため、続けて ${scriptCommand('finish-run')} --run ${state.runId} --commit を実行してください。`,
						`autoCommit=true, so go on to run ${scriptCommand('finish-run')} --run ${state.runId} --commit.`,
					)
					: t(
						`上の内容を応答の本文で依頼者に見せ、承認を選択肢（AskUserQuestion の「コミットする」「コミットしない」）で取ってから、${scriptCommand('finish-run')} --run ${state.runId} --commit を実行してください（選択肢を出せない環境では文章で尋ね、承認待ちでターンを終えてよいです）。`,
						`Show the content above to the user in the body of your reply, get their approval with a choice (AskUserQuestion with "Commit" and "Don't commit"), then run ${scriptCommand('finish-run')} --run ${state.runId} --commit (where choices cannot be shown, ask in text; you may end the turn while waiting for approval).`,
					),
			].join('\n'),
		);
		return;
	}

	const headBefore = await revParse(git, 'HEAD');
	await stageReviewedTree(git, tree);
	const commitResult = await git(['commit', '-F', messagePath]);
	const hookOutput = `${commitResult.stdout}${commitResult.stderr}`.trim();
	if (commitResult.exitCode !== 0) {
		await writeRunState(
			{
				...state,
				lastError: t(
					`git commit が失敗しました（exit ${commitResult.exitCode}）`,
					`git commit failed (exit ${commitResult.exitCode})`,
				),
			},
			workDir,
		);
		throw new Error(
			t(
				`git commit が失敗しました（exit ${commitResult.exitCode}）。pre-commit フック等の出力:\n${hookOutput}`,
				`git commit failed (exit ${commitResult.exitCode}). Output from the pre-commit hook and so on:\n${hookOutput}`,
			),
		);
	}
	const headAfter = await revParse(git, 'HEAD');
	if (headAfter === headBefore) {
		throw new Error(
			t('git commit は終了しましたが、新しいコミットが作られていません', 'git commit finished, but no new commit was created'),
		);
	}
	const pushNote = state.config.checkPushAfterCommit
		? describePushState(
				await git(['rev-parse', '--verify', '--quiet', '@{u}']),
				headAfter,
			)
		: null;
	await writeRunState(
		{ ...state, phase: 'done', commitSha: headAfter, lastError: null },
		workDir,
	);
	console.log(
		[
			t(
				`Run ${state.runId} を完了しました。コミット ${headAfter.slice(0, 12)}`,
				`Finished Run ${state.runId}. Commit ${headAfter.slice(0, 12)}`,
			),
			...(pushNote === null ? [] : [`- push: ${pushNote}`]),
			t('- git commit の出力:', '- Output of git commit:'),
			...hookOutput.split('\n').map((line) => `    ${line}`),
		].join('\n'),
	);
};
