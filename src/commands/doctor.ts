/**
 * Diagnoses the installation. Checks and lists what review-loop needs (Bun, the CLIs and logins of the reviewers
 * enabled in the settings, git, the settings, permission allow rules, lint and tests, leftover Runs). It does not
 * ask the reviewers for a review. Whether the Stop hook works and whether permission prompts appear during the
 * loop can only be checked by running inside Claude Code, so that is left to the trial run that the doctor skill
 * guides.
 *
 *   bun dist/doctor.mjs [--run-commands] [--language <ja|en>]
 *
 * The exit code is 1 if there is even one NG.
 */
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
	DEFAULT_CONFIG,
	describeConfig,
	loadConfig,
	PROJECT_CONFIG_PATH,
	type ReviewerId,
	type ReviewLoopConfig,
} from '../lib/config';
import { readTextIfExists } from '../lib/fs';
import { createGitRunner, findRepoRoot } from '../lib/git';
import { runProcess } from '../lib/process';
import {
	expandHome,
	mcpRulesOverlap,
	readUserAgySettings,
	userPermissionRules,
} from '../lib/reviewers/agy';
import {
	findActiveRuns,
	listRunStates,
	PHASE_LABELS,
	parseLanguage,
	workspaceFor,
} from '../lib/state';
import { errorMessage, parseFlags, scriptCommand } from '../lib/util';
import { localizedRecord, t } from '../lib/i18n';

const pathExists = (path: string): Promise<boolean> =>
	stat(path).then(
		() => true,
		() => false,
	);

export const MIN_BUN_VERSION = '1.3.0';

/** Time limit when lint and tests are run as a check */
const COMMAND_TIMEOUT_MS = 10 * 60 * 1000;

export type CheckStatus = 'ok' | 'warn' | 'fail';
export type CheckResult = {
	label: string;
	status: CheckStatus;
	detail: string;
	/** How to fix it. Not shown when ok */
	hint?: string;
};

const STATUS_MARKS = localizedRecord<CheckStatus>(
	{ ok: '[OK]  ', warn: '[注意]', fail: '[NG]  ' },
	{ ok: '[OK]  ', warn: '[WARN]', fail: '[NG]  ' },
);

/** Compares versions of the form `1.3.0`. Anything other than numbers (`-canary` and so on) is ignored */
export const isVersionAtLeast = (version: string, min: string): boolean => {
	const parse = (text: string) =>
		text.split('.').map((part) => Number.parseInt(part, 10) || 0);
	const a = parse(version);
	const b = parse(min);
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const diff = (a[i] ?? 0) - (b[i] ?? 0);
		if (diff !== 0) return diff > 0;
	}
	return true;
};

const escapeRegExp = (text: string): string =>
	text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether a Claude Code Bash allow rule matches a command. `*` is any string, and a trailing `:*` is the old
 * notation for a prefix match.
 * It does not imitate the real matching in full (splitting compound commands and so on), so doctor uses it as a
 * rough guide.
 */
export const matchesAllowRule = (rule: string, command: string): boolean => {
	if (rule === 'Bash') return true;
	const inner = /^Bash\((.*)\)$/s.exec(rule)?.[1];
	if (inner === undefined) return false;
	const pattern = inner.endsWith(':*') ? `${inner.slice(0, -2)}*` : inner;
	return new RegExp(
		`^${pattern.split('*').map(escapeRegExp).join('.*')}$`,
		's',
	).test(command);
};

export type SettingsFile = { path: string; text: string | null };

/**
 * Finds the first rule matching the command in permissions.allow of the settings files.
 * Even after a rule is found the remaining files are read, and every file that cannot be parsed as JSON is
 * returned.
 */
export const findAllowRule = (
	files: readonly SettingsFile[],
	command: string,
): { match: { path: string; rule: string } | null; unreadable: string[] } => {
	const unreadable: string[] = [];
	let match: { path: string; rule: string } | null = null;
	for (const { path, text } of files) {
		if (text === null) continue;
		let allow: unknown;
		try {
			allow = JSON.parse(text)?.permissions?.allow;
		} catch {
			unreadable.push(path);
			continue;
		}
		if (match !== null || !Array.isArray(allow)) continue;
		const rule = allow.find(
			(item): item is string =>
				typeof item === 'string' && matchesAllowRule(item, command),
		);
		if (rule !== undefined) match = { path, rule };
	}
	return { match, unreadable };
};

