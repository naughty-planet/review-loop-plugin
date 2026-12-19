/**
 * 作業ツリーをスナップショットし、設定のレビュアー（Codex・agy）に読み取り専用でレビューさせ、所見を ID 付きで保存・表示する。
 *
 *   bun dist/request-review.mjs [--run <run-id>] [--request <依頼書のパス>] [--model <model>] [--effort <effort>] [--agy-model <model>] [--agy-effort <effort>] [--agy-allow-rule <ルール>] [--skip-reviewer <reviewer>] [--timeout-minutes <n>] [--max-rounds <n>]
 *
 * 1 回目は依頼書（既定 `.tmp/review-loop/<run>/1.request.md`）が必要。2 回目以降は前回のスナップショットからの
 * 差分と前回の対応表をレビュアーに渡す。レビュアーが複数なら同じ依頼文で並列に動かし、所見を 1 つの一覧にまとめる。
 * 1 人でも失敗したら工程を review_failed にして止める（曖昧な失敗で勝手に再実行しない）。同じコマンドで再実行すると、
 * 同じツリー・同じモデルと effort で成功していたレビュアーの結果は使い回し、失敗したレビュアーだけを動かす。
 * 依頼者が判断したときだけ、`--skip-reviewer <reviewer>` でそのラウンドを残りのレビュアーだけで進められる。
 * agy が MCP の拒否で止まったときは、依頼者が許可したときだけ、`--agy-allow-rule <ルール>` でその Run の agy.allowRules に足して再実行する
 * （設定は Run の開始時に保存するので、設定ファイルへ足しても進行中の Run には効かない）。
 * ラウンド上限に達した Run（max_rounds）は、依頼者が続行を選んだときだけ `--max-rounds <n>` で上限を増やして再開する。
 * 完了準備・確認待ちの Run も、レビュー後に作業ツリーが変わって finish-run が通らないときはここへ戻って差分を再レビューする。
 * reviewing のまま残った Run は、保存した打ち切り時間を過ぎ、記録したレビュアーの pid がどれも生きていないときだけ
 * 中断とみなして再実行する。
 *
 * レビュアーに渡す文面（雛形・perform-code-review の本文）と JSON スキーマはビルド時にこのファイルへ埋め込む。
 * スキーマは CLI にパスで渡す必要があるので、Run のディレクトリに書き出してから使う。
 */
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import reviewerSkill from '../../plugins/review-loop/skills/perform-code-review/SKILL.md' with {
	type: 'text',
};
import reviewSchema from '../assets/review-result.schema.json';
import promptTemplate from '../assets/reviewer-prompt.md' with { type: 'text' };
import {
	describeReviewerConfig,
	LANGUAGE_LABELS,
	REVIEWER_IDS,
	REVIEWER_LABELS,
	type ReviewerId,
	type ReviewLoopConfig,
	resolveConventionFiles,
	reviewerSettings,
} from '../lib/config';
import { DispositionsFileSchema } from '../lib/dispositions';
import { readTextIfExists, writeJson, writeText } from '../lib/fs';
import { createGitRunner, hasDiff, snapshotWorkingTree } from '../lib/git';
import {
	mergeReviewerRuns,
	ReviewResultSchema,
	type ReviewerRun,
	ReviewerRunSchema,
	renderReviewResult,
} from '../lib/review-result';
import { REVIEWERS } from '../lib/reviewers';
import type { ReviewerAttempt } from '../lib/reviewers/types';
import {
	buildReviewerPrompt,
	type PreviousRoundEntry,
	stripFrontmatter,
} from '../lib/reviewer-prompt';
import {
	PHASE_LABELS,
	parseAgyAllowRules,
	parseAgyEffort,
	parseReasoningEffort,
	parseReviewerList,
	type ReviewPids,
	type RunPhase,
	type RunState,
	resolveRepoPath,
	resolveRunState,
	resolveWorkspace,
	roundFileName,
	runFileDisplayPath,
	runFilePath,
	writeRunState,
} from '../lib/state';
import {
	errorMessage,
	parseFlags,
	parseJsonWith,
	parsePositiveInteger,
	scriptCommand,
} from '../lib/util';
import { t } from '../lib/i18n';

