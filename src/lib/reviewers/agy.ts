/**
 * The agy (Antigravity CLI) reviewer. Calls the unmodified CLI headlessly (`agy -p`), the form that Antigravity's
 * terms allow for calls from another harness. Credentials are never used directly.
 *
 * agy has no mode equivalent to Codex's `-s read-only` (plan mode returns only the preamble of a plan and stops,
 * and trying even one command that is not allowed ends the review there; measured on 2026-12-03). It therefore
 * runs in a throwaway clone with the snapshot expanded into it (review-copy.ts), so that it cannot write to the
 * user's working tree, branches, stashes or configuration. `--sandbox` also narrows what commands can reach.
 *
 * The sandbox hides locations that are not allowed, so on its own it cannot start a node or bun that lives under
 * the home directory (mise and the like), nor use dependencies missing from the copy (node_modules). agy.readPaths
 * in the settings are shown read-only, and agy.linkPaths are replicated into the copy from the same place in the
 * original repository (a file system clone on macOS APFS, Linux btrfs and the like, which is fast and takes little
 * space. With links, a package that has dependencies looks for them by walking up the original repository and is
 * blocked by the sandbox; see copyInto).
 * The original .git/objects, which the copy reads through alternates, is also shown read-only (by passing
 * `read_file(...)` allow rules with `--settings`; the user's own agy allow rules are carried over). Measured on
 * 2026-12-03: with this, this repository's `bun test` passed inside agy.
 *
 * MCP tools can be used only in runs where the agy.allowRules rules from the settings are added to the same
 * `--settings`. Headless agy cannot ask for confirmation; when an MCP tool that is not allowed is called, it
 * denies it automatically and ends the whole conversation on the spot (exit code 0 and an empty response; measured
 * on 2026-12-05 with agy 1.5.24).
 * Unless it is allowed, a rerun stops at the same point, so the denied target is picked out of the tool's error
 * message and shown in the guidance.
 * Tools matching an ask rule in the user's settings end the conversation in the same way even when an allow rule
 * is passed (Deny > Ask > Allow). Tools matching a deny rule only return an error, and the conversation goes on
 * without being cut off (both measured on 2026-12-05).
 *
 * Failure is not judged by the exit code alone. Even when an operation is denied and the run ends midway, agy may
 * return an empty response with exit code 0 and status SUCCESS, so the result line of
 * `--output-format stream-json` is read, and the review fails if there is no structured final response (`structured_output`) or if
 * any operation was denied (it may be an incomplete review that was cut off). agy has no equivalent of
 * `--ephemeral`, so every review leaves one entry in agy's conversation history.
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
	/** Settings file passed with `--settings`. null means the flag is not added */
	settingsPath: string | null;
};

/**
 * The prompt is passed as the value of the final `-p` (if another flag came right after `-p`, it would be taken as
 * the prompt)
 */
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

/** Grace period for agy to exit by itself on `--print-timeout`. After that it is stopped */
const KILL_GRACE_MS = 60_000;

/** Exit code when cut off by print-timeout */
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
	/** The last result event, or null if there is none */
	result: AgyResult | null;
	/** Commands that were run (for the log) */
	commands: string[];
	/**
	 * Operations denied by a permission check, in rule form (`mcp(supabase/execute_sql)`), taken from the tool's error
	 * message
	 */
	deniedRules: string[];
};

/**
 * Error message of a tool denied by permissions
 * (`permission check failed for mcp "supabase/execute_sql": user denied permission ...`)
 */
const PERMISSION_DENIED_PATTERN = /permission check failed for (\w+) "([^"]+)"/;

/**
 * Extracts the result, the commands run and the denied operations from the output of `--output-format stream-json`
 * (NDJSON, one event per line)
 */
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

/** Target of an `mcp(...)` rule. For `mcp(*)` both server and tool are `*`. null if it is not an mcp rule */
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
 * Whether two mcp rules can match the same tool (`*` matches anything). Used to see whether a denied target is
 * covered by the allow rules that were passed, and whether the user's deny or ask rules overlap the allow rules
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
 * Targets that may appear in the example command in the guidance (`--agy-allow-rule '...'`). The names come from
 * agy's output, so they are limited to alphanumerics, `_`, `-` and `.` (and `/` for tools), so that quotes and
 * other characters with meaning in a shell never go straight into an example command
 */
