/**
 * review-loop の設定。プラグイン本体はプラグインのキャッシュに置かれて書き換えられないので、
 * プロジェクトごとの値はリポジトリの `.claude/review-loop.json` に置く（無ければ既定値）。
 * Run の開始時に、設定ファイル → start-run の引数の順に重ねて検証し、Run の状態ファイルに保存する
 * （途中で設定ファイルを書き換えても、進行中の Run の挙動は変わらない）。
 */
import { join } from 'node:path';
import * as v from 'valibot';
import { readTextIfExists } from './fs';
import { DEFAULT_LANGUAGE, LANGUAGES, type Language, localizedRecord, t } from './i18n';
import { errorMessage, formatIssues } from './util';

/** リポジトリルートからの相対パス */
export const PROJECT_CONFIG_PATH = '.claude/review-loop.json';

/** レビュアー。名前は呼び出す CLI（agy は Gemini 以外のモデルでも動くので、モデル名ではなく CLI 名にする） */
export const REVIEWER_IDS = ['codex', 'agy'] as const;
export type ReviewerId = (typeof REVIEWER_IDS)[number];

/** Codex の推論の強さ（`model_reasoning_effort`） */
export const REASONING_EFFORTS = [
	'none',
	'minimal',
	'low',
	'medium',
	'high',
	'xhigh',
] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

/** agy（Antigravity CLI）の `--effort` */
export const AGY_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type AgyEffort = (typeof AGY_EFFORTS)[number];

/** 依頼文や出力に書く言語の名前 */
export const LANGUAGE_LABELS = localizedRecord<Language>(
	{ ja: '日本語', en: '英語（English）' },
	{ ja: 'Japanese', en: 'English' },
);

/** conventionFiles が null のとき、リポジトリにあれば規約として読ませるファイル */
export const DEFAULT_CONVENTION_FILES = [
	'AGENTS.md',
	'CLAUDE.md',
	'.claude/CLAUDE.md',
] as const;

/** リポジトリ内の相対パス（絶対パスと `..` を含むパスは拒否する） */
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

/** agy のサンドボックスに読ませる場所。チームで設定ファイルを共有できるよう `~/` を各自のホームとして受け付ける */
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

/** コピーの中に複製するリポジトリ内の場所。.git は置けない */
const AgyLinkPathSchema = v.pipe(
	RepoRelativePathSchema,
	v.check(
		(path) => path.split(/[\\/]/)[0] !== '.git',
		() => t('.git の中は指定できません', 'paths inside .git are not allowed'),
	),
);

/** `mcp(サーバー/ツール)` か `mcp(サーバー/*)`。名前に空白・括弧・`*`・カンマは使えない（カンマは `--agy-allow-rule` の区切り） */
export const AGY_ALLOW_RULE_PATTERN = /^mcp\([^\s/()*,]+\/(?:\*|[^\s()*,]+)\)$/;

/**
 * agy へその回だけ渡す許可ルール。MCP のツール単位かサーバー単位だけを受け付ける。
 * command・read_url・write_file などは受け付けない（command の許可はサンドボックスの外での実行にも効き、read_url は
 * サンドボックスの通信の許可に入り、write_file はコピーの外へ書ける。どれも、使い捨てのコピーとサンドボックスで作った
 * 読み取り専用の前提を破れる）。全サーバーを通す `mcp(*)` も受け付けない。
 * agy は読めないルールを黙って無視するので、形はここで確かめる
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
	/** Codex のモデル。null なら `~/.codex/config.toml` の既定 */
	model: v.nullable(NonEmptyStringSchema),
	/** 推論の強さ。null なら Codex の既定 */
	reasoningEffort: v.nullable(v.picklist(REASONING_EFFORTS)),
});
export type CodexConfig = v.InferOutput<typeof CodexConfigSchema>;

