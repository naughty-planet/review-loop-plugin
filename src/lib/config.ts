/**
 * review-loop settings. The plugin itself lives in the plugin cache and cannot be edited there, so per-project
 * values go in `.claude/review-loop.json` in the repository (defaults apply when it is absent).
 * When a Run starts, the settings file and then the start-run arguments are layered on the defaults, validated,
 * and saved in the Run's state file (editing the settings file midway does not change a Run in progress).
 */
import { join } from 'node:path';
import * as v from 'valibot';
import { readTextIfExists } from './fs';
import { DEFAULT_LANGUAGE, LANGUAGES, type Language, localizedRecord, t } from './i18n';
import { errorMessage, formatIssues } from './util';

/** Path relative to the repository root */
export const PROJECT_CONFIG_PATH = '.claude/review-loop.json';

/**
 * Reviewers, named after the CLI that is called (agy can run models other than Gemini, so the name is the CLI, not
 * the model)
 */
export const REVIEWER_IDS = ['codex', 'agy'] as const;
export type ReviewerId = (typeof REVIEWER_IDS)[number];

/** Codex reasoning effort (`model_reasoning_effort`) */
export const REASONING_EFFORTS = [
	'none',
	'minimal',
	'low',
	'medium',
	'high',
	'xhigh',
] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

/** `--effort` of agy (Antigravity CLI) */
export const AGY_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type AgyEffort = (typeof AGY_EFFORTS)[number];

/** Names of the languages used in prompts and output */
export const LANGUAGE_LABELS = localizedRecord<Language>(
	{ ja: '日本語', en: '英語（English）' },
	{ ja: 'Japanese', en: 'English' },
);

/** Files the reviewers read as conventions, if they exist in the repository, when conventionFiles is null */
export const DEFAULT_CONVENTION_FILES = [
	'AGENTS.md',
	'CLAUDE.md',
	'.claude/CLAUDE.md',
] as const;

/** Relative path inside the repository (absolute paths and paths containing `..` are rejected) */
const RepoRelativePathSchema = v.pipe(
	v.string(),
	v.minLength(1),
	v.check(
		(path) =>
			!path.startsWith('/') &&
			!/^[A-Za-z]:[\\/]/.test(path) &&
			!path.split(/[\\/]/).includes('..'),
		() => t('リポジトリルートからの相対パスで、.. を含まない形にしてください', 'must be a path relative to the repository root, without ..'),
	),
);

const NonEmptyStringSchema = v.pipe(v.string(), v.minLength(1));

/**
 * A location the agy sandbox may read. `~/` is accepted as each person's home so that a team can share the
 * settings file
 */
const AgyReadPathSchema = v.pipe(
	v.string(),
	v.check(
		(path) => path === '~' || path.startsWith('~/') || path.startsWith('/'),
		() => t('絶対パスか ~/ で始まるパスにしてください', 'must be an absolute path or start with ~/'),
	),
	v.check(
		(path) => !/[*()]/.test(path),
		() =>
			t(
				'* と括弧は使えません（agy の許可ルールに 1 つの場所として渡します）',
				'* and parentheses are not allowed (the path is passed to an agy permission rule as a single location)',
			),
	),
);

/** A location inside the repository to replicate into the copy. .git is not allowed */
const AgyLinkPathSchema = v.pipe(
	RepoRelativePathSchema,
	v.check(
		(path) => path.split(/[\\/]/)[0] !== '.git',
		() => t('.git の中は指定できません', 'paths inside .git are not allowed'),
	),
);

/**
 * `mcp(server/tool)` or `mcp(server/*)`. Names cannot contain spaces, parentheses, `*` or commas (a comma
 * separates rules in `--agy-allow-rule`)
 */
export const AGY_ALLOW_RULE_PATTERN = /^mcp\([^\s/()*,]+\/(?:\*|[^\s()*,]+)\)$/;

/**
 * Allow rules passed to agy for that run only. Only single MCP tools or whole MCP servers are accepted.
 * command, read_url, write_file and the like are rejected: allowing command also affects execution outside the
 * sandbox, read_url is added to the sandbox's network permissions, and write_file can write outside the copy. Any
 * of them could break the read-only premise built from the throwaway copy and the sandbox. `mcp(*)`, which lets
 * every server through, is rejected too.
 * agy silently ignores rules it cannot parse, so the form is checked here.
 */
export const AgyAllowRuleSchema = v.pipe(
	v.string(),
	v.regex(
		AGY_ALLOW_RULE_PATTERN,
		() =>
			t(
				'mcp(サーバー/ツール) か mcp(サーバー/*) の形にしてください（mcp(*) と、command・read_url など mcp 以外の操作は指定できません）',
				'must be mcp(server/tool) or mcp(server/*) (mcp(*) and non-MCP actions such as command and read_url are not allowed)',
			),
	),
);