export const checkBun = (version: string = Bun.version): CheckResult =>
	isVersionAtLeast(version, MIN_BUN_VERSION)
		? { label: 'Bun', status: 'ok', detail: version }
		: {
				label: 'Bun',
				status: 'fail',
				detail: t(`${version}（${MIN_BUN_VERSION} 以上が必要）`, `${version} (${MIN_BUN_VERSION} or later is required)`),
				hint: t('bun upgrade で更新する', 'Update with bun upgrade'),
			};

export const checkCodex = async (cwd: string): Promise<CheckResult[]> => {
	let version: string;
	try {
		const result = await runProcess('codex', ['--version'], { cwd });
		if (result.exitCode !== 0) {
			const output = `${result.stdout}${result.stderr}`.trim();
			return [
				{
					label: 'Codex CLI',
					status: 'fail',
					detail: t(
						`codex --version が失敗しました（exit ${result.exitCode}）${output ? `: ${output}` : ''}`,
						`codex --version failed (exit ${result.exitCode})${output ? `: ${output}` : ''}`,
					),
					hint: t(
						'codex を入れ直すか更新する（npm i -g @openai/codex など、入れたときと同じ方法で）',
						'Reinstall or update codex (the same way you installed it, such as npm i -g @openai/codex)',
					),
				},
			];
		}
		version = result.stdout.trim();
	} catch {
		return [
			{
				label: 'Codex CLI',
				status: 'fail',
				detail: t('codex が PATH にありません', 'codex is not on the PATH'),
				hint: t('https://github.com/openai/codex の手順で入れる', 'Install it following https://github.com/openai/codex'),
			},
		];
	}
	const login = await runProcess('codex', ['login', 'status'], { cwd });
	const loginText = `${login.stdout}${login.stderr}`.trim();
	return [
		{ label: 'Codex CLI', status: 'ok', detail: version },
		login.exitCode === 0
			? { label: t('Codex のログイン', 'Codex login'), status: 'ok', detail: loginText }
			: {
					label: t('Codex のログイン', 'Codex login'),
					status: 'fail',
					detail: loginText || `exit ${login.exitCode}`,
					hint: t('codex login を実行する', 'Run codex login'),
				},
	];
};

/** Warn when "remaining" in `agy usage` is below this percentage */
export const AGY_LOW_QUOTA_PERCENT = 10;

/**
 * Picks the quotas that are running low from the output of `agy usage` (tab-separated: model group, quota,
 * remaining %, reset time)
 */
export const findLowAgyQuotas = (usage: string): string[] =>
	usage
		.split('\n')
		.map((line) => line.split('\t').map((cell) => cell.trim()))
		.filter((cells) => {
			const percent = /^(\d+)%$/.exec(cells[2] ?? '');
			return percent !== null && Number(percent[1]) < AGY_LOW_QUOTA_PERCENT;
		})
		.map((cells) => t(
			`${cells[0]} の ${cells[1]}: ${cells[2]}（リセット ${cells[3] ?? '不明'}）`,
			`${cells[0]}, ${cells[1]}: ${cells[2]} (resets ${cells[3] ?? 'unknown'})`,
		));