const HINT_SAFE_MCP_RULE = /^mcp\([A-Za-z0-9_.-]+\/[A-Za-z0-9_.\/-]+\)$/;

/**
 * Guidance for when an MCP denial cut the review off. A rerun does not help unless the tool is allowed, so it
 * shows the denied target and how to add it.
 * Settings are saved when the Run starts, so for a Run in progress the rule is added with request-review's
 * `--agy-allow-rule`.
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

/**
 * Decides from the execution result whether the review succeeded. allowRules are the MCP allow rules passed in
 * that run (used in the guidance on a denial)
 */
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

/** Replaces `~` and `~/...` with home */
export const expandHome = (path: string, home: string): string =>
	path === '~' ? home : path.startsWith('~/') ? join(home, path.slice(2)) : path;

const realpathOrNull = (path: string): Promise<string | null> =>
	realpath(path).catch(() => null);

const exists = (path: string): Promise<boolean> =>
	lstat(path).then(
		() => true,
		() => false,
	);

/**
 * Commands used for replication (candidates are tried in order). Prefers a file system clone (CoW), which is fast
 * and takes little space
 */
export const cloneCommands = (
	platform: NodeJS.Platform,
	source: string,
	target: string,
): [string, string[]][] => {
	if (platform === 'darwin') return [['cp', ['-c', '-R', source, target]]]; // clonefile on APFS
	if (platform === 'linux') return [['cp', ['-R', '--reflink=auto', source, target]]]; // reflink on btrfs, XFS and the like; an ordinary copy if not possible
	return [];
};

/**
 * Replicates source to target (as real files inside the copy, not as a link).
 * With a link, Bun and Node look for dependencies by walking up from the link's real location (inside the original
 * repository), are blocked by the original repository's directories that the sandbox hides, and loading a package
 * that has dependencies fails with `Cannot find package` (measured on 2026-12-10 with agy 1.5.28).
 * With a replica, resolution stays within the copy. Symbolic links inside are copied as they are (relative links
 * point inside the copy).
 * If there is no replication command or it fails, this falls back to Node's fs.cp (CoW per file where available,
 * an ordinary copy otherwise) and says so in the notes.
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
 * Where the original repository's objects that the copy reads through alternates are stored (real paths; nested
 * alternates are followed too).
 * If the sandbox hides them, `git diff` and `git status` in the copy fail with `fatal: bad object HEAD` (measured
 * on 2026-12-03).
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
	/** `read_file(...)` allow rules */
	rules: string[];
	/** Extra notes for the log (skipped locations and so on) */
	notes: string[];
};

/**
 * Builds the allow rules for the locations shown to the sandbox from readPaths and linkPaths, and replicates
 * linkPaths into the copy.
 * Reading the original repository's objects that the copy uses (.git/objects) is allowed whatever the settings say
 * (so that `git diff HEAD <tree>` in the prompt works).
 * The sandbox judges by the real location after following links, so real paths are allowed (for readPaths the path
 * as written is added too, for agy's own file operations).
 * Missing locations are skipped and mentioned in the notes (tools may be installed in different places for each
 * team member, and that should not stop the review).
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
		// Allow the original location too, so that absolute links inside (python in .venv/bin, for example) that point to
		// it can be read
		allow(real);
	}
	for (const dir of await findAlternateObjectDirs(join(input.copyDir, '.git', 'objects'))) {
		allow(dir);
	}
	return { rules: [...rules], notes };
};

/** The user's agy settings file (to carry over the allow rules; it is only read, never written) */
const userAgySettingsPath = (home: string): string =>
	join(home, '.gemini', 'antigravity-cli', 'settings.json');

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Settings passed with `--settings`: the `permissions` in the user's settings (including deny and ask) with rules
 * added to allow.
 * This keeps the user's deny rules even if `--settings` replaces the user's permissions (Deny > Ask > Allow, so
 * the user's deny and ask win).
 * null if there are no rules to add (`--settings` is not passed, and agy runs with the user's settings as they
 * are).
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

/** The rules in permissions.<list> of the user's settings that are strings */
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