const usage = (): string =>
	`Usage: ${scriptCommand('request-review')} [--run <run-id>] [--request <${t('依頼書のパス', 'path to the review request')}>] [--model <model>] [--effort <none|minimal|low|medium|high|xhigh>] [--agy-model <model>] [--agy-effort <low|medium|high|xhigh|max>] [--agy-allow-rule <mcp(${t('サーバー/ツール', 'server/tool')})>[,...]] [--skip-reviewer <${REVIEWER_IDS.join('|')}>[,...]] [--timeout-minutes <n>] [--max-rounds <n>]`;

/**
 * レビューを依頼できる工程。review_failed は同じラウンドのやり直し。ready_to_finish / awaiting_confirmation は、
 * レビュー後に作業ツリーが変わって finish-run が通らないときの再レビュー（ここから戻れないと Run が詰まる）。
 */
export const REVIEWABLE_PHASES: ReadonlySet<RunPhase> = new Set<RunPhase>([
	'implementing',
	'fixing',
	'review_failed',
	'ready_to_finish',
	'awaiting_confirmation',
]);

/** pid が生きているか（signal 0）。打ち切り時間を過ぎていてもレビュアーが動いていれば中断とはみなさない */
export const isProcessAlive = (pid: number): boolean => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

const alivePids = (
	pids: ReviewPids,
	processAlive: (pid: number) => boolean,
): [ReviewerId, number][] =>
	Object.entries(pids).filter(
		(entry): entry is [ReviewerId, number] =>
			entry[1] !== undefined && processAlive(entry[1]),
	);

/**
 * reviewing のまま残った Run を、script が途中で死んだ（起動失敗・強制終了）とみなして再実行してよいか。
 * 打ち切り時間は実行時に state へ保存した値を見る（CLI の上書きを設定値で判定すると、動いている
 * レビューを中断済みと誤判定して同じラウンドを二重に起動する）。記録した pid のどれかが生きていれば待つ。
 */
export const isStaleReviewing = (
	state: RunState,
	now: Date,
	processAlive: (pid: number) => boolean = isProcessAlive,
): boolean =>
	state.phase === 'reviewing' &&
	now.getTime() - Date.parse(state.updatedAt) >
		state.config.timeoutMinutes * 60_000 &&
	alivePids(state.reviewPids, processAlive).length === 0;

const minutesSince = (iso: string, now: Date): number =>
	Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 60_000));

/**
 * レビューを依頼してよいか。上限の延長（--max-rounds）・工程・ラウンドの上限を確かめ、依頼するラウンドと、上限を延ばした
 * state を返す。依頼できないときは理由を返す（max_rounds の Run は、依頼者が続行を選んだときの --max-rounds でだけ再開する）。
 */