export const CodexConfigSchema = v.strictObject({
	/** Codex model. null means the default in `~/.codex/config.toml` */
	model: v.nullable(NonEmptyStringSchema),
	/** Reasoning effort. null means the Codex default */
	reasoningEffort: v.nullable(v.picklist(REASONING_EFFORTS)),
});
export type CodexConfig = v.InferOutput<typeof CodexConfigSchema>;

export const AgyConfigSchema = v.strictObject({
	/** agy model (an ID from `agy models`). null means the default in the agy settings */
	model: v.nullable(NonEmptyStringSchema),
	/** Reasoning effort. null means the agy default */
	effort: v.nullable(v.picklist(AGY_EFFORTS)),
	/**
	 * Locations shown read-only to commands inside the sandbox (toolchains installed with mise and the like).
	 * The agy sandbox hides locations that are not allowed, so node or bun cannot start when they live under the home
	 * directory.
	 */
	readPaths: v.array(AgyReadPathSchema),
	/**
	 * Locations replicated into the review copy from the same place in the original repository (dependencies ignored
	 * by .gitignore, such as node_modules).
	 * The copy holds only files that Git manages, and the sandbox has no network access, so tests cannot run without
	 * this.
	 * The name dates from when these were placed as links (up to 0.6.0); it is kept because it is saved in state
	 * files.
	 */
	linkPaths: v.array(AgyLinkPathSchema),
	/**
	 * MCP allow rules passed to agy for that run only. Headless agy cannot ask for confirmation, and calling an MCP
	 * tool that is not allowed ends the review on the spot.
	 * Nothing is written to the user's own agy settings.
	 */
	allowRules: v.array(AgyAllowRuleSchema),
});
export type AgyConfig = v.InferOutput<typeof AgyConfigSchema>;

const ReviewersSchema = v.pipe(
	v.array(v.picklist(REVIEWER_IDS)),
	v.minLength(1, () => t('レビュアーを 1 つ以上指定してください', 'specify at least one reviewer')),
	v.check(
		(ids) => new Set(ids).size === ids.length,
		() => t('同じレビュアーが重複しています', 'the same reviewer is listed more than once'),
	),
);

export const ReviewLoopConfigSchema = v.object({
	/**
	 * Reviewers to use. With more than one, they run in parallel on the same prompt and their findings are merged into
	 * one list
	 */
	reviewers: ReviewersSchema,
	codex: CodexConfigSchema,
	agy: AgyConfigSchema,
	/**
	 * Language of the review request, the findings, the notes in the dispositions, the reports to the requester, and
	 * the script output
	 */
	language: v.picklist(LANGUAGES),
	/** Maximum number of review rounds. When it is reached, the loop stops and asks the requester to decide */
	maxRounds: v.pipe(v.number(), v.integer(), v.minValue(1)),
	/** If true, finish-run commits without asking for confirmation */
	autoCommit: v.boolean(),
	/** Time limit for one review (per reviewer) */
	timeoutMinutes: v.pipe(v.number(), v.integer(), v.minValue(1)),
	/**
	 * Convention files that the implementer and the reviewers follow. null means whichever of DEFAULT_CONVENTION_FILES
	 * exist
	 */
	conventionFiles: v.nullable(v.array(RepoRelativePathSchema)),
	/** Where out-of-scope problems are recorded. If absent, record-dispositions creates it from the template */
	outOfScopeFile: RepoRelativePathSchema,
	/** Lint command to run after implementing and fixing. null means follow the project's conventions */
	lintCommand: v.nullable(NonEmptyStringSchema),
	/** Test command to run after implementing and fixing. null means follow the project's conventions */
	testCommand: v.nullable(NonEmptyStringSchema),
	/**
	 * If true, check and report after the commit whether upstream matches HEAD (that is, whether a post-commit hook
	 * has pushed)
	 */
	checkPushAfterCommit: v.boolean(),
});
export type ReviewLoopConfig = v.InferOutput<typeof ReviewLoopConfigSchema>;

export const DEFAULT_CONFIG: ReviewLoopConfig = {
	reviewers: ['codex'],
	codex: { model: null, reasoningEffort: null },
	agy: { model: null, effort: null, readPaths: [], linkPaths: [], allowRules: [] },
	language: DEFAULT_LANGUAGE,
	maxRounds: 5,
	autoCommit: false,
	timeoutMinutes: 30,
	conventionFiles: null,
	outOfScopeFile: 'docs/out-of-scope-todo.md',
	lintCommand: null,
	testCommand: null,
	checkPushAfterCommit: false,
};

