/**
 * State of review-loop Runs and where the working files live.
 *
 * Working files go in `.tmp/review-loop/<Run ID>/` for each Run (the state `state.json`, the request, prompts,
 * results, dispositions and logs).
 * `.tmp/review-loop/.gitignore` (containing `*`) is created automatically, so they stay out of snapshots and
 * commits whatever the project's .gitignore says. The Run ID is `<date>.<time HHmmss>` (in the time zone of the
 * environment).
 *
 * Only this plugin's scripts advance the phase. The LLM does not write state.json directly; it follows the output
 * of each CLI.
 * The Stop hook (stop-guard) looks at phase and paused to keep the LLM from ending its turn in the middle of the
 * loop.
 */
import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import * as v from 'valibot';
import {
	AGY_EFFORTS,
	AgyAllowRuleSchema,
	type AgyEffort,
	migrateStoredConfig,
	REASONING_EFFORTS,
	REVIEWER_IDS,
	type ReasoningEffort,
	ReviewLoopConfigSchema,
	type ReviewerId,
} from './config';
import { isNotFoundError, readTextIfExists, writeJson, writeText } from './fs';
import { findRepoRoot } from './git';
import { formatIssues, parseJsonWith, scriptCommand } from './util';
import { LANGUAGES, type Language, localizedRecord, setLanguage, t } from './i18n';

/** Where the working files live (relative to the repository root) */
export const WORK_DIR_RELATIVE = '.tmp/review-loop';
/**
 * Environment variable with the session ID that Claude Code passes to Bash. Ties a Run to its session so that the
 * Stop hook does not hold back another session's Run
 */
export const CLAUDE_SESSION_ID_ENV = 'CLAUDE_CODE_SESSION_ID';
export const STATE_FILE_NAME = 'state.json';

export const RUN_PHASES = [
	'implementing',
	'reviewing',
	'triaging',
	'fixing',
	'ready_to_finish',
	'awaiting_confirmation',
	'review_failed',
	'max_rounds',
	'done',
	'aborted',
] as const;
export type RunPhase = (typeof RUN_PHASES)[number];

export const PHASE_LABELS = localizedRecord<RunPhase>({
	implementing: '実装中',
	reviewing: 'レビュー待ち',
	triaging: '所見の精査待ち',
	fixing: '指摘への対応中',
	ready_to_finish: 'コミットの準備待ち',
	awaiting_confirmation: 'コミットの確認待ち',
	review_failed: 'レビューの失敗',
	max_rounds: 'ラウンド上限に到達',
	done: '完了',
	aborted: '中止',
}, {
	implementing: 'implementing',
	reviewing: 'waiting for the review',
	triaging: 'waiting for triage of the findings',
	fixing: 'fixing the findings',
	ready_to_finish: 'ready to prepare the commit',
	awaiting_confirmation: 'waiting for commit confirmation',
	review_failed: 'review failed',
	max_rounds: 'round limit reached',
	done: 'done',
	aborted: 'aborted',
});

/** Phases in which the LLM may end its turn: waiting for the requester's decision, or the Run is over */
export const STOPPABLE_PHASES: ReadonlySet<RunPhase> = new Set<RunPhase>([
	'awaiting_confirmation',
	'review_failed',
	'max_rounds',
	'done',
	'aborted',
]);
/** Phases in which the Run is over. A new Run can be started */
export const TERMINAL_PHASES: ReadonlySet<RunPhase> = new Set<RunPhase>([
	'done',
	'aborted',
]);

export const RUN_ID_PATTERN = /^\d{4}-\d{2}-\d{2}\.\d{6}$/;
const OBJECT_NAME_PATTERN = /^[0-9a-f]{40}$/;

export const ObjectNameSchema = v.pipe(
	v.string(),
	v.regex(OBJECT_NAME_PATTERN),
);

/**
 * Converts old state files to the current shape. Runs from when Codex was the only reviewer hold a single pid in
 * `reviewPid` and have no list of reviewers in their settings (so that a Run in progress can continue after the
 * plugin is updated).
 */