export const checkReviewRequest = (input: {
	state: RunState;
	now: Date;
	extendedMaxRounds: number | undefined;
	processAlive?: (pid: number) => boolean;
}):
	| { ok: true; state: RunState; round: number; staleReviewing: boolean }
	| { ok: false; message: string } => {
	const { now, extendedMaxRounds, processAlive = isProcessAlive } = input;
	let state = input.state;
	if (extendedMaxRounds !== undefined) {
		if (extendedMaxRounds <= state.round)
			return {
				ok: false,
				message: t(
					`--max-rounds は現在のラウンド ${state.round} より大きい値にしてください: ${extendedMaxRounds}`,
					`--max-rounds must be greater than the current round ${state.round}: ${extendedMaxRounds}`,
				),
			};
		state = {
			...state,
			config: { ...state.config, maxRounds: extendedMaxRounds },
		};
	}
	const resumable =
		state.phase === 'max_rounds' && extendedMaxRounds !== undefined;
	const staleReviewing = isStaleReviewing(state, now, processAlive);
	if (!REVIEWABLE_PHASES.has(state.phase) && !resumable && !staleReviewing) {
		if (state.phase === 'reviewing') {
			const alive = alivePids(state.reviewPids, processAlive);
			const pidNote =
				alive.length > 0
					? t(
						`${alive.map(([id, pid]) => `${id} の pid ${pid}`).join('、')} が動いています。`,
						`Still running: ${alive.map(([id, pid]) => `${id} (pid ${pid})`).join(', ')}. `,
					)
					: '';
			return {
				ok: false,
				message: t(
					`Run ${state.runId} はレビューを実行中です（開始 ${minutesSince(state.updatedAt, now)} 分前）。${pidNote}完了を待ってください。打ち切り時間 ${state.config.timeoutMinutes} 分を過ぎ、レビュアーがすべて終わっていれば、中断とみなして同じコマンドで再実行できます`,
					`A review is running for Run ${state.runId} (started ${minutesSince(state.updatedAt, now)} min ago). ${pidNote}Wait for it to finish. Once the ${state.config.timeoutMinutes} min timeout has passed and every reviewer has exited, it is treated as interrupted and you can rerun the same command`,
				),
			};
		}
		return {
			ok: false,
			message: t(
				`Run ${state.runId} は「${PHASE_LABELS[state.phase]}」（${state.phase}）のため、レビューを依頼できません。ラウンド上限に達した Run は、依頼者が続行を選んだときだけ --max-rounds <n> で上限を増やして再開できます`,
				`A review cannot be requested for Run ${state.runId}: ${PHASE_LABELS[state.phase]} (${state.phase}). A Run that reached the round limit can be resumed by raising the limit with --max-rounds <n>, only when the user chose to continue`,
			),
		};
	}
	const round = state.round + 1;
	if (round > state.config.maxRounds)
		return {
			ok: false,
			message: t(
				`最大ラウンド数 ${state.config.maxRounds} に達しています。残った所見と対応を依頼者に報告してください`,
				`The maximum of ${state.config.maxRounds} rounds has been reached. Report the remaining findings and their dispositions to the user`,
			),
		};
	return { ok: true, state, round, staleReviewing };
};

const readRunText = async (
	workDir: string,
	runId: string,
	fileName: string,
): Promise<string> => {
	const text = await readTextIfExists(runFilePath(workDir, runId, fileName));
	if (text === null) {
		throw new Error(
			t(
				`ファイルがありません: ${runFileDisplayPath(runId, fileName)}`,
				`File not found: ${runFileDisplayPath(runId, fileName)}`,
			),
		);
	}
	return text;
};

/** 前回ラウンドの所見と対応表を、レビュアーに渡す形に突き合わせる */
export const loadPreviousRound = async (
	workDir: string,
	runId: string,
	round: number,
): Promise<PreviousRoundEntry[]> => {
	const resultName = roundFileName(round, 'result.json');
	const dispositionsName = roundFileName(round, 'dispositions.json');
	const result = parseJsonWith(
		ReviewResultSchema,
		await readRunText(workDir, runId, resultName),
		runFileDisplayPath(runId, resultName),
	);
	const dispositions = parseJsonWith(
		DispositionsFileSchema,
		await readRunText(workDir, runId, dispositionsName),
		runFileDisplayPath(runId, dispositionsName),
	);
	const byId = new Map(dispositions.items.map((item) => [item.id, item]));
	return result.findings.map((finding) => {
		const item = byId.get(finding.id);
		if (!item) {
			throw new Error(
				t(
					`${runFileDisplayPath(runId, dispositionsName)} に ${finding.id} の対応がありません`,
					`${runFileDisplayPath(runId, dispositionsName)} has no disposition for ${finding.id}`,
				),
			);
		}
		return { finding, disposition: item.disposition, note: item.note };
	});
};