export const checkAgy = async (cwd: string): Promise<CheckResult[]> => {
	let version: string;
	try {
		const result = await runProcess('agy', ['--version'], { cwd });
		if (result.exitCode !== 0) {
			const output = `${result.stdout}${result.stderr}`.trim();
			return [
				{
					label: t('agy（Antigravity CLI）', 'agy (Antigravity CLI)'),
					status: 'fail',
					detail: t(
						`agy --version が失敗しました（exit ${result.exitCode}）${output ? `: ${output}` : ''}`,
						`agy --version failed (exit ${result.exitCode})${output ? `: ${output}` : ''}`,
					),
					hint: t('agy update で更新するか入れ直す', 'Update with agy update, or reinstall it'),
				},
			];
		}
		version = result.stdout.trim();
	} catch {
		return [
			{
				label: t('agy（Antigravity CLI）', 'agy (Antigravity CLI)'),
				status: 'fail',
				detail: t('agy が PATH にありません', 'agy is not on the PATH'),
				hint: t(
					'https://antigravity.google/ の手順で Antigravity CLI を入れる',
					'Install Antigravity CLI following https://antigravity.google/',
				),
			},
		];
	}
	const usage = await runProcess('agy', ['usage'], { cwd });
	const usageText = `${usage.stdout}${usage.stderr}`.trim();
	const results: CheckResult[] = [
		{ label: t('agy（Antigravity CLI）', 'agy (Antigravity CLI)'), status: 'ok', detail: version },
	];
	if (usage.exitCode !== 0) {
		results.push({
			label: t('agy のログインと利用枠', 'agy login and quota'),
			status: 'fail',
			detail: usageText || t(
				`agy usage が失敗しました（exit ${usage.exitCode}）`,
				`agy usage failed (exit ${usage.exitCode})`,
			),
			hint: t(
				'端末で agy を一度対話で起動してログインする（ヘッドレスの agy -p は保存済みのログインを使う）',
				'Start agy interactively once in a terminal and log in (headless agy -p uses the saved login)',
			),
		});
		return results;
	}
	const low = findLowAgyQuotas(usage.stdout);
	results.push(
		low.length > 0
			? {
					label: t('agy のログインと利用枠', 'agy login and quota'),
					status: 'warn',
					detail: [t(
						`残りが ${AGY_LOW_QUOTA_PERCENT}% を下回っている枠があります`,
						`Some quotas have less than ${AGY_LOW_QUOTA_PERCENT}% left`,
					), ...low].join('\n'),
					hint: t(
						'リセットを待つか、そのラウンドだけ依頼者の判断で --skip-reviewer agy を使う',
						'Wait for the reset, or use --skip-reviewer agy for that round if the user decides to',
					),
				}
			: { label: t('agy のログインと利用枠', 'agy login and quota'), status: 'ok', detail: t('ログイン済み', 'logged in') },
	);
	return results;
};

/** Whether agy.readPaths and agy.linkPaths point to missing locations (warn, because a review merely skips them) */
export const checkAgyAccess = async (
	root: string,
	config: Pick<ReviewLoopConfig, 'agy'>,
	home: string = homedir(),
): Promise<CheckResult> => {
	const label = t('agy のサンドボックスに見せる場所', "Locations exposed to agy's sandbox");
	const { readPaths, linkPaths } = config.agy;
	if (readPaths.length === 0 && linkPaths.length === 0) {
		return {
			label,
			status: 'warn',
			detail: t(
				'指定なし。ホームの下（mise など）にある node や bun、node_modules などの依存がサンドボックスから見えず、agy はテストを流せないことが多い',
				'Not set. The sandbox cannot see a node or bun under your home directory (mise and so on) or dependencies such as node_modules, so agy often cannot run tests',
			),
			hint: t(
				`${PROJECT_CONFIG_PATH} の agy.readPaths にツールチェーンの場所、agy.linkPaths に node_modules などを足す`,
				`In ${PROJECT_CONFIG_PATH}, add your toolchain locations to agy.readPaths, and node_modules and the like to agy.linkPaths`,
			),
		};
	}
	const missing: string[] = [];
	for (const path of readPaths) {
		if (!(await pathExists(expandHome(path, home)))) missing.push(`readPaths: ${path}`);
	}
	for (const path of linkPaths) {
		if (!(await pathExists(join(root, path)))) missing.push(`linkPaths: ${path}`);
	}
	const summary = t(
		`読み取り ${readPaths.join(', ') || 'なし'} / 複製 ${linkPaths.join(', ') || 'なし'}`,
		`read ${readPaths.join(', ') || 'none'} / duplicate ${linkPaths.join(', ') || 'none'}`,
	);
	return missing.length === 0
		? { label, status: 'ok', detail: summary }
		: {
				label,
				status: 'warn',
				detail: [summary, t('無い場所（レビューでは飛ばす）:', 'Missing locations (skipped in reviews):'), ...missing].join('\n'),
				hint: t(
					'ツールの置き場所を確かめるか、依存を入れる（bun install など）',
					'Check where your tools are, or install the dependencies (bun install and so on)',
				),
			};
};

