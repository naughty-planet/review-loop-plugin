/**
 * agy（Antigravity CLI）のレビュアー。改造していない CLI をヘッドレス（`agy -p`）で呼ぶ
 * （Antigravity の規約が別のハーネスからの呼び出しとして認めている形。認証情報を直接使わない）。
 *
 * agy には Codex の `-s read-only` に当たるモードが無い（plan モードは計画の前置きだけを返して止まり、
 * 許可していないコマンドを 1 回でも試すとレビューがそこで終わる。2026-12-03 実測）。そこで、
 * スナップショットを展開した使い捨てのクローン（review-copy.ts）で動かし、利用者の作業ツリー・ブランチ・stash・設定に
 * 書き込めないようにする。`--sandbox` でコマンドの届く範囲も絞る。
 *
 * サンドボックスは許可していない場所を隠すので、そのままではホームの下（mise など）にある node や bun を起動できず、
 * コピーに無い依存（node_modules）も使えない。設定の agy.readPaths を読み取り専用で見せ、agy.linkPaths は
 * 元のリポジトリの同じ場所をコピーの中に複製する（macOS の APFS・Linux の btrfs などではファイルシステムの複製で、速く容量を食わない。
 * リンクで置くと、依存先を持つパッケージが依存を探しに元のリポジトリをさかのぼり、サンドボックスに阻まれる。copyInto）。
 * コピーが alternates で読む元の .git/objects も読み取り専用で見せる（`--settings` で `read_file(...)` の許可ルールを渡す。
 * 利用者自身の agy の許可ルールは引き継ぐ）。2026-12-03 実測で、これでこのリポジトリの `bun test` が agy の中で通った。
 *
 * MCP のツールは、設定の agy.allowRules のルールを同じ `--settings` に足した回だけ使える。ヘッドレスの agy は確認を出せず、
 * 許可の無い MCP のツールを呼ぶと自動で拒否して、その場で会話ごと打ち切る（終了コード 0・空の応答。2026-12-05 実測、agy 1.5.24）。
 * 許可が無い限り再実行しても同じ所で止まるので、拒否された対象をツールのエラー文から拾って案内に出す。
 * 利用者の設定の ask に重なるツールも、許可ルールを渡していても同じように打ち切られる（Deny > Ask > Allow）。deny に重なるツールは
 * エラーになるだけで、会話は打ち切られずに続く（どちらも 2026-12-05 実測）。
 *
 * 失敗の判定は終了コードだけに頼らない。操作が拒否されて途中で終わっても、終了コード 0・status SUCCESS で
 * 空の応答を返すことがあるので、`--output-format stream-json` の結果行を読み、構造化された最終応答
 * （`structured_output`）が無いか、拒否された操作があれば（途中で打ち切られた不完全なレビューかもしれない）失敗にする。agy には `--ephemeral` に当たるものが無く、
 * レビューのたびに agy の会話履歴が 1 件ずつ残る。
 */