export const renderNextStep = (state: RunState, round: number): string =>
	[
		t('### 次の工程', '### Next step'),
		t(
			'1. 各所見を現物（コード・git diff・テストの実行）で検証し、addressed / rejected / out_of_scope に分ける（所見の主張をそのまま信じず、却下も推測でしない）',
			'1. Check each finding against the actual code, git diff and test runs, and classify it as addressed / rejected / out_of_scope (do not take its claims at face value, and do not reject on a guess)',
		),
		t(
			`2. out_of_scope にする所見は、先に ${state.config.outOfScopeFile} の一覧へ、発見元「review-loop ${state.runId} <所見 ID>」の行を追記する（ファイルが無ければ record-dispositions が雛形を作る）`,
			`2. For a finding you mark out_of_scope, first add a row to the list in ${state.config.outOfScopeFile} whose source column is "review-loop ${state.runId} <finding ID>" (if the file does not exist, record-dispositions creates it from a template)`,
		),
		t(
			`3. 対応表を ${runFileDisplayPath(state.runId, roundFileName(round, 'dispositions.json'))} に書き、${scriptCommand('record-dispositions')} --run ${state.runId} を実行する（所見 0 件なら --none）。note は${LANGUAGE_LABELS[state.config.language]}で書く`,
			`3. Write the disposition table to ${runFileDisplayPath(state.runId, roundFileName(round, 'dispositions.json'))} and run ${scriptCommand('record-dispositions')} --run ${state.runId} (with --none if there are no findings). Write the notes in ${LANGUAGE_LABELS[state.config.language]}`,
		),
	].join('\n');

const fileExists = async (path: string): Promise<boolean> => {
	try {
		await access(path);
		return true;
	} catch {
		return false;
	}
};

/** そのラウンドで動かすレビュアー。--skip-reviewer は設定にあるレビュアーだけを、全員は外せない */
export const resolveRoundReviewers = (
	configured: readonly ReviewerId[],
	skipped: readonly ReviewerId[],
): ReviewerId[] => {
	const unknown = skipped.filter((id) => !configured.includes(id));
	if (unknown.length > 0) {
		throw new Error(
			t(
				`--skip-reviewer に、この Run のレビュアー（${configured.join(', ')}）でないものがあります: ${unknown.join(', ')}`,
				`--skip-reviewer contains something that is not a reviewer of this Run (${configured.join(', ')}): ${unknown.join(', ')}`,
			),
		);
	}
	const reviewers = configured.filter((id) => !skipped.includes(id));
	if (reviewers.length === 0) {
		throw new Error(
			t(
				'--skip-reviewer でレビュアーを全員外すことはできません。レビュー無しで進めるなら、Run を --abort してループの外でコミットしてください',
				'--skip-reviewer cannot skip every reviewer. To go on without a review, abort the Run with --abort and commit outside the loop',
			),
		);
	}
	return reviewers;
};

/**
 * `--agy-allow-rule` のルールを、その Run の agy.allowRules に足す（重複は足さない）。state に保存するので、残りのラウンドにも効く。
 * agy がレビュアーでない Run では、付け間違いとして拒否する
 */
export const addAgyAllowRules = (
	state: RunState,
	rules: readonly string[] | undefined,
): RunState => {
	if (rules === undefined) return state;
	if (!state.config.reviewers.includes('agy')) {
		throw new Error(
			t(
				`--agy-allow-rule は agy がレビュアーの Run でだけ使えます（この Run のレビュアー: ${state.config.reviewers.join(', ')}）`,
				`--agy-allow-rule can only be used in a Run that has agy as a reviewer (reviewers of this Run: ${state.config.reviewers.join(', ')})`,
			),
		);
	}
	const { agy } = state.config;
	return {
		...state,
		config: {
			...state.config,
			agy: { ...agy, allowRules: [...new Set([...agy.allowRules, ...rules])] },
		},
	};
};