/**
 * Shape of the settings file. Every key is optional, and unknown keys are rejected as typos.
 * Top-level `model` / `reasoningEffort` date from when Codex was the only reviewer and are accepted as aliases of
 * `codex.*`.
 */
export const ProjectConfigFileSchema = v.strictObject({
	$schema: v.optional(v.string()),
	model: v.optional(CodexConfigSchema.entries.model),
	reasoningEffort: v.optional(CodexConfigSchema.entries.reasoningEffort),
	reviewers: v.optional(ReviewersSchema),
	codex: v.optional(v.partial(CodexConfigSchema)),
	agy: v.optional(v.partial(AgyConfigSchema)),
	...v.partial(
		v.omit(ReviewLoopConfigSchema, ['reviewers', 'codex', 'agy']),
	).entries,
});

/** Overrides from arguments of start-run and others. Keys that are undefined do not override */
export type ConfigOverrides = Partial<
	Omit<ReviewLoopConfig, 'codex' | 'agy'>
> & {
	codex?: Partial<CodexConfig>;
	agy?: Partial<AgyConfig>;
};

const definedEntries = <T extends object>(value: T | undefined): Partial<T> =>
	Object.fromEntries(
		Object.entries(value ?? {}).filter(([, item]) => item !== undefined),
	) as Partial<T>;

/**
 * Layers the settings file and the CLI overrides on the defaults and validates the result. Overrides that are
 * undefined are ignored
 */
export const applyConfigOverrides = (
	fileConfig: unknown,
	overrides: ConfigOverrides,
): ReviewLoopConfig => {
	const parsedFile = v.safeParse(ProjectConfigFileSchema, fileConfig);
	// valibot's object also accepts arrays, so check separately that this is a JSON object
	if (!parsedFile.success || Array.isArray(fileConfig)) {
		throw new Error(
			t(
				`${PROJECT_CONFIG_PATH} の形式が不正です: ${parsedFile.success ? 'JSON のオブジェクトにしてください' : formatIssues(parsedFile.issues)}`,
				`${PROJECT_CONFIG_PATH} is invalid: ${parsedFile.success ? 'it must be a JSON object' : formatIssues(parsedFile.issues)}`,
			),
		);
	}
	const {
		$schema: _,
		model,
		reasoningEffort,
		codex: fileCodex,
		agy: fileAgy,
		...fromFile
	} = parsedFile.output;
	if (
		(model !== undefined && fileCodex?.model !== undefined) ||
		(reasoningEffort !== undefined && fileCodex?.reasoningEffort !== undefined)
	) {
		throw new Error(
			t(
				`${PROJECT_CONFIG_PATH} の形式が不正です: トップレベルの model / reasoningEffort は codex.model / codex.reasoningEffort の古い書き方です。どちらか一方にしてください`,
				`${PROJECT_CONFIG_PATH} is invalid: top-level model / reasoningEffort are the old notation for codex.model / codex.reasoningEffort. Use only one of them`,
			),
		);
	}
	const { codex: overrideCodex, agy: overrideAgy, ...rest } = overrides;
	const result = v.safeParse(ReviewLoopConfigSchema, {
		...DEFAULT_CONFIG,
		...fromFile,
		...definedEntries(rest),
		codex: {
			...DEFAULT_CONFIG.codex,
			...definedEntries({ model, reasoningEffort }),
			...definedEntries(fileCodex),
			...definedEntries(overrideCodex),
		},
		agy: {
			...DEFAULT_CONFIG.agy,
			...definedEntries(fileAgy),
			...definedEntries(overrideAgy),
		},
	});
	if (!result.success) {
		throw new Error(
			t(
				`review-loop の設定が不正です: ${formatIssues(result.issues)}`,
				`The review-loop configuration is invalid: ${formatIssues(result.issues)}`,
			),
		);
	}
	return result.output;
};

/**
 * Converts settings saved in a state file to the current shape. Runs from when Codex was the only reviewer have
 * `model` / `reasoningEffort` at the top level and no `reviewers` and so on.
 */
const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

export const migrateStoredConfig = (raw: unknown): unknown => {
	if (!isRecord(raw)) return raw;
	// Runs from before language existed (up to 0.6.1) continue in Japanese
	const record: Record<string, unknown> = { language: DEFAULT_CONFIG.language, ...raw };
	if ('reviewers' in record || 'codex' in record) {
		// Runs from before readPaths and linkPaths existed (0.4.0), and from before allowRules existed (up to 0.5.1)
		return isRecord(record.agy)
			? { ...record, agy: { ...DEFAULT_CONFIG.agy, ...record.agy } }
			: record;
	}
	const { model = null, reasoningEffort = null, ...rest } = record;
	return {
		...rest,
		reviewers: DEFAULT_CONFIG.reviewers,
		codex: { model, reasoningEffort },
		agy: DEFAULT_CONFIG.agy,
	};
};