import { constants } from 'node:fs';
import { cp, lstat, mkdir, realpath, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import * as v from 'valibot';
import { PROJECT_CONFIG_PATH } from '../config';
import { readTextIfExists, writeJson } from '../fs';
import { withoutGitLocalEnv } from '../git';
import { type ProcessResult, runProcess } from '../process';
import { createReviewCopy, type ReviewCopy } from '../review-copy';
import { ReviewerOutputSchema } from '../review-result';
import { errorMessage, formatIssues } from '../util';
import type { Reviewer, ReviewerAttempt } from './types';
import { t } from '../i18n';

export type AgyArgsInput = {
	model: string | null;
	effort: string | null;
	schemaPath: string;
	timeoutMinutes: number;
	/** `--settings` に渡す設定ファイル。null なら付けない */
	settingsPath: string | null;
};

/** 依頼文は最後の `-p` の値として渡す（`-p` の直後に別のフラグを置くと、それを依頼文と取り違える） */
export const buildAgyArgs = (input: AgyArgsInput): string[] => [
	'--sandbox',
	'--disable-slash-commands',
	'--output-format',
	'stream-json',
	'--json-schema',
	input.schemaPath,
	'--print-timeout',
	`${input.timeoutMinutes}m`,
	...(input.model === null ? [] : ['--model', input.model]),
	...(input.effort === null ? [] : ['--effort', input.effort]),
	...(input.settingsPath === null ? [] : ['--settings', input.settingsPath]),
	'-p',
];

/** agy が `--print-timeout` で自分から終わるのを待つ猶予。過ぎたら止める */
const KILL_GRACE_MS = 60_000;

/** print-timeout で打ち切られたときの終了コード */
const PRINT_TIMEOUT_EXIT_CODE = 3;

const AgyResultSchema = v.object({
	status: v.string(),
	response: v.optional(v.string()),
	error: v.optional(v.string()),
	finished_reason: v.optional(v.string()),
	structured_output: v.optional(v.unknown()),
	denied_actions: v.optional(
		v.array(
			v.object({
				action: v.optional(v.string()),
				display_name: v.optional(v.string()),
			}),
		),
	),
});
export type AgyResult = v.InferOutput<typeof AgyResultSchema>;

export type AgyStream = {
	/** 最後の result イベント。無ければ null */
	result: AgyResult | null;
	/** 実行したコマンド（ログ用） */
	commands: string[];
	/** 権限の確認で拒否された操作。ツールのエラー文から拾った、ルールの形（`mcp(supabase/execute_sql)`） */
	deniedRules: string[];
};

/** 権限で拒否されたツールのエラー文（`permission check failed for mcp "supabase/execute_sql": user denied permission ...`） */
const PERMISSION_DENIED_PATTERN = /permission check failed for (\w+) "([^"]+)"/;

/** `--output-format stream-json` の出力（1 行 1 イベントの NDJSON）から、結果・実行したコマンド・拒否された操作を取り出す */
export const parseAgyStream = (stdout: string): AgyStream => {
	let result: AgyResult | null = null;
	const commands: string[] = [];
	const deniedRules = new Set<string>();
	for (const line of stdout.split('\n')) {
		if (line.trim() === '') continue;
		let event: unknown;
		try {
			event = JSON.parse(line);
		} catch {
			continue;
		}
		if (typeof event !== 'object' || event === null) continue;
		const record = event as Record<string, unknown>;
		if (record.event === 'result') {
			const parsed = v.safeParse(AgyResultSchema, record.result);
			if (parsed.success) result = parsed.output;
			continue;
		}
		const step = record.step_update as
			| {
					state?: unknown;
					tool_info?: {
						parameters?: { CommandLine?: unknown };
						error?: { message?: unknown };
					};
			  }
			| undefined;
		const command = step?.tool_info?.parameters?.CommandLine;
		if (step?.state === 'DONE' && typeof command === 'string') {
			commands.push(command);
		}
		const errorText = step?.tool_info?.error?.message;
		if (step?.state === 'ERROR' && typeof errorText === 'string') {
			const denied = PERMISSION_DENIED_PATTERN.exec(errorText);
			if (denied !== null) deniedRules.add(`${denied[1]}(${denied[2]})`);
		}
	}
	return { result, commands, deniedRules: [...deniedRules] };
};

/** `mcp(...)` のルールの対象。`mcp(*)` はサーバーもツールも `*`。mcp のルールでなければ null */
const parseMcpRule = (rule: string): { server: string; tool: string } | null => {
	const target = /^mcp\((.*)\)$/s.exec(rule)?.[1];
	if (target === undefined) return null;
	if (target === '*') return { server: '*', tool: '*' };
	const slash = target.indexOf('/');
	return slash <= 0
		? null
		: { server: target.slice(0, slash), tool: target.slice(slash + 1) };
};