/**
 * Whether agy.allowRules lose to deny or ask rules in the user's own agy settings. agy decides in the order Deny >
 * Ask > Allow.
 * Tools matching ask are denied in headless mode, where no confirmation is possible, and the review is cut off.
 * Tools matching deny cannot be used, but the review continues (measured on 2026-12-05 with agy 1.5.24).
 */
export const checkAgyAllowRules = async (
	config: Pick<ReviewLoopConfig, 'agy'>,
	home: string = homedir(),
): Promise<CheckResult> => {
	const label = t('agy に渡す許可ルール', 'Permission rules passed to agy');
	const { allowRules } = config.agy;
	const settings = await readUserAgySettings(home);
	const effects = {
		deny: t('そのツールは使えないまま、レビューは続く', 'the tool stays unavailable, and the review continues'),
		ask: t(
			'呼ぶと確認を出せずに拒否され、レビューが打ち切られる',
			'calling it is denied because confirmation is impossible, and the review is cut off',
		),
	};
	const overridden = (['deny', 'ask'] as const).flatMap((list) =>
		userPermissionRules(settings, list).flatMap((userRule) =>
			allowRules
				.filter((rule) => mcpRulesOverlap(userRule, rule))
				.map(
					(rule) =>
						t(
							`${rule}: 利用者の ${list} の ${userRule} が優先される（${effects[list]}）`,
							`${rule}: your ${list} rule ${userRule} takes precedence (${effects[list]})`,
						),
				),
		),
	);
	const summary = allowRules.join(', ');
	return overridden.length === 0
		? { label, status: 'ok', detail: summary }
		: {
				label,
				status: 'warn',
				detail: [summary, t('利用者の agy の設定に負けるルール:', 'Rules overridden by your own agy settings:'), ...overridden].join('\n'),
				hint: t(
					'~/.gemini/antigravity-cli/settings.json の permissions の deny・ask を見直すか、そのツールを使わない前提でレビューを頼む（agy は deny・ask を許可より優先する）',
					'Review permissions.deny and permissions.ask in ~/.gemini/antigravity-cli/settings.json, or request reviews on the assumption that the tool is not used (agy gives deny and ask precedence over allow)',
				),
			};
};

const REVIEWER_CHECKS: Record<ReviewerId, (cwd: string) => Promise<CheckResult[]>> = {
	codex: checkCodex,
	agy: checkAgy,
};

const checkHead = async (root: string): Promise<CheckResult> => {
	const result = await createGitRunner(root)(['rev-parse', '--verify', 'HEAD']);
	return result.exitCode === 0
		? { label: 'git', status: 'ok', detail: root }
		: {
				label: 'git',
				status: 'fail',
				detail: t(
					`${root}（コミットが 1 つもありません。Run は HEAD を起点にする）`,
					`${root} (there are no commits; a Run starts from HEAD)`,
				),
				hint: t('最初のコミットを作る', 'Create the first commit'),
			};
};

const checkConfig = async (
	root: string,
): Promise<{ result: CheckResult; config: ReviewLoopConfig | null }> => {
	try {
		const config = await loadConfig(root);
		const exists = (await readTextIfExists(join(root, PROJECT_CONFIG_PATH))) !== null;
		return {
			config,
			result: {
				label: t('設定', 'Configuration'),
				status: 'ok',
				detail: [
					exists ? PROJECT_CONFIG_PATH : t(
						`${PROJECT_CONFIG_PATH} なし（既定値）`,
						`no ${PROJECT_CONFIG_PATH} (defaults)`,
					),
					...describeConfig(config),
				].join('\n'),
			},
		};
	} catch (error) {
		return {
			config: null,
			result: {
				label: t('設定', 'Configuration'),
				status: 'fail',
				detail: errorMessage(error),
				hint: t(`${PROJECT_CONFIG_PATH} を直す`, `Fix ${PROJECT_CONFIG_PATH}`),
			},
		};
	}
};

/** Where the user settings live: CLAUDE_CONFIG_DIR if it is set */
const userSettingsPath = (): string =>
	join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'settings.json');