export const AgyConfigSchema = v.strictObject({
	/** agy のモデル（`agy models` の ID）。null なら agy の設定の既定 */
	model: v.nullable(NonEmptyStringSchema),
	/** 推論の強さ。null なら agy の既定 */
	effort: v.nullable(v.picklist(AGY_EFFORTS)),
	/**
	 * サンドボックスの中のコマンドに読み取り専用で見せる場所（mise などで入れたツールチェーン）。
	 * agy のサンドボックスは許可していない場所を隠すので、node や bun がホームの下にあると起動できない
	 */
	readPaths: v.array(AgyReadPathSchema),
	/**
	 * レビュー用のコピーの中に、元のリポジトリの同じ場所から複製する場所（node_modules など .gitignore で無視された依存）。
	 * コピーには Git で管理しているファイルしか無く、サンドボックスはネットワークも使えないので、これが無いとテストを流せない。
	 * 名前は、リンクで置いていた頃（0.6.0 まで）のまま（状態ファイルに保存されるため）
	 */
	linkPaths: v.array(AgyLinkPathSchema),
	/**
	 * agy へその回だけ渡す MCP の許可ルール。ヘッドレスの agy は確認を出せず、許可の無い MCP のツールを呼ぶとそこでレビューを打ち切る。
	 * 利用者自身の agy の設定には書き込まない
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
	/** レビューに使うレビュアー。複数なら同じ依頼文で並列に動かし、所見を 1 つの一覧にまとめる */
	reviewers: ReviewersSchema,
	codex: CodexConfigSchema,
	agy: AgyConfigSchema,
	/** 依頼書・所見・対応表の note・依頼者への報告と、script の出力の言語 */
	language: v.picklist(LANGUAGES),
	/** レビューを出す回数の上限。達したら止めて依頼者の判断を仰ぐ */
	maxRounds: v.pipe(v.number(), v.integer(), v.minValue(1)),
	/** true なら finish-run が確認を挟まずにコミットする */
	autoCommit: v.boolean(),
	/** 1 回のレビューの打ち切り時間（レビュアーごと） */
	timeoutMinutes: v.pipe(v.number(), v.integer(), v.minValue(1)),
	/** 実装側とレビュアーが従う規約ファイル。null なら DEFAULT_CONVENTION_FILES のうち、あるものを使う */
	conventionFiles: v.nullable(v.array(RepoRelativePathSchema)),
	/** 範囲外の問題の記録先。無ければ record-dispositions が雛形から作る */
	outOfScopeFile: RepoRelativePathSchema,
	/** 実装と修正のあとに通す lint のコマンド。null ならプロジェクトの規約に従う */
	lintCommand: v.nullable(NonEmptyStringSchema),
	/** 実装と修正のあとに通すテストのコマンド。null ならプロジェクトの規約に従う */
	testCommand: v.nullable(NonEmptyStringSchema),
	/** true ならコミット後に upstream が HEAD と一致するか（post-commit フックの push が済んだか）を確かめて報告する */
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
 * 設定ファイルの形。項目はすべて任意で、知らない項目は書き間違いとして拒否する。
 * トップレベルの `model` / `reasoningEffort` は、レビュアーが Codex だけだった頃の書き方で、`codex.*` の別名として受け付ける。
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

/** start-run などの引数での上書き。undefined の項目は上書きしない */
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

/** 既定値に設定ファイルの値と CLI の上書きを重ねて検証する。undefined の上書きは無視する */
export const applyConfigOverrides = (
	fileConfig: unknown,
	overrides: ConfigOverrides,
): ReviewLoopConfig => {
	const parsedFile = v.safeParse(ProjectConfigFileSchema, fileConfig);
	// valibot の object は配列も受け付けるので、JSON のオブジェクトであることは別に確かめる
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
 * 状態ファイルに保存された設定を今の形にする。レビュアーが Codex だけだった頃の Run は
 * トップレベルに `model` / `reasoningEffort` を持ち、`reviewers` などが無い。
 */
const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

export const migrateStoredConfig = (raw: unknown): unknown => {
	if (!isRecord(raw)) return raw;
	// language が無かった頃（0.6.1 まで）の Run は、日本語で進める
	const record: Record<string, unknown> = { language: DEFAULT_CONFIG.language, ...raw };
	if ('reviewers' in record || 'codex' in record) {
		// readPaths・linkPaths が無かった頃（0.4.0）と、allowRules が無かった頃（0.5.1 まで）の Run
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

/** 規約ファイルの一覧。明示されていればそのまま、null ならリポジトリにある既定の候補 */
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

/** レビュアーの表示名 */
export const REVIEWER_LABELS: Record<ReviewerId, string> = {
	codex: 'Codex',
	agy: 'agy',
};

/** 「Codex（モデル 既定 / effort high）」の形 */
/** レビュアーのモデルと effort。null はその CLI の既定 */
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

/** 依頼者・LLM に見せる設定の要約 */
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