/**
 * 2 つの mcp のルールが同じツールに当たりうるか（`*` はどれにも当たる）。拒否された対象が渡した許可ルールに入っているかと、
 * 利用者の deny・ask が許可ルールに重なるかを見る
 */
export const mcpRulesOverlap = (a: string, b: string): boolean => {
	const x = parseMcpRule(a);
	const y = parseMcpRule(b);
	if (x === null || y === null) return false;
	if (x.server === '*' || y.server === '*') return true;
	return (
		x.server === y.server && (x.tool === '*' || y.tool === '*' || x.tool === y.tool)
	);
};

/**
 * 案内のコマンドの例（`--agy-allow-rule '...'`）に載せてよい対象。対象の名前は agy の出力から来るので、英数字と `_`・`-`・`.`
 * （ツールは `/` も）だけのものに限る（引用符などシェルで意味を持つ文字を、そのままコマンドの例に入れない）
 */
const HINT_SAFE_MCP_RULE = /^mcp\([A-Za-z0-9_.-]+\/[A-Za-z0-9_.\/-]+\)$/;

/**
 * MCP の拒否で打ち切られたときの案内。許可が無い限り再実行では直らないので、拒否された対象と足し方を出す。
 * 設定は Run の開始時に保存されるので、進行中の Run には request-review の `--agy-allow-rule` で足す
 */
const describeMcpDenial = (
	targets: readonly string[],
	allowRules: readonly string[],
): string => {
	const missing = targets.filter(
		(target) => !allowRules.some((rule) => mcpRulesOverlap(rule, target)),
	);
	if (targets.length > 0 && missing.length === 0) {
		return t(
			`agy が MCP のツール（${targets.join('、')}）を呼ぼうとして拒否され、レビューが途中で打ち切られました。許可ルール（${allowRules.join(', ')}）は渡しています。利用者の agy の設定（~/.gemini/antigravity-cli/settings.json の permissions の ask や、toolPermission の strict）が許可より優先されていないか確かめ、依頼者に報告してください`,
			`agy was denied when it tried to call MCP tools (${targets.join(', ')}), and the review was cut off. The permission rules (${allowRules.join(', ')}) were passed. Check whether the user's own agy settings (permissions.ask or a strict toolPermission in ~/.gemini/antigravity-cli/settings.json) take precedence over them, and report to the user`,
		);
	}
	const [what, rule] =
		missing.length === 0
			? [
					t('MCP のツール', 'MCP tool'),
					t(
						"'mcp(<サーバー>/<ツール>)'（対象はログの「permission check failed for mcp」の行で確かめる）",
						"'mcp(<server>/<tool>)' (find the target in the \"permission check failed for mcp\" line of the log)",
					),
				]
			: [t(`MCP のツール（${missing.join('、')}）`, `MCP tool (${missing.join(', ')})`), `'${missing.join(',')}'`];
	return t(
		`agy が、許可していない ${what}を呼ぼうとして、レビューが途中で打ち切られました。許可しない限り、再実行しても同じ所で止まります。依頼者に報告し、許可するかを決めてもらってください。許可するときは、request-review に --agy-allow-rule ${rule} を付けて再実行します（この Run の残りのラウンドにも効く。次の Run からも使うなら ${PROJECT_CONFIG_PATH} の agy.allowRules に足す）。許可せずに、このラウンドを残りのレビュアーだけで進めるなら --skip-reviewer agy を使います`,
		`agy tried to call an ${what} that is not permitted, and the review was cut off. Unless it is permitted, a rerun will stop at the same place. Report this to the user and let them decide whether to permit it. To permit it, rerun request-review with --agy-allow-rule ${rule} (this also applies to the remaining rounds of this Run; to use it in future Runs, add it to agy.allowRules in ${PROJECT_CONFIG_PATH}). To continue this round with only the other reviewers instead, use --skip-reviewer agy`,
	);
};

