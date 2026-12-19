/**
 * review-loop の Run 状態と作業用ファイルの置き場所。
 *
 * 作業用ファイルは Run ごとに `.tmp/review-loop/<Run ID>/` へ置く（状態 `state.json`、依頼書、プロンプト、結果、対応表、ログ）。
 * `.tmp/review-loop/.gitignore`（中身は `*`）を自動で置くので、プロジェクトの .gitignore に関係なく
 * スナップショットとコミットに入らない。Run ID は `<日付>.<時刻 HHmmss>`（実行環境のタイムゾーン）。
 *
 * 工程（phase）を進めるのはこのプラグインの script だけにする。LLM は state.json を直接書かず、各 CLI の出力に従う。
 * Stop フック（stop-guard）は phase と paused を見て、LLM がループの途中でターンを終えないようにする。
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

/** 作業用ファイルの置き場所（リポジトリルートからの相対） */
export const WORK_DIR_RELATIVE = '.tmp/review-loop';
/** Claude Code が Bash に渡すセッション ID の環境変数。Run をセッションに結び付け、Stop フックが別セッションの Run を縛らないようにする */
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

/** LLM がターンを終えてよい工程。依頼者の判断待ちか、Run が終わっている */
export const STOPPABLE_PHASES: ReadonlySet<RunPhase> = new Set<RunPhase>([
	'awaiting_confirmation',
	'review_failed',
	'max_rounds',
	'done',
	'aborted',
]);
/** Run が終わった工程。新しい Run を始められる */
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
 * 古い形の状態ファイルを今の形にする。レビュアーが Codex だけだった頃の Run は、pid を `reviewPid` 1 つで持ち、
 * 設定にレビュアーの一覧が無い（プラグインを更新しても、進行中の Run をそのまま続けられるようにする）。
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
	/** 直近にレビューを終えたラウンド番号。0 は未レビュー */
	round: v.pipe(v.number(), v.integer(), v.minValue(0)),
	/** ラウンド番号 → レビュー依頼時のツリー オブジェクト */
	snapshots: v.record(v.string(), ObjectNameSchema),
	config: ReviewLoopConfigSchema,
	/** 依頼者への質問などで LLM がターンを終えたいときの一時停止。次にどの script が状態を書いても解除される */
	paused: v.boolean(),
	/** Run を始めたセッション（CLAUDE_CODE_SESSION_ID）。取れなければ null で、どのセッションの Stop フックも見張る */
	sessionId: v.nullable(v.string()),
	/** 実行中のレビュアーの pid（レビュアー → pid）。reviewing のまま残った Run を再実行してよいかの生存確認に使う。レビューが終われば空 */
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

/** 対象のリポジトリと、その作業用ディレクトリ（`<root>/.tmp/review-loop`） */
export type Workspace = { root: string; workDir: string };

export const workspaceFor = (root: string): Workspace => ({
	root,
	workDir: join(root, WORK_DIR_RELATIVE),
});

/** Run ID。`timeZone` を省くと実行環境のタイムゾーン */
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
/** 依頼者・LLM 向けの表示用パス（リポジトリルートからの相対） */
export const runFileDisplayPath = (runId: string, fileName: string): string =>
	`${WORK_DIR_RELATIVE}/${runId}/${fileName}`;

/** 作業用ディレクトリを作り、中身を git に無視させる `.gitignore` を置く */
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

/** 状態を書く script が工程を進めたとみなし、一時停止は解除する。更新時刻は Stop フックの鮮度判定に使う */
export const writeRunState = (
	state: RunState,
	workDir: string,
	now: Date = new Date(),
): Promise<RunState> => writeState(state, workDir, now, false);

/** 一時停止だけは工程を進めずに書く（writeRunState は paused を解除するため別に持つ） */
export const writePausedRunState = (
	state: RunState,
	workDir: string,
	now: Date = new Date(),
): Promise<RunState> => writeState(state, workDir, now, true);

export type RunStateListing = { states: RunState[]; invalid: string[] };

/** 作業用ディレクトリの Run をすべて読む。壊れた状態ファイルは Run ID だけ返し、他の Run の処理を止めない */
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

/** `--run` が無ければ進行中の Run が 1 つだけのときにそれを使う */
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

/** 対象の Run を決め、以降の出力の言語をその Run の設定に合わせる */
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

/** `--effort`（Codex の推論の強さ） */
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

/** `--agy-allow-rule 'mcp(supabase/execute_sql),mcp(fmp/*)'` の形。設定の agy.allowRules と同じ検証を通す */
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

/** `--reviewers codex,agy` の形。重複と空は設定の検証で拒否する */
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

/** cwd を含む git リポジトリの作業場所。リポジトリの外なら使い方のエラー */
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

/** 引数で受け取ったパス。相対パスはリポジトリルート基準で解決する */
export const resolveRepoPath = (root: string, path: string): string =>
	isAbsolute(path) ? path : join(root, path);