/** 前に成功した結果を使い回してよいか（同じツリー・同じ範囲・同じモデルと effort） */
export const isReusableRun = (
	run: ReviewerRun,
	expected: Pick<ReviewerRun, 'reviewer' | 'tree' | 'previousTree' | 'model' | 'effort'>,
): boolean =>
	run.reviewer === expected.reviewer &&
	run.tree === expected.tree &&
	run.previousTree === expected.previousTree &&
	run.model === expected.model &&
	run.effort === expected.effort;

const readReusableRun = async (
	path: string,
	expected: Parameters<typeof isReusableRun>[1],
): Promise<ReviewerRun | null> => {
	const text = await readTextIfExists(path);
	if (text === null) return null;
	try {
		const run = parseJsonWith(ReviewerRunSchema, text, path);
		return isReusableRun(run, expected) ? run : null;
	} catch {
		return null;
	}
};

const renderLog = (attempt: ReviewerAttempt, elapsedSeconds: number): string =>
	[
		`$ ${attempt.commandLine}`,
		attempt.process === null
			? t(`起動できませんでした elapsed=${elapsedSeconds}s`, `could not start elapsed=${elapsedSeconds}s`)
			: `exit=${attempt.process.exitCode} timedOut=${attempt.process.timedOut} elapsed=${elapsedSeconds}s`,
		t(
			`結果: ${attempt.outcome.ok ? '成功' : `失敗: ${attempt.outcome.message}`}`,
			`Result: ${attempt.outcome.ok ? 'success' : `failure: ${attempt.outcome.message}`}`,
		),
		...attempt.notes,
		'',
		'--- stderr ---',
		attempt.process?.stderr ?? '',
		'--- stdout ---',
		attempt.process?.stdout ?? '',
		'',
	].join('\n');

/** Run ごとの上書き（--model など）を重ねた、このラウンドのレビュアーの設定 */
const roundReviewerConfig = (
	config: ReviewLoopConfig,
	values: ReadonlyMap<string, string>,
): Pick<ReviewLoopConfig, 'codex' | 'agy'> => ({
	codex: {
		model: values.get('--model') ?? config.codex.model,
		reasoningEffort:
			parseReasoningEffort(values.get('--effort')) ??
			config.codex.reasoningEffort,
	},
	agy: {
		...config.agy,
		model: values.get('--agy-model') ?? config.agy.model,
		effort: parseAgyEffort(values.get('--agy-effort')) ?? config.agy.effort,
	},
});