const checkAllowRule = async (root: string): Promise<CheckResult> => {
	const label = t('権限の allow', 'Permission allow rule');
	// From outside dist (bun src/... during development), the location of the plugin cache is unknown
	const sample = scriptCommand('start-run');
	if (sample.includes('${CLAUDE_PLUGIN_ROOT}')) {
		return {
			label,
			status: 'warn',
			detail: t(
				'dist の外から実行されたので、script の場所が分からず確かめていません',
				'Not checked: this was run from outside dist, so the location of the scripts is unknown',
			),
		};
	}
	const paths = [
		join(root, '.claude', 'settings.local.json'),
		join(root, '.claude', 'settings.json'),
		userSettingsPath(),
	];
	const files = await Promise.all(
		paths.map(async (path) => ({ path, text: await readTextIfExists(path) })),
	);
	const { match, unreadable } = findAllowRule(files, `${sample} --task x`);
	const notes = unreadable.map((path) => t(`JSON として読めません: ${path}`, `Cannot be read as JSON: ${path}`));
	// Claude Code ignores unreadable settings files too, so permissions written there have no effect
	const fixUnreadable = t(
		`JSON の書き間違い（末尾のカンマ・引用符の閉じ忘れなど）を直す: ${unreadable.join(', ')}`,
		`Fix the JSON mistake (a trailing comma, an unclosed quote and so on): ${unreadable.join(', ')}`,
	);
	if (match !== null) {
		return unreadable.length > 0
			? {
					label,
					status: 'warn',
					detail: [t(`${match.rule}（${match.path}）`, `${match.rule} (${match.path})`), ...notes].join('\n'),
					hint: fixUnreadable,
				}
			: { label, status: 'ok', detail: t(`${match.rule}（${match.path}）`, `${match.rule} (${match.path})`) };
	}
	return {
		label,
		status: 'warn',
		detail: [
			t(
				`script の実行を許可する規則が見つかりません（ループの途中で確認が出ます）: ${sample}`,
				`No rule permits running the scripts (you will be prompted in the middle of the loop): ${sample}`,
			),
			...notes,
		].join('\n'),
		hint: [
			t(
				`.claude/settings.json か .claude/settings.local.json の permissions.allow に "Bash(bun */.claude/plugins/cache/review-loop/review-loop/*/dist/*)" を足す`,
				`Add "Bash(bun */.claude/plugins/cache/review-loop/review-loop/*/dist/*)" to permissions.allow in .claude/settings.json or .claude/settings.local.json`,
			),
			...(unreadable.length > 0 ? [fixUnreadable] : []),
		].join(t('。', '. ')),
	};
};

const checkCommand = async (
	label: string,
	command: string | null,
	root: string,
	run: boolean,
): Promise<CheckResult> => {
	if (command === null) {
		return { label, status: 'ok', detail: t('未設定（規約ファイルの決まりに従う）', 'not set (follow the convention files)') };
	}
	if (!run) {
		return {
			label,
			status: 'ok',
			detail: t(
				`${command}（実行はしていません。--run-commands で実行して確かめる）`,
				`${command} (not run; use --run-commands to run it and check)`,
			),
		};
	}
	const result = await runProcess('sh', ['-c', command], {
		cwd: root,
		timeoutMs: COMMAND_TIMEOUT_MS,
	});
	if (result.exitCode === 0) {
		return { label, status: 'ok', detail: t(`${command}（成功）`, `${command} (succeeded)`) };
	}
	const tail = `${result.stdout}${result.stderr}`
		.trimEnd()
		.split('\n')
		.slice(-10)
		.map((line) => `    ${line}`);
	return {
		label,
		status: 'fail',
		detail: [
			t(
				`${command}（${result.timedOut ? '打ち切り' : `exit ${result.exitCode}`}）`,
				`${command} (${result.timedOut ? 'timed out' : `exit ${result.exitCode}`})`,
			),
			...tail,
		].join('\n'),
		hint: t(
			'コマンドか、それが失敗する原因を直す（Run 中も実装と修正のたびに実行される）',
			'Fix the command or the cause of the failure (it also runs after every implementation and fix during a Run)',
		),
	};
};

