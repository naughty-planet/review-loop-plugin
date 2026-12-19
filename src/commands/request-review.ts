/**
 * Takes a snapshot of the working tree, has the reviewers in the settings (Codex, agy) review it read-only, and
 * saves and shows the findings with IDs.
 *
 *   bun dist/request-review.mjs [--run <run-id>] [--request <path of the request>] [--model <model>] [--effort <effort>] [--agy-model <model>] [--agy-effort <effort>] [--agy-allow-rule <rule>] [--skip-reviewer <reviewer>] [--timeout-minutes <n>] [--max-rounds <n>]
 *
 * The first round needs a request (`.tmp/review-loop/<run>/1.request.md` by default). From the second round on,
 * the reviewers get the diff since the previous snapshot and the previous dispositions. Multiple reviewers run in
 * parallel on the same prompt, and their findings are merged into one list.
 * If even one fails, the phase becomes review_failed and the loop stops (it does not rerun by itself on an
 * ambiguous failure). Rerunning the same command reuses the results of reviewers that succeeded with the same
 * tree, model and effort, and runs only those that failed.
 * Only when the requester decides so, `--skip-reviewer <reviewer>` lets that round proceed with the remaining
 * reviewers.
 * When agy was stopped by an MCP denial, and only when the requester allows it, `--agy-allow-rule <rule>` adds the
 * rule to that Run's agy.allowRules and reruns (settings are saved when the Run starts, so adding it to the
 * settings file has no effect on a Run in progress).
 * A Run that reached the round limit (max_rounds) is resumed by raising the limit with `--max-rounds <n>`, only
 * when the requester chooses to continue.
 * A Run that is ready to finish or awaiting confirmation also comes back here to have the diff reviewed again when
 * the working tree changed after the review and finish-run does not pass.
 * A Run left in reviewing is taken as interrupted and rerun only when the saved time limit has passed and none of
 * the recorded reviewer pids is alive.
 *
 * The texts passed to the reviewers (the template and the body of perform-code-review) and the JSON schema are
 * embedded in this file at build time.
 * The schema has to be passed to the CLIs as a path, so it is written to the Run's directory before use.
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
 * Phases from which a review can be requested. review_failed redoes the same round. ready_to_finish /
 * awaiting_confirmation are for a new review when the working tree changed after the review and finish-run does
 * not pass (without a way back from here, the Run would be stuck).
 */
export const REVIEWABLE_PHASES: ReadonlySet<RunPhase> = new Set<RunPhase>([
	'implementing',
	'fixing',
	'review_failed',
	'ready_to_finish',
	'awaiting_confirmation',
]);

/**
 * Whether the pid is alive (signal 0). Even past the time limit, a Run is not taken as interrupted while a
 * reviewer is running
 */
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
 * Whether a Run left in reviewing may be rerun on the assumption that the script died midway (failed startup,
 * forced termination).
 * The time limit is the value saved in state at execution time (judging a CLI override by the configured value
 * would mistake a running review for an interrupted one and start the same round twice). If any of the recorded
 * pids is alive, it waits.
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
 * Whether a review may be requested. Checks the raised limit (--max-rounds), the phase and the round limit, and
 * returns the round to request and the state with the raised limit. Returns the reason when it cannot be requested
 * (a max_rounds Run resumes only with --max-rounds, when the requester chose to continue).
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

/** Matches the previous round's findings with their dispositions, in the form passed to the reviewers */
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

/**
 * Reviewers to run in that round. --skip-reviewer accepts only reviewers in the settings, and cannot leave out all
 * of them
 */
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
 * Adds the rules of `--agy-allow-rule` to that Run's agy.allowRules (duplicates are not added). They are saved in
 * state, so they also apply to the remaining rounds.
 * In a Run where agy is not a reviewer, this is rejected as a mistake.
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

/** Whether an earlier successful result may be reused (same tree, same scope, same model and effort) */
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

/** Reviewer settings for this round, with the overrides for the Run (--model and so on) applied */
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

	// Save the time limit in state before using it (so that the rerun check sees the same value)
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
	// Serialise the writes so that parallel reviewers recording their pids do not overwrite each other with an older
	// state
	let stateWrites: Promise<unknown> = Promise.resolve();
	const updateState = (update: (current: typeof state) => typeof state) => {
		const next = stateWrites.then(async () => {
			state = await writeRunState(update(state), workDir);
		});
		stateWrites = next.catch(() => {});
		return next;
	};

	// Any failure after writing reviewing must end in review_failed (a leftover reviewing would block both reruns and
	// the Stop hook)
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
			// Save first, so that a rerun can reuse it even if another reviewer fails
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
	// If the working tree changed during the review, it is unclear which contents the findings refer to (including
	// when a reviewer rewrote it)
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