/** 実行結果から、レビューの成否を決める。allowRules は、その回に渡した MCP の許可ルール（拒否されたときの案内に使う） */
export const judgeAgyRun = (
	run: ProcessResult,
	timeoutMinutes: number,
	allowRules: readonly string[] = [],
): Pick<ReviewerAttempt, 'notes' | 'outcome'> => {
	const { result, commands, deniedRules } = parseAgyStream(run.stdout);
	const deniedActions = result?.denied_actions ?? [];
	const denied = deniedActions.map(
		(item) => item.display_name ?? item.action ?? t('不明', 'unknown'),
	);
	const notes = [
		t(
			`実行したコマンド: ${commands.length === 0 ? 'なし' : commands.join(' / ')}`,
			`Commands run: ${commands.length === 0 ? 'none' : commands.join(' / ')}`,
		),
		...(denied.length === 0 ? [] : [t(`拒否された操作: ${denied.join('、')}`, `Denied actions: ${denied.join(', ')}`)]),
		...(deniedRules.length === 0 ? [] : [t(
			`拒否された対象: ${deniedRules.join('、')}`,
			`Denied targets: ${deniedRules.join(', ')}`,
		)]),
	];
	const failed = (message: string) => ({
		notes,
		outcome: { ok: false as const, message },
	});
	if (run.timedOut || run.exitCode === PRINT_TIMEOUT_EXIT_CODE) {
		return failed(t(
			`agy のレビューを ${timeoutMinutes} 分で打ち切りました`,
			`The agy review timed out after ${timeoutMinutes} min`,
		));
	}
	if (run.exitCode !== 0) {
		return failed(t(`agy が失敗しました（exit ${run.exitCode}）`, `agy failed (exit ${run.exitCode})`));
	}
	if (result === null) {
		return failed(t('agy の出力に結果（result イベント）がありません', "agy's output has no result (result event)"));
	}
	if (result.status !== 'SUCCESS' || result.finished_reason !== undefined) {
		return failed(
			t(
				`agy が最後まで終わりませんでした（status ${result.status}${result.finished_reason === undefined ? '' : ` / ${result.finished_reason}`}${result.error ? `: ${result.error}` : ''}）`,
				`agy did not finish (status ${result.status}${result.finished_reason === undefined ? '' : ` / ${result.finished_reason}`}${result.error ? `: ${result.error}` : ''})`,
			),
		);
	}
	if (deniedActions.some((item) => item.action === 'mcp')) {
		return failed(
			describeMcpDenial(
				deniedRules.filter((rule) => HINT_SAFE_MCP_RULE.test(rule)),
				allowRules,
			),
		);
	}
	if (denied.length > 0) {
		return failed(
			t(
				`agy が許可されていない操作（${denied.join('、')}）を試み、レビューが途中で終わったおそれがあります。同じコマンドで再実行するか、依頼者に報告してください`,
				`agy attempted actions that are not permitted (${denied.join(', ')}), so the review may have ended early. Rerun the same command, or report to the user`,
			),
		);
	}
	if (result.structured_output === undefined) {
		return failed(
			t(
				'agy の応答に構造化された最終応答（structured_output）がありません',
				"agy's response has no structured final response (structured_output)",
			),
		);
	}
	const parsed = v.safeParse(ReviewerOutputSchema, result.structured_output);
	if (!parsed.success) {
		return failed(
			t(
				`agy の最終応答の形式が不正です: ${formatIssues(parsed.issues)}`,
				`agy's final response is invalid: ${formatIssues(parsed.issues)}`,
			),
		);
	}
	return { notes, outcome: { ok: true, output: parsed.output } };
};

/** `~` と `~/...` を home に置き換える */
export const expandHome = (path: string, home: string): string =>
	path === '~' ? home : path.startsWith('~/') ? join(home, path.slice(2)) : path;

const realpathOrNull = (path: string): Promise<string | null> =>
	realpath(path).catch(() => null);