export const loadConfig = async (
	repoRoot: string,
	overrides: ConfigOverrides = {},
): Promise<ReviewLoopConfig> => {
	const text = await readTextIfExists(join(repoRoot, PROJECT_CONFIG_PATH));
	let data: unknown = {};
	if (text !== null) {
		try {
			data = JSON.parse(text);
		} catch (error) {
			throw new Error(
				t(
					`${PROJECT_CONFIG_PATH} を JSON として読めません: ${errorMessage(error)}`,
					`Cannot read ${PROJECT_CONFIG_PATH} as JSON: ${errorMessage(error)}`,
				),
			);
		}
	}
	return applyConfigOverrides(data, overrides);
};

/**
 * List of convention files: as given when explicit, or the default candidates that exist in the repository when
 * null
 */
export const resolveConventionFiles = async (
	config: Pick<ReviewLoopConfig, 'conventionFiles'>,
	exists: (path: string) => Promise<boolean>,
): Promise<string[]> => {
	if (config.conventionFiles !== null) return [...config.conventionFiles];
	const found: string[] = [];
	for (const path of DEFAULT_CONVENTION_FILES) {
		if (await exists(path)) found.push(path);
	}
	return found;
};

/** Display names of the reviewers */
export const REVIEWER_LABELS: Record<ReviewerId, string> = {
	codex: 'Codex',
	agy: 'agy',
};

/** In the form "Codex (model default / effort high)" */
/** A reviewer's model and effort. null means that CLI's default */
export const reviewerSettings = (
	config: Pick<ReviewLoopConfig, 'codex' | 'agy'>,
	id: ReviewerId,
): { model: string | null; effort: string | null } =>
	id === 'codex'
		? { model: config.codex.model, effort: config.codex.reasoningEffort }
		: { model: config.agy.model, effort: config.agy.effort };

export const describeReviewerConfig = (
	config: Pick<ReviewLoopConfig, 'codex' | 'agy'>,
	id: ReviewerId,
): string => {
	const { model, effort } = reviewerSettings(config, id);
	return t(
		`${REVIEWER_LABELS[id]}（モデル ${model ?? '既定'} / effort ${effort ?? '既定'}）`,
		`${REVIEWER_LABELS[id]} (model ${model ?? 'default'} / effort ${effort ?? 'default'})`,
	);
};

/** Summary of the settings shown to the requester and the LLM */
export const describeConfig = (config: ReviewLoopConfig): string[] => [
	t(
		`- レビュアー: ${config.reviewers.map((id) => describeReviewerConfig(config, id)).join('、')}`,
		`- Reviewers: ${config.reviewers.map((id) => describeReviewerConfig(config, id)).join(', ')}`,
	),
	...(config.reviewers.includes('agy') &&
	(config.agy.readPaths.length > 0 || config.agy.linkPaths.length > 0)
		? [
				t(
					`- agy のサンドボックスに見せる場所: 読み取り ${config.agy.readPaths.join(', ') || 'なし'} / 複製 ${config.agy.linkPaths.join(', ') || 'なし'}`,
					`- Locations exposed to agy's sandbox: read ${config.agy.readPaths.join(', ') || 'none'} / duplicate ${config.agy.linkPaths.join(', ') || 'none'}`,
				),
			]
		: []),
	...(config.reviewers.includes('agy') && config.agy.allowRules.length > 0
		? [t(
			`- agy に渡す許可ルール: ${config.agy.allowRules.join(', ')}`,
			`- Permission rules passed to agy: ${config.agy.allowRules.join(', ')}`,
		)]
		: []),
	t(
		`- 設定: 最大 ${config.maxRounds} ラウンド / autoCommit ${config.autoCommit} / 打ち切り ${config.timeoutMinutes} 分`,
		`- Settings: up to ${config.maxRounds} rounds / autoCommit ${config.autoCommit} / timeout ${config.timeoutMinutes} min`,
	),
	t(
		`- 言語: ${LANGUAGE_LABELS[config.language]}（依頼書・所見・対応表の note・依頼者への報告）`,
		`- Language: ${LANGUAGE_LABELS[config.language]} (review request, findings, disposition notes, reports to the user)`,
	),
	t(
		`- lint: ${config.lintCommand ?? '未設定（規約ファイルに従う）'} / テスト: ${config.testCommand ?? '未設定（規約ファイルに従う）'}`,
		`- lint: ${config.lintCommand ?? 'not set (follow the convention files)'} / tests: ${config.testCommand ?? 'not set (follow the convention files)'}`,
	),
	t(`- 範囲外の記録先: ${config.outOfScopeFile}`, `- Out-of-scope file: ${config.outOfScopeFile}`),
];
