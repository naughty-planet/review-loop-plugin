/**
 * Starts a review-loop Run (creates `.tmp/review-loop/<run>/state.json`).
 *
 *   bun dist/start-run.mjs --task "<one line>" [--reviewers <codex,agy>] [--model <model>] [--effort <effort>] [--agy-model <model>] [--agy-effort <effort>] [--language <ja|en>] [--max-rounds <n>] [--auto-commit <true|false>] [--timeout-minutes <n>]
 *
 * `--model` / `--effort` override the settings for Codex, and `--agy-model` / `--agy-effort` those for agy.
 *
 * No new Run is created while one is in progress (it would be ambiguous which Run the Stop hook watches).
 * Uncommitted changes at the start are included in both the review and the commit, so they are listed with a
 * warning.
 * The Claude Code session ID (CLAUDE_CODE_SESSION_ID) is recorded in the Run so that the Stop hook does not hold
 * back another session's Run.
 */
import { type ReviewLoopConfig, describeConfig, loadConfig } from '../lib/config';
import {
	createGitRunner,
	getStatusShort,
	isIgnored,
	revParse,
} from '../lib/git';
import {
	buildRunId,
	CLAUDE_SESSION_ID_ENV,
	ensureWorkDir,
	findActiveRuns,
	listRunStates,
	PHASE_LABELS,
	parseAgyEffort,
	parseLanguage,
	parseReasoningEffort,
	parseReviewerList,
	type RunState,
	roundFileName,
	runFileDisplayPath,
	STATE_FILE_NAME,
	WORK_DIR_RELATIVE,
	resolveWorkspace,
	writeRunState,
} from '../lib/state';
import {
	parseBooleanValue,
	parseFlags,
	parsePositiveInteger,
	scriptCommand,
} from '../lib/util';
import { t } from '../lib/i18n';

const usage = (): string =>
	`Usage: ${scriptCommand('start-run')} --task "<${t('一言', 'summary')}>" [--reviewers <codex,agy>] [--model <model>] [--effort <none|minimal|low|medium|high|xhigh>] [--agy-model <model>] [--agy-effort <low|medium|high|xhigh|max>] [--language <ja|en>] [--max-rounds <n>] [--auto-commit <true|false>] [--timeout-minutes <n>]`;

export const buildInitialState = (input: {
	runId: string;
	task: string;
	baseCommit: string;
	config: ReviewLoopConfig;
	sessionId: string | null;
	now: Date;
}): RunState => ({
	runId: input.runId,
	task: input.task,
	startedAt: input.now.toISOString(),
	updatedAt: input.now.toISOString(),
	baseCommit: input.baseCommit,
	phase: 'implementing',
	round: 0,
	snapshots: {},
	config: input.config,
	paused: false,
	sessionId: input.sessionId,
	reviewPids: {},
	commitSha: null,
	lastError: null,
});

