/**
 * Run の締め。レビュー済みのスナップショットと作業ツリーが同じことを確かめ、コミットメッセージと変更の一覧を
 * 出して確認待ちにする。`--commit` で `git add -A` → `git commit -F` を行う（リポジトリの git フックはそのまま走る）。
 * autoCommit=false の Run では、確認待ちを経ずに `--commit` はできない。
 *
 *   bun dist/finish-run.mjs [--run <run-id>] [--message-file <path>] [--commit] [--abort]
 *
 * レビュー後の変更が範囲外の記録ファイルへの追記だけなら（対応表の検証がその追記を要求するため、レビュー後に
 * 必ず起きる）レビュー済みとして扱う。それ以外の変更は request-review での再レビューを求める。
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
/** 件名の上限。多くのツールが 72 文字を超える件名を折り返す・切り詰める */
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

/** レビュー後の変更が範囲外の記録ファイルだけか（変更が無い場合は対象外） */
export const isOnlyOutOfScopeRecordChange = (
	changedPaths: readonly string[],
	outOfScopeFile: string,
): boolean =>
	changedPaths.length > 0 &&
	changedPaths.every((path) => path === outOfScopeFile);

/** レビュー済みの本文を先頭にそのまま残した末尾への追記だけを許す（削除・既存行の書き換えは再レビューへ） */
export const isAppendOnlyChange = (before: string, after: string): boolean =>
	after.length > before.length && after.startsWith(before);

/**
 * 締められるか。完了準備（ready_to_finish）か、確認待ち（awaiting_confirmation）での --commit だけを通す。autoCommit=false の
 * Run は、確認待ちを経ずに --commit できない（依頼者が差分を見る前にコミットと push を走らせない）。締められないときは理由を返す。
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
 * `git add -A` でステージし、index のツリーがレビュー済みのツリーと同じことを確かめる。スナップショットは HEAD から作った
 * 一時 index の内容だが、コミットは本物の index から作られる。index に `git add -f` された無視ファイルなど、スナップショットに
 * 含まれない内容が残っていると、レビュー外の内容をコミットしてしまうので止める。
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

/** コミット後に upstream が HEAD と一致するか（post-commit フックなどで push されたか）を報告する文 */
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
				`コミットメッセージがありません: ${messagePath}。review-loop スキルの「コミットメッセージの書き方」に従って書き、${runFileDisplayPath(state.runId, messageName)} に保存してください`,
				`The commit message is missing: ${messagePath}. Write it following the "コミットメッセージの書き方" (how to write commit messages) section of the review-loop skill and save it to ${runFileDisplayPath(state.runId, messageName)}`,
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