const exists = (path: string): Promise<boolean> =>
	lstat(path).then(
		() => true,
		() => false,
	);

/** 複製に使うコマンド（候補を順に試す）。速く容量を食わない、ファイルシステムの複製（CoW）を優先する */
export const cloneCommands = (
	platform: NodeJS.Platform,
	source: string,
	target: string,
): [string, string[]][] => {
	if (platform === 'darwin') return [['cp', ['-c', '-R', source, target]]]; // APFS の clonefile
	if (platform === 'linux') return [['cp', ['-R', '--reflink=auto', source, target]]]; // btrfs・XFS などの reflink。無理なら普通のコピー
	return [];
};

/**
 * source を target に複製する（リンクではなく、コピーの中の本物のファイルにする）。
 * リンクで置くと、Bun や Node はリンク先の実体（元のリポジトリの中）から親をさかのぼって依存を探し、サンドボックスが隠した
 * 元のリポジトリのディレクトリに阻まれて、依存先を持つパッケージの読み込みが `Cannot find package` で落ちる（2026-12-10 に agy 1.5.28 で実測）。
 * 複製なら、コピーの中だけで解決が閉じる。中のシンボリックリンクはそのまま写す（相対リンクはコピーの中を指す）。
 * 複製のコマンドが無いか失敗したら、Node の fs.cp（使えればファイルごとに CoW、無理なら普通のコピー）に切り替え、補足に書く。
 */
export const copyInto = async (
	source: string,
	target: string,
	platform: NodeJS.Platform = process.platform,
): Promise<string[]> => {
	await mkdir(dirname(target), { recursive: true });
	const failures: string[] = [];
	for (const [command, args] of cloneCommands(platform, source, target)) {
		const result = await runProcess(command, args, { cwd: dirname(target) }).catch(
			(error: unknown) => ({ exitCode: null, stderr: errorMessage(error) }),
		);
		if (result.exitCode === 0) return [];
		failures.push(`${command} ${args.slice(0, -2).join(' ')}: ${result.stderr.trim() || t(
			`終了コード ${result.exitCode}`,
			`exit code ${result.exitCode}`,
		)}`);
		await rm(target, { recursive: true, force: true });
	}
	await cp(source, target, {
		recursive: true,
		verbatimSymlinks: true,
		errorOnExist: true,
		force: false,
		mode: constants.COPYFILE_FICLONE,
	});
	return failures.map((failure) => t(
		`複製のコマンドが使えず、fs.cp でコピーしました（${failure}）`,
		`The clone command did not work, so the files were copied with fs.cp (${failure})`,
	));
};

/**
 * コピーが alternates で読む、元のリポジトリのオブジェクトの置き場所（実体のパス。入れ子の alternates もたどる）。
 * サンドボックスがこれを隠すと、コピーの中の `git diff` や `git status` が `fatal: bad object HEAD` で落ちる（2026-12-03 実測）
 */
export const findAlternateObjectDirs = async (
	objectsDir: string,
	seen: Set<string> = new Set(),
): Promise<string[]> => {
	const text = await readTextIfExists(join(objectsDir, 'info', 'alternates')).catch(
		() => null,
	);
	if (text === null) return [];
	const found: string[] = [];
	for (const line of text.split('\n')) {
		const entry = line.trim();
		if (entry === '' || entry.startsWith('#')) continue;
		const real = await realpathOrNull(
			isAbsolute(entry) ? entry : resolve(objectsDir, entry),
		);
		if (real === null || seen.has(real)) continue;
		seen.add(real);
		found.push(real, ...(await findAlternateObjectDirs(real, seen)));
	}
	return found;
};

export type SandboxAccess = {
	/** `read_file(...)` の許可ルール */
	rules: string[];
	/** ログに添える補足（飛ばした場所など） */
	notes: string[];
};