export const main = async (args: readonly string[]): Promise<void> => {
	const { values } = parseFlags(args, {
		valueFlags: [
			'--task',
			'--reviewers',
			'--model',
			'--effort',
			'--agy-model',
			'--agy-effort',
			'--language',
			'--max-rounds',
			'--auto-commit',
			'--timeout-minutes',
		],
		usage: usage(),
	});
	const task = values.get('--task')?.trim();
	if (!task) throw new Error(usage());
	const { root, workDir } = await resolveWorkspace();
	const config = await loadConfig(root, {
		reviewers: parseReviewerList(values.get('--reviewers')),
		codex: {
			model: values.get('--model'),
			reasoningEffort: parseReasoningEffort(values.get('--effort')),
		},
		agy: {
			model: values.get('--agy-model'),
			effort: parseAgyEffort(values.get('--agy-effort')),
		},
		language: parseLanguage(values.get('--language')),
		maxRounds: parsePositiveInteger(values.get('--max-rounds'), '--max-rounds'),
		autoCommit: parseBooleanValue(values.get('--auto-commit'), '--auto-commit'),
		timeoutMinutes: parsePositiveInteger(
			values.get('--timeout-minutes'),
			'--timeout-minutes',
		),
	});

	const { states, invalid } = await listRunStates(workDir);
	// Starting while ignoring unreadable state files could overlook a Run in progress and start a second one
	if (invalid.length > 0) {
		throw new Error(
			t(
				`読めない状態ファイルがあります（${invalid.join(', ')}）。ファイルを直すか退避してから開始してください`,
				`Some state files cannot be read (${invalid.join(', ')}). Fix or move them before starting`,
			),
		);
	}
	const active = findActiveRuns(states);
	if (active.length > 0) {
		const list = active
			.map((state) => t(
				`${state.runId}（${PHASE_LABELS[state.phase]}）`,
				`${state.runId} (${PHASE_LABELS[state.phase]})`,
			))
			.join(', ');
		throw new Error(
			t(
				`進行中の Run があります: ${list}。先に ${scriptCommand('finish-run')} --run <run-id> --abort で中止するか、完了させてください`,
				`A Run is already in progress: ${list}. Finish it first, or abort it with ${scriptCommand('finish-run')} --run <run-id> --abort`,
			),
		);
	}

	const git = createGitRunner(root);
	const baseCommit = await revParse(git, 'HEAD');
	await ensureWorkDir(workDir);
	// If working files got into the snapshot, they would end up in every round's diff and in the commit
	if (!(await isIgnored(git, `${WORK_DIR_RELATIVE}/${STATE_FILE_NAME}`))) {
		throw new Error(
			t(
				`${WORK_DIR_RELATIVE} が git に無視されていません（${WORK_DIR_RELATIVE}/.gitignore が否定パターンなどで打ち消されていないか確かめてください）`,
				`${WORK_DIR_RELATIVE} is not ignored by git (check whether something such as a negated pattern overrides ${WORK_DIR_RELATIVE}/.gitignore)`,
			),
		);
	}
	const now = new Date();
	const state = await writeRunState(
		buildInitialState({
			runId: buildRunId(now),
			task,
			baseCommit,
			config,
			sessionId: process.env[CLAUDE_SESSION_ID_ENV] ?? null,
			now,
		}),
		workDir,
		now,
	);
	const status = await getStatusShort(git);

	const lines = [
		t(
			`review-loop Run ${state.runId} を開始しました（${runFileDisplayPath(state.runId, STATE_FILE_NAME)}）`,
			`Started review-loop Run ${state.runId} (${runFileDisplayPath(state.runId, STATE_FILE_NAME)})`,
		),
		...describeConfig(config),
		t(
			`- セッション: ${state.sessionId ?? '不明（どのセッションの Stop フックも見張る）'}`,
			`- Session: ${state.sessionId ?? 'unknown (the Stop hook of every session watches this Run)'}`,
		),
	];
	if (status !== '') {
		lines.push(
			t(
				'- 注意: 開始時点で未コミットの変更があります。これらもレビューとコミットに含まれます。依頼と無関係なら先に退避するか依頼者に確認してください。',
				'- Warning: there were uncommitted changes at the start. They will be included in the review and the commit. If they are unrelated to the request, move them away first or check with the user.',
			),
			...status.split('\n').map((line) => `    ${line}`),
		);
	}
	lines.push(
		t('- 次の工程: 実装とテストを終えたら', '- Next step: once the implementation and tests are done'),
		t(
			`  1. write-review-request スキルを --out ${runFileDisplayPath(state.runId, roundFileName(1, 'request.md'))} --language ${config.language} で実行する`,
			`  1. Run the write-review-request skill with --out ${runFileDisplayPath(state.runId, roundFileName(1, 'request.md'))} --language ${config.language}`,
		),
		t(
			`  2. ${scriptCommand('request-review')} --run ${state.runId} をバックグラウンドで実行し、完了を待つ`,
			`  2. Run ${scriptCommand('request-review')} --run ${state.runId} in the background and wait for it to finish`,
		),
	);
	console.log(lines.join('\n'));
};