export const main = async (args: readonly string[]): Promise<void> => {
	const { values } = parseFlags(args, {
		valueFlags: [
			'--run',
			'--request',
			'--model',
			'--effort',
			'--agy-model',
			'--agy-effort',
			'--agy-allow-rule',
			'--skip-reviewer',
			'--timeout-minutes',
			'--max-rounds',
		],
		usage: usage(),
	});
	const { root, workDir } = await resolveWorkspace();
	const now = new Date();
	const checked = checkReviewRequest({
		state: await resolveRunState(values.get('--run'), workDir),
		now,
		extendedMaxRounds: parsePositiveInteger(
			values.get('--max-rounds'),
			'--max-rounds',
		),
	});
	if (!checked.ok) throw new Error(checked.message);
	let state = addAgyAllowRules(
		checked.state,
		parseAgyAllowRules(values.get('--agy-allow-rule')),
	);
	const { round, staleReviewing } = checked;
	const reviewerIds = resolveRoundReviewers(
		state.config.reviewers,
		parseReviewerList(values.get('--skip-reviewer'), '--skip-reviewer') ?? [],
	);
	const reviewerConfig = roundReviewerConfig(state.config, values);
	if (staleReviewing) {
		console.log(
			t(
				`注意: 前回のレビューが reviewing のまま打ち切り時間（${state.config.timeoutMinutes} 分）を過ぎ、レビュアーも終わっていました（開始 ${minutesSince(state.updatedAt, now)} 分前）。中断とみなして再実行します`,
				`Warning: the previous review was still marked as reviewing after the timeout (${state.config.timeoutMinutes} min), and its reviewers had exited (started ${minutesSince(state.updatedAt, now)} min ago). Treating it as interrupted and rerunning`,
			),
		);
	}

	const git = createGitRunner(root);
	const tree = await snapshotWorkingTree(git);
	if (!(await hasDiff(git, 'HEAD', tree))) {
		throw new Error(
			t(
				'レビュー対象の変更がありません（HEAD と作業ツリーが同じ内容です）',
				'There are no changes to review (the working tree is the same as HEAD)',
			),
		);
	}
	const previousTree =
		round === 1 ? null : (state.snapshots[String(state.round)] ?? null);
	if (round > 1 && previousTree === null) {
		throw new Error(
			t(`ラウンド ${state.round} のスナップショットが状態ファイルにありません`, `The state file has no snapshot for round ${state.round}`),
		);
	}
	if (previousTree !== null && !(await hasDiff(git, previousTree, tree))) {
		throw new Error(
			t(
				'前回のレビューから作業ツリーに変更がありません。対応表で addressed にした所見の修正が入っているか確認してください',
				'The working tree has not changed since the previous review. Check that the fixes for the findings marked addressed are in place',
			),
		);
	}

	const defaultRequestName = roundFileName(1, 'request.md');
	const requestArg = values.get('--request');
	const requestPath =
		requestArg === undefined
			? runFilePath(workDir, state.runId, defaultRequestName)
			: resolveRepoPath(root, requestArg);
	const requestText = await readTextIfExists(requestPath);
	if (requestText === null) {
		throw new Error(
			t(
				`依頼書がありません: ${requestPath}。write-review-request スキルを --out ${runFileDisplayPath(state.runId, defaultRequestName)} --language ${state.config.language} で実行してください`,
				`The review request is missing: ${requestPath}. Run the write-review-request skill with --out ${runFileDisplayPath(state.runId, defaultRequestName)} --language ${state.config.language}`,
			),
		);
	}
	const request = requestText.trim();
	if (request === '') {
		throw new Error(t(`依頼書が空です: ${requestPath}`, `The review request is empty: ${requestPath}`));
	}

	const previousRound =
		previousTree === null
			? []
			: await loadPreviousRound(workDir, state.runId, state.round);
	const prompt = buildReviewerPrompt(promptTemplate, {
		runId: state.runId,
		round,
		tree,
		previousTree,
		request,
		previousRound,
		reviewerGuide: stripFrontmatter(reviewerSkill),
		conventionFiles: await resolveConventionFiles(state.config, (path) =>
			fileExists(join(root, path)),
		),
		language: state.config.language,
		lintCommand: state.config.lintCommand,
		testCommand: state.config.testCommand,
	});
	const promptName = roundFileName(round, 'prompt.md');
	await writeText(runFilePath(workDir, state.runId, promptName), prompt);
	const schemaPath = runFilePath(
		workDir,
		state.runId,
		'review-result.schema.json',
	);
	await writeJson(schemaPath, reviewSchema);

	const timeoutMinutes =
		parsePositiveInteger(
			values.get('--timeout-minutes'),
			'--timeout-minutes',
		) ?? state.config.timeoutMinutes;

	const outputName = (id: ReviewerId) => roundFileName(round, `${id}.output.json`);
	const logName = (id: ReviewerId) => roundFileName(round, `${id}.log`);
	const reused = new Map<ReviewerId, ReviewerRun>();
	for (const id of reviewerIds) {
		const run = await readReusableRun(
			runFilePath(workDir, state.runId, outputName(id)),
			{ reviewer: id, tree, previousTree, ...reviewerSettings(reviewerConfig, id) },
		);
		if (run !== null) reused.set(id, run);
	}
	const pending = reviewerIds.filter((id) => !reused.has(id));

	// 打ち切り時間は state に保存してから使う（再実行の判定が同じ値を見るため）
	state = await writeRunState(
		{
			...state,
			phase: 'reviewing',
			lastError: null,
			reviewPids: {},
			config: { ...state.config, timeoutMinutes },
		},
		workDir,
	);
	// 並列のレビュアーが pid を書くとき、互いの書き込みを古い state で上書きしないよう 1 本に並べる
	let stateWrites: Promise<unknown> = Promise.resolve();
	const updateState = (update: (current: typeof state) => typeof state) => {
		const next = stateWrites.then(async () => {
			state = await writeRunState(update(state), workDir);
		});
		stateWrites = next.catch(() => {});
		return next;
	};

	// reviewing を書いた後の失敗は、必ず review_failed にして止める（reviewing が残ると再実行も Stop フックも詰まる）
	const fail = async (message: string): Promise<never> => {
		await stateWrites;
		await writeRunState(
			{ ...state, phase: 'review_failed', lastError: message, reviewPids: {} },
			workDir,
		);
		throw new Error(
			t(
				`${message}\n原因を確かめてから対処してください。上の理由に対処が書かれていなければ、同じコマンドで再実行するか、依頼者に報告します（成功したレビュアーの結果は、作業ツリーを変えなければ再実行で使い回します）`,
				`${message}\nFind the cause before acting. If the reason above does not say what to do, rerun the same command or report to the user (results from reviewers that succeeded are reused in a rerun as long as the working tree does not change)`,
			),
		);
	};

	console.log(
		t(
			`レビューを依頼します（Run ${state.runId} / ラウンド ${round} / 打ち切り ${timeoutMinutes} 分）`,
			`Requesting a review (Run ${state.runId} / round ${round} / timeout ${timeoutMinutes} min)`,
		),
	);
	for (const id of reviewerIds) {
		console.log(
			`- ${describeReviewerConfig(reviewerConfig, id)}${reused.has(id) ? t(
				': 前回の成功した結果を使い回す',
				': reusing the previous successful result',
			) : ''}`,
		);
	}
	if (pending.includes('agy') && state.config.agy.allowRules.length > 0) {
		console.log(t(
			`- agy に渡す許可ルール: ${state.config.agy.allowRules.join(', ')}`,
			`- Permission rules passed to agy: ${state.config.agy.allowRules.join(', ')}`,
		));
	}
	const skipped = state.config.reviewers.filter((id) => !reviewerIds.includes(id));
	if (skipped.length > 0) {
		console.log(t(
			`- 今回は外す: ${skipped.map((id) => REVIEWER_LABELS[id]).join('、')}`,
			`- Skipped this time: ${skipped.map((id) => REVIEWER_LABELS[id]).join(', ')}`,
		));
	}

	const attempts = await Promise.all(
		pending.map(async (id) => {
			const { model, effort } = reviewerSettings(reviewerConfig, id);
			const startedAt = Date.now();
			let attempt: ReviewerAttempt;
			try {
				attempt = await REVIEWERS[id].run({
					repoRoot: root,
					git,
					tree,
					prompt,
					promptDisplayPath: runFileDisplayPath(state.runId, promptName),
					schemaPath,
					filePrefix: runFilePath(workDir, state.runId, roundFileName(round, id)),
					model,
					effort,
					timeoutMinutes,
					agy: {
						readPaths: state.config.agy.readPaths,
						linkPaths: state.config.agy.linkPaths,
						allowRules: state.config.agy.allowRules,
					},
					onSpawn: (pid) =>
						updateState((current) => ({
							...current,
							reviewPids: { ...current.reviewPids, [id]: pid },
						})),
				});
			} catch (error) {
				attempt = {
					commandLine: id,
					process: null,
					notes: [],
					outcome: { ok: false, message: errorMessage(error) },
				};
			}
			const elapsedSeconds = Math.round((Date.now() - startedAt) / 1000);
			let logError: string | null = null;
			try {
				await writeText(
					runFilePath(workDir, state.runId, logName(id)),
					renderLog(attempt, elapsedSeconds),
				);
			} catch (error) {
				logError = t(`ログを書けません: ${errorMessage(error)}`, `cannot write the log: ${errorMessage(error)}`);
			}
			if (!attempt.outcome.ok) {
				return { id, ok: false as const, message: attempt.outcome.message };
			}
			const run: ReviewerRun = {
				reviewer: id,
				tree,
				previousTree,
				model,
				effort,
				reviewedAt: new Date().toISOString(),
				elapsedSeconds,
				output: attempt.outcome.output,
			};
			// 他のレビュアーが失敗しても、再実行で使い回せるよう先に保存する
			await writeJson(runFilePath(workDir, state.runId, outputName(id)), run);
			if (logError !== null) console.log(t(
				`注意: ${REVIEWER_LABELS[id]} の${logError}`,
				`Warning: ${REVIEWER_LABELS[id]}: ${logError}`,
			));
			return { id, ok: true as const, run };
		}),
	);

	const failures = attempts.filter((attempt) => !attempt.ok);
	if (failures.length > 0) {
		return fail(
			[
				t(`レビューに失敗したレビュアーがあります（ラウンド ${round}）:`, `Some reviewers failed (round ${round}):`),
				...failures.map(
					(failure) =>
						t(
							`- ${REVIEWER_LABELS[failure.id]}: ${failure.message}（ログ: ${runFileDisplayPath(state.runId, logName(failure.id))}）`,
							`- ${REVIEWER_LABELS[failure.id]}: ${failure.message} (log: ${runFileDisplayPath(state.runId, logName(failure.id))})`,
						),
				),
			].join('\n'),
		);
	}
	// レビュー中に作業ツリーが変わったら、所見がどの内容に対するものか分からない（レビュアーが書き換えた場合も含む）
	if ((await snapshotWorkingTree(git)) !== tree) {
		return fail(
			t(
				'レビュー中に作業ツリーが変わりました。レビューの間は作業ツリーを変えずに、同じコマンドで再実行してください',
				'The working tree changed during the review. Rerun the same command, and do not change the working tree while the review is running',
			),
		);
	}

	const runs = reviewerIds.map((id) => {
		const run =
			reused.get(id) ?? attempts.find((attempt) => attempt.id === id && attempt.ok)?.run;
		if (run === undefined) throw new Error(t(`${id} の結果がありません`, `No result for ${id}`));
		return run;
	});
	const result = mergeReviewerRuns(runs, {
		runId: state.runId,
		round,
		tree,
		previousTree,
		reviewedAt: new Date().toISOString(),
	});
	await writeJson(
		runFilePath(workDir, state.runId, roundFileName(round, 'result.json')),
		result,
	);
	await stateWrites;
	await writeRunState(
		{
			...state,
			phase: 'triaging',
			round,
			snapshots: { ...state.snapshots, [String(round)]: tree },
			reviewPids: {},
			lastError: null,
		},
		workDir,
	);
	const elapsed = runs
		.map((run) => t(
			`${REVIEWER_LABELS[run.reviewer]} ${run.elapsedSeconds} 秒`,
			`${REVIEWER_LABELS[run.reviewer]} ${run.elapsedSeconds} s`,
		))
		.join(' / ');
	console.log(t(`レビューが終わりました（所要 ${elapsed}）`, `The review is done (took ${elapsed})`));
	console.log('');
	console.log(renderReviewResult(result));
	console.log('');
	console.log(renderNextStep(state, round));
};