/**
 * readPaths と linkPaths から、サンドボックスに見せる場所の許可ルールを作り、linkPaths をコピーの中に複製する。
 * コピーが読む元のリポジトリのオブジェクト（.git/objects）は、設定に関わらず読み取りを許可する（依頼文の `git diff HEAD <ツリー>` を通すため）。
 * サンドボックスはリンクをたどった先の実体で判定するので、実体のパスを許可する（readPaths は、agy 自身のファイル操作用に元の書き方のパスも足す）。
 * 無い場所は飛ばして補足に書く（チームの人によってツールの置き場所が違っても、レビューは止めない）。
 */
export const prepareSandboxAccess = async (input: {
	copyDir: string;
	repoRoot: string;
	readPaths: readonly string[];
	linkPaths: readonly string[];
	home: string;
}): Promise<SandboxAccess> => {
	const rules = new Set<string>();
	const notes: string[] = [];
	const allow = (...paths: string[]) => {
		for (const path of paths) rules.add(`read_file(${path})`);
	};
	for (const raw of input.readPaths) {
		const path = expandHome(raw, input.home);
		const real = await realpathOrNull(path);
		if (real === null) {
			notes.push(t(
				`agy.readPaths の ${raw} が無いので、許可していません`,
				`${raw} in agy.readPaths does not exist, so it was not permitted`,
			));
			continue;
		}
		allow(path, real);
	}
	for (const path of input.linkPaths) {
		const source = join(input.repoRoot, path);
		const real = await realpathOrNull(source);
		if (real === null) {
			notes.push(t(
				`agy.linkPaths の ${path} がリポジトリに無いので、複製していません`,
				`${path} in agy.linkPaths is not in the repository, so it was not duplicated`,
			));
			continue;
		}
		const target = join(input.copyDir, path);
		if (await exists(target)) {
			notes.push(
				t(
					`agy.linkPaths の ${path} はレビュー対象のスナップショットにあるので、複製していません`,
					`${path} in agy.linkPaths is in the snapshot under review, so it was not duplicated`,
				),
			);
			continue;
		}
		for (const failure of await copyInto(real, target)) notes.push(t(
			`agy.linkPaths の ${path}: ${failure}`,
			`${path} in agy.linkPaths: ${failure}`,
		));
		// 中の絶対パスのリンク（.venv/bin の python など）が元の場所を指していても読めるよう、元の実体も許可する
		allow(real);
	}
	for (const dir of await findAlternateObjectDirs(join(input.copyDir, '.git', 'objects'))) {
		allow(dir);
	}
	return { rules: [...rules], notes };
};

/** 利用者の agy の設定ファイル（許可ルールを引き継ぐため。読むだけで、書き込まない） */
const userAgySettingsPath = (home: string): string =>
	join(home, '.gemini', 'antigravity-cli', 'settings.json');

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * `--settings` に渡す設定。利用者の設定の `permissions`（deny や ask を含む）に、allow のルールを足したもの。
 * `--settings` が利用者の permissions を置き換えても、利用者の deny が外れないようにする（Deny > Ask > Allow なので、利用者の deny・ask が勝つ）。
 * 足すルールが無ければ null（`--settings` を付けず、利用者の設定のまま動かす）
 */
export const buildAgySettings = (
	userSettings: unknown,
	rules: readonly string[],
): { permissions: Record<string, unknown> } | null => {
	if (rules.length === 0) return null;
	const permissions =
		isRecord(userSettings) && isRecord(userSettings.permissions)
			? userSettings.permissions
			: {};
	const allow = Array.isArray(permissions.allow) ? permissions.allow : [];
	return { permissions: { ...permissions, allow: [...allow, ...rules] } };
};

/** 利用者の設定の permissions.<list> のうち、文字列のルール */
export const userPermissionRules = (
	userSettings: unknown,
	list: 'allow' | 'ask' | 'deny',
): string[] => {
	const rules =
		isRecord(userSettings) && isRecord(userSettings.permissions)
			? userSettings.permissions[list]
			: undefined;
	return Array.isArray(rules)
		? rules.filter((rule): rule is string => typeof rule === 'string')
		: [];
};