export const migrateStoredState = (raw: unknown): unknown => {
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw;
	const { reviewPid, ...record } = raw as Record<string, unknown>;
	return {
		...record,
		reviewPids:
			'reviewPids' in record
				? record.reviewPids
				: typeof reviewPid === 'number'
					? { codex: reviewPid }
					: {},
		config: migrateStoredConfig(record.config),
	};
};

const PidSchema = v.pipe(v.number(), v.integer(), v.minValue(1));

const RunStateObjectSchema = v.object({
	runId: v.pipe(v.string(), v.regex(RUN_ID_PATTERN)),
	task: v.string(),
	startedAt: v.pipe(v.string(), v.isoTimestamp()),
	updatedAt: v.pipe(v.string(), v.isoTimestamp()),
	baseCommit: ObjectNameSchema,
	phase: v.picklist(RUN_PHASES),
	/** Number of the last round whose review finished. 0 means not reviewed yet */
	round: v.pipe(v.number(), v.integer(), v.minValue(0)),
	/** Round number → tree object at the time the review was requested */
	snapshots: v.record(v.string(), ObjectNameSchema),
	config: ReviewLoopConfigSchema,
	/**
	 * Pause for when the LLM wants to end its turn, for example to ask the requester a question. Cleared when any
	 * script next writes the state
	 */
	paused: v.boolean(),
	/**
	 * Session that started the Run (CLAUDE_CODE_SESSION_ID). null if it was not available, in which case the Stop hook
	 * of every session watches it
	 */
	sessionId: v.nullable(v.string()),
	/**
	 * pids of the running reviewers (reviewer → pid). Used to check whether they are alive before rerunning a Run left
	 * in reviewing. Empty once the review ends
	 */
	reviewPids: v.record(v.picklist(REVIEWER_IDS), PidSchema),
	commitSha: v.nullable(ObjectNameSchema),
	lastError: v.nullable(v.string()),
});

export const RunStateSchema = v.pipe(
	v.unknown(),
	v.transform(migrateStoredState),
	RunStateObjectSchema,
);
export type RunState = v.InferOutput<typeof RunStateObjectSchema>;
export type ReviewPids = Partial<Record<ReviewerId, number>>;

/** The target repository and its working directory (`<root>/.tmp/review-loop`) */
export type Workspace = { root: string; workDir: string };

export const workspaceFor = (root: string): Workspace => ({
	root,
	workDir: join(root, WORK_DIR_RELATIVE),
});

/** Run ID. Uses the time zone of the environment when `timeZone` is omitted */
export const buildRunId = (now: Date, timeZone?: string): string => {
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat('en-US', {
			timeZone,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit',
			hourCycle: 'h23',
		})
			.formatToParts(now)
			.map((part) => [part.type, part.value]),
	);
	return `${parts.year}-${parts.month}-${parts.day}.${parts.hour}${parts.minute}${parts.second}`;
};

export const roundFileName = (round: number, kind: string): string =>
	`${round}.${kind}`;
export const runFilePath = (
	workDir: string,
	runId: string,
	fileName: string,
): string => join(workDir, runId, fileName);
/** Display path for the requester and the LLM (relative to the repository root) */
export const runFileDisplayPath = (runId: string, fileName: string): string =>
	`${WORK_DIR_RELATIVE}/${runId}/${fileName}`;

/** Creates the working directory and a `.gitignore` that makes git ignore its contents */
export const ensureWorkDir = async (workDir: string): Promise<void> => {
	const ignorePath = join(workDir, '.gitignore');
	if ((await readTextIfExists(ignorePath)) === null) {
		await writeText(ignorePath, '*\n');
	}
};