const checkRuns = async (workDir: string): Promise<CheckResult> => {
	const label = t('残っている Run', 'Leftover Runs');
	const { states, invalid } = await listRunStates(workDir);
	if (invalid.length > 0) {
		return {
			label,
			status: 'fail',
			detail: t(
				`読めない状態ファイルがあります（新しい Run を始められません）: ${invalid.join(', ')}`,
				`Some state files cannot be read (a new Run cannot be started): ${invalid.join(', ')}`,
			),
			hint: t('ファイルを直すか退避する', 'Fix or move the files'),
		};
	}
	const active = findActiveRuns(states);
	if (active.length > 0) {
		return {
			label,
			status: 'warn',
			detail: t(
				`進行中の Run があります（終えるまで新しい Run を始められません）: ${active
				.map((state) => `${state.runId}（${PHASE_LABELS[state.phase]}）`)
				.join(', ')}`,
				`A Run is in progress (a new Run cannot be started until it ends): ${active.map((state) => `${state.runId} (${PHASE_LABELS[state.phase]})`).join(', ')}`,
			),
			hint: t(
				`続けるか、${scriptCommand('finish-run')} --run <run-id> --abort で中止する`,
				`Continue it, or abort it with ${scriptCommand('finish-run')} --run <run-id> --abort`,
			),
		};
	}
	return { label, status: 'ok', detail: t('なし', 'none') };
};

export const formatReport = (results: readonly CheckResult[]): string => {
	const lines = ['review-loop doctor'];
	for (const { label, status, detail, hint } of results) {
		const [first = '', ...rest] = detail.split('\n');
		lines.push(`${STATUS_MARKS[status]} ${label}: ${first}`);
		lines.push(...rest.map((line) => `        ${line}`));
		if (hint !== undefined && status !== 'ok') lines.push(`        → ${hint}`);
	}
	const count = (status: CheckStatus) =>
		results.filter((result) => result.status === status).length;
	lines.push(
		'',
		t(
			`結果: NG ${count('fail')} 件 / 注意 ${count('warn')} 件 / OK ${count('ok')} 件`,
			`Result: NG ${count('fail')} / WARN ${count('warn')} / OK ${count('ok')}`,
		),
	);
	return lines.join('\n');
};

export const main = async (args: readonly string[]): Promise<void> => {
	const { values, switches } = parseFlags(args, {
		valueFlags: ['--language'],
		switchFlags: ['--run-commands'],
		usage: `Usage: ${scriptCommand('doctor')} [--run-commands] [--language <ja|en>]`,
	});
	// The entry point (run-main.ts) has already decided the language. Only an invalid value is reported here
	parseLanguage(values.get('--language'));
	const cwd = process.cwd();
	const results: CheckResult[] = [checkBun()];
	const root = await findRepoRoot(cwd);
	const configCheck = root === null ? null : await checkConfig(root);
	// When the settings cannot be read, check the default reviewers (the NG for the settings appears on its own line)
	const reviewers = configCheck?.config?.reviewers ?? DEFAULT_CONFIG.reviewers;
	for (const id of reviewers) results.push(...(await REVIEWER_CHECKS[id](cwd)));
	if (root === null || configCheck === null) {
		results.push({
			label: 'git',
			status: 'fail',
			detail: t(
				`git リポジトリの外です（${cwd}）。設定・権限・Run は確かめていません`,
				`Not inside a git repository (${cwd}). The configuration, permissions and Runs were not checked`,
			),
			hint: t('対象のリポジトリの中で実行する', 'Run this inside the target repository'),
		});
	} else {
		results.push(await checkHead(root));
		const { result, config } = configCheck;
		results.push(result, await checkAllowRule(root));
		if (config?.reviewers.includes('agy')) {
			results.push(await checkAgyAccess(root, config));
			if (config.agy.allowRules.length > 0) {
				results.push(await checkAgyAllowRules(config));
			}
		}
		if (config !== null) {
			const run = switches.has('--run-commands');
			results.push(
				await checkCommand('lint', config.lintCommand, root, run),
				await checkCommand(t('テスト', 'tests'), config.testCommand, root, run),
			);
		}
		results.push(await checkRuns(workspaceFor(root).workDir));
	}
	console.log(formatReport(results));
	if (results.some((result) => result.status === 'fail')) process.exitCode = 1;
};