export const readUserAgySettings = async (home: string): Promise<unknown> => {
	const text = await readTextIfExists(userAgySettingsPath(home)).catch(() => null);
	if (text === null) return {};
	try {
		return JSON.parse(text.replace(/^\uFEFF/, ''));
	} catch {
		return {};
	}
};

export const agyReviewer: Reviewer = {
	id: 'agy',
	run: async (invocation) => {
		const settingsPath = `${invocation.filePrefix}.agy-settings.json`;
		const describe = (args: readonly string[]) =>
			`agy ${args.join(' ')} "$(cat ${invocation.promptDisplayPath})"`;
		const argsFor = (withSettings: boolean) =>
			buildAgyArgs({
				model: invocation.model,
				effort: invocation.effort,
				schemaPath: invocation.schemaPath,
				timeoutMinutes: invocation.timeoutMinutes,
				settingsPath: withSettings ? settingsPath : null,
			});
		const notStarted = (message: string, notes: string[] = []): ReviewerAttempt => ({
			commandLine: describe(argsFor(false)),
			process: null,
			notes,
			outcome: { ok: false, message },
		});
		let copy: ReviewCopy;
		try {
			copy = await createReviewCopy(
				invocation.git,
				invocation.repoRoot,
				invocation.tree,
			);
		} catch (error) {
			return notStarted(
				t(`レビュー用のコピーを作れません: ${errorMessage(error)}`, `Cannot create the review copy: ${errorMessage(error)}`),
			);
		}
		try {
			const home = homedir();
			const { allowRules } = invocation.agy;
			let access: SandboxAccess;
			let settings: ReturnType<typeof buildAgySettings>;
			try {
				access = await prepareSandboxAccess({
					copyDir: copy.dir,
					repoRoot: invocation.repoRoot,
					readPaths: invocation.agy.readPaths,
					linkPaths: invocation.agy.linkPaths,
					home,
				});
				settings = buildAgySettings(await readUserAgySettings(home), [
					...access.rules,
					...allowRules,
				]);
				if (settings !== null) await writeJson(settingsPath, settings);
			} catch (error) {
				return notStarted(
					t(
						`agy のサンドボックスに見せる場所を用意できません: ${errorMessage(error)}`,
						`Cannot prepare the locations exposed to agy's sandbox: ${errorMessage(error)}`,
					),
				);
			}
			const args = argsFor(settings !== null);
			const accessNotes = [
				...(access.rules.length === 0
					? []
					: [t(
						`サンドボックスに読み取り専用で見せる場所: ${access.rules.join(' ')}`,
						`Locations exposed read-only to the sandbox: ${access.rules.join(' ')}`,
					)]),
				...(allowRules.length === 0
					? []
					: [t(
						`MCP の許可ルール（agy.allowRules）: ${allowRules.join(' ')}`,
						`MCP permission rules (agy.allowRules): ${allowRules.join(' ')}`,
					)]),
				...access.notes,
			];
			let run: ProcessResult;
			try {
				run = await runProcess('agy', [...args, invocation.prompt], {
					cwd: copy.dir,
					env: withoutGitLocalEnv(process.env),
					timeoutMs: invocation.timeoutMinutes * 60_000 + KILL_GRACE_MS,
					onSpawn: invocation.onSpawn,
				});
			} catch (error) {
				return notStarted(
					t(`agy を起動できません: ${errorMessage(error)}`, `Cannot start agy: ${errorMessage(error)}`),
					accessNotes,
				);
			}
			const judged = judgeAgyRun(run, invocation.timeoutMinutes, allowRules);
			return {
				commandLine: `(cd ${copy.dir}) ${describe(args)}`,
				process: run,
				notes: [...accessNotes, ...judged.notes],
				outcome: judged.outcome,
			};
		} finally {
			await copy.remove();
		}
	},
};