export const readRunState = async (
	runId: string,
	workDir: string,
): Promise<RunState> => {
	if (!RUN_ID_PATTERN.test(runId)) {
		throw new Error(t(
			`Run ID の形式が不正です（YYYY-MM-DD.HHmmss）: ${runId}`,
			`Invalid Run ID (expected YYYY-MM-DD.HHmmss): ${runId}`,
		));
	}
	const text = await readTextIfExists(
		runFilePath(workDir, runId, STATE_FILE_NAME),
	);
	const display = runFileDisplayPath(runId, STATE_FILE_NAME);
	if (text === null) {
		throw new Error(t(`Run ${runId} の状態ファイルがありません: ${display}`, `Run ${runId} has no state file: ${display}`));
	}
	return parseJsonWith(RunStateSchema, text, display);
};

const writeState = async (
	state: RunState,
	workDir: string,
	now: Date,
	paused: boolean,
): Promise<RunState> => {
	const next: RunState = { ...state, paused, updatedAt: now.toISOString() };
	await ensureWorkDir(workDir);
	await writeJson(runFilePath(workDir, state.runId, STATE_FILE_NAME), next);
	return next;
};

/**
 * A script that writes the state is taken to have advanced the phase, so the pause is cleared. The update time is
 * used by the Stop hook to judge freshness
 */
export const writeRunState = (
	state: RunState,
	workDir: string,
	now: Date = new Date(),
): Promise<RunState> => writeState(state, workDir, now, false);

/** Writes only the pause, without advancing the phase (separate because writeRunState clears paused) */
export const writePausedRunState = (
	state: RunState,
	workDir: string,
	now: Date = new Date(),
): Promise<RunState> => writeState(state, workDir, now, true);

export type RunStateListing = { states: RunState[]; invalid: string[] };

/**
 * Reads every Run in the working directory. For a broken state file only the Run ID is returned, so that other
 * Runs can still be processed
 */
export const listRunStates = async (
	workDir: string,
): Promise<RunStateListing> => {
	let entries: Dirent[];
	try {
		entries = await readdir(workDir, { withFileTypes: true });
	} catch (error) {
		if (isNotFoundError(error)) return { states: [], invalid: [] };
		throw error;
	}
	const listing: RunStateListing = { states: [], invalid: [] };
	for (const entry of entries) {
		if (!entry.isDirectory() || !RUN_ID_PATTERN.test(entry.name)) continue;
		const path = runFilePath(workDir, entry.name, STATE_FILE_NAME);
		const text = await readTextIfExists(path);
		if (text === null) continue;
		try {
			const state = parseJsonWith(RunStateSchema, text, path);
			if (state.runId !== entry.name) throw new Error(t('Run ID の不一致', 'Run ID mismatch'));
			listing.states.push(state);
		} catch {
			listing.invalid.push(runFileDisplayPath(entry.name, STATE_FILE_NAME));
		}
	}
	listing.states.sort((a, b) => a.runId.localeCompare(b.runId));
	return listing;
};

export const findActiveRuns = (states: readonly RunState[]): RunState[] =>
	states.filter((state) => !TERMINAL_PHASES.has(state.phase));

/** Without `--run`, uses the Run in progress if there is exactly one */
const findRunState = async (
	runId: string | undefined,
	workDir: string,
): Promise<RunState> => {
	if (runId !== undefined) {
		return readRunState(runId, workDir);
	}
	const { states, invalid } = await listRunStates(workDir);
	if (invalid.length > 0) {
		throw new Error(
			t(
				`読めない状態ファイルがあります（${invalid.join(', ')}）。進行中の Run を見落とさないよう、--run <run-id> を明示するか、ファイルを直すか退避してください`,
				`Some state files cannot be read (${invalid.join(', ')}). To avoid missing a Run in progress, pass --run <run-id>, or fix or move the files`,
			),
		);
	}
	const active = findActiveRuns(states);
	const only = active[0];
	if (active.length === 1 && only) {
		return only;
	}
	if (active.length === 0) {
		throw new Error(
			t(
				`進行中の Run がありません。${scriptCommand('start-run')} で開始するか、--run <run-id> を指定してください`,
				`No Run is in progress. Start one with ${scriptCommand('start-run')}, or pass --run <run-id>`,
			),
		);
	}
	throw new Error(
		t(
			`進行中の Run が複数あります（${active.map((state) => state.runId).join(', ')}）。--run <run-id> で指定してください`,
			`More than one Run is in progress (${active.map((state) => state.runId).join(', ')}). Choose one with --run <run-id>`,
		),
	);
};

/** Resolves the target Run and switches the output from then on to the language in that Run's settings */
export const resolveRunState = async (
	runId: string | undefined,
	workDir: string,
): Promise<RunState> => {
	const state = await findRunState(runId, workDir);
	setLanguage(state.config.language);
	return state;
};

const parsePicklistFlag = <const T extends readonly string[]>(
	options: T,
	value: string | undefined,
	flag: string,
): T[number] | undefined => {
	if (value === undefined) return undefined;
	if (!options.includes(value)) {
		throw new Error(
			t(
				`${flag} は ${options.join(' | ')} のいずれかで指定してください: ${value}`,
				`${flag} must be one of ${options.join(' | ')}: ${value}`,
			),
		);
	}
	return value;
};

/** `--effort` (Codex reasoning effort) */
export const parseReasoningEffort = (
	value: string | undefined,
	flag = '--effort',
): ReasoningEffort | undefined =>
	parsePicklistFlag(REASONING_EFFORTS, value, flag);

/** `--agy-effort` */
export const parseAgyEffort = (
	value: string | undefined,
	flag = '--agy-effort',
): AgyEffort | undefined => parsePicklistFlag(AGY_EFFORTS, value, flag);

/** `--language` */
export const parseLanguage = (
	value: string | undefined,
	flag = '--language',
): Language | undefined => parsePicklistFlag(LANGUAGES, value, flag);

/**
 * In the form `--agy-allow-rule 'mcp(supabase/execute_sql),mcp(fmp/*)'`. Goes through the same validation as
 * agy.allowRules in the settings
 */
export const parseAgyAllowRules = (
	value: string | undefined,
	flag = '--agy-allow-rule',
): string[] | undefined => {
	if (value === undefined) return undefined;
	const rules = value
		.split(',')
		.map((item) => item.trim())
		.filter((item) => item !== '');
	if (rules.length === 0) throw new Error(t(`${flag} が空です`, `${flag} is empty`));
	for (const rule of rules) {
		const parsed = v.safeParse(AgyAllowRuleSchema, rule);
		if (!parsed.success) {
			throw new Error(t(
				`${flag} の ${rule} が不正です: ${formatIssues(parsed.issues)}`,
				`Invalid ${flag} value ${rule}: ${formatIssues(parsed.issues)}`,
			));
		}
	}
	return rules;
};

/** In the form `--reviewers codex,agy`. Duplicates and empty values are rejected by the settings validation */
export const parseReviewerList = (
	value: string | undefined,
	flag = '--reviewers',
): ReviewerId[] | undefined => {
	if (value === undefined) return undefined;
	return value
		.split(',')
		.map((item) => item.trim())
		.filter((item) => item !== '')
		.map((item) => {
			const id = parsePicklistFlag(REVIEWER_IDS, item, flag);
			if (id === undefined) throw new Error(t(`${flag} が空です`, `${flag} is empty`));
			return id;
		});
};

/** Workspace of the git repository containing cwd. Outside a repository, this is a usage error */
export const resolveWorkspace = async (
	cwd: string = process.cwd(),
): Promise<Workspace> => {
	const root = await findRepoRoot(cwd);
	if (root === null) {
		throw new Error(
			t(
				`git リポジトリの中で実行してください（現在のディレクトリ: ${cwd}）`,
				`Run this inside a git repository (current directory: ${cwd})`,
			),
		);
	}
	return workspaceFor(root);
};

/** A path received as an argument. Relative paths are resolved from the repository root */
export const resolveRepoPath = (root: string, path: string): string =>
	isAbsolute(path) ? path : join(root, path);
