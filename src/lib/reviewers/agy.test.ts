import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	readlink,
	realpath,
	rm,
	symlink,
	writeFile,
} from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProcess } from '../process';
import type { ProcessResult } from '../process';
import type { ReviewerOutput } from '../review-result';
import {
	buildAgyArgs,
	buildAgySettings,
	cloneCommands,
	copyInto,
	expandHome,
	judgeAgyRun,
	mcpRulesOverlap,
	parseAgyStream,
	prepareSandboxAccess,
} from './agy';

const output: ReviewerOutput = {
	verdict: 'approve',
	summary: '問題なし',
	findings: [],
	tests_run: [],
	unverified: [],
};

const event = (value: unknown) => JSON.stringify(value);
const commandStep = (command: string) =>
	event({
		event: 'step_update',
		step_update: {
			state: 'DONE',
			tool_name: 'run_command',
			tool_info: { parameters: { CommandLine: command } },
		},
	});
const resultEvent = (result: Record<string, unknown>) =>
	event({ event: 'result', result });
// Shape of the events agy 1.5.24 returned on 2026-12-05 when an MCP tool that was not allowed was called
const mcpDeniedStep = (server: string, tool: string) =>
	event({
		event: 'step_update',
		step_update: {
			step_index: 19,
			state: 'ERROR',
			step_type: 'tool',
			tool_name: 'call_mcp_tool',
			tool_info: {
				name: 'call_mcp_tool',
				parameters: { Arguments: { query: 'SELECT 1' }, ServerName: server, ToolName: tool },
				error: {
					type: 'TOOL_ERROR',
					message: `permission check failed for mcp "${server}/${tool}": user denied permission for mcp(${server}/${tool})\nDo not attempt to circumvent this denial by rephrasing the command, using alternative tools/scripts (e.g. python, sh, curl), or accessing the same target resource. Proceed without performing this action.`,
				},
			},
		},
	});
const mcpDeniedResult = resultEvent({
	status: 'SUCCESS',
	response: '',
	denied_actions: [{ action: 'mcp', display_name: 'McpTool' }],
});

const processResult = (
	stdout: string,
	overrides: Partial<ProcessResult> = {},
): ProcessResult => ({
	exitCode: 0,
	timedOut: false,
	stdout,
	stderr: '',
	...overrides,
});

describe('buildAgyArgs', () => {
	test('fixes the sandbox, stream-json, schema and time limit, adds model and effort only when given, and puts -p last', () => {
		expect(
			buildAgyArgs({
				model: null,
				effort: null,
				schemaPath: '/s.json',
				timeoutMinutes: 30,
				settingsPath: null,
			}),
		).toEqual([
			'--sandbox',
			'--disable-slash-commands',
			'--output-format',
			'stream-json',
			'--json-schema',
			'/s.json',
			'--print-timeout',
			'30m',
			'-p',
		]);
		expect(
			buildAgyArgs({
				model: 'gemini-4-neon-high',
				effort: 'max',
				schemaPath: '/s.json',
				timeoutMinutes: 5,
				settingsPath: '/run/1.agy.agy-settings.json',
			}).slice(-7),
		).toEqual([
			'--model',
			'gemini-4-neon-high',
			'--effort',
			'max',
			'--settings',
			'/run/1.agy.agy-settings.json',
			'-p',
		]);
	});
});

describe('expandHome', () => {
	test('replaces only ~ and ~/ with the home directory', () => {
		expect(expandHome('~', '/h')).toBe('/h');
		expect(expandHome('~/.local/bin', '/h')).toBe('/h/.local/bin');
		expect(expandHome('/opt/x', '/h')).toBe('/opt/x');
		expect(expandHome('~other/x', '/h')).toBe('~other/x');
	});
});

describe('prepareSandboxAccess', () => {
	let base: string;
	beforeEach(async () => {
		base = await realpath(await mkdtemp(join(tmpdir(), 'agy-access-')));
	});
	afterEach(async () => {
		await rm(base, { recursive: true, force: true });
	});

	test('allows readPaths both as written and as real paths, replicates linkPaths into the copy and allows the real paths, and skips locations that are missing or already in the snapshot', async () => {
		const home = join(base, 'home');
		const repo = join(base, 'repo');
		const copy = join(base, 'copy');
		await mkdir(join(home, 'tools'), { recursive: true });
		await symlink(join(home, 'tools'), join(home, 'tools-link'));
		await mkdir(join(repo, 'node_modules', 'pkg'), { recursive: true });
		await writeFile(join(repo, 'node_modules', 'pkg', 'index.js'), 'pkg\n');
		await mkdir(join(repo, 'node_modules', '.bin'), { recursive: true });
		await symlink('../pkg/index.js', join(repo, 'node_modules', '.bin', 'pkg'));
		await mkdir(join(repo, 'node_modules', '.cache', 'tsc'), { recursive: true });
		await mkdir(join(repo, 'packages', 'a', 'node_modules'), { recursive: true });
		await mkdir(join(repo, 'vendor'), { recursive: true });
		await writeFile(join(repo, '.env.test'), 'X=1\n');
		await mkdir(join(copy, 'vendor'), { recursive: true });

		const access = await prepareSandboxAccess({
			copyDir: copy,
			repoRoot: repo,
			readPaths: ['~/tools-link', '~/missing'],
			linkPaths: [
				'node_modules',
				'packages/a/node_modules',
				'.env.test',
				'vendor',
				'nothing',
			],
			home,
		});

		expect(access.rules).toEqual([
			`read_file(${home}/tools-link)`,
			`read_file(${home}/tools)`,
			`read_file(${repo}/node_modules)`,
			`read_file(${repo}/packages/a/node_modules)`,
			`read_file(${repo}/.env.test)`,
		]);
		expect(access.notes).toEqual([
			'agy.readPaths の ~/missing が無いので、許可していません',
			'agy.linkPaths の vendor はレビュー対象のスナップショットにあるので、複製していません',
			'agy.linkPaths の nothing がリポジトリに無いので、複製していません',
		]);
		// Places a replica, not a link (links inside are copied). Writes to the copy do not reach the original
		expect((await lstat(join(copy, 'node_modules'))).isDirectory()).toBe(true);
		expect((await lstat(join(copy, 'node_modules', 'pkg'))).isDirectory()).toBe(true);
		expect(await readdir(join(copy, 'node_modules')).then((names) => names.sort())).toEqual([
			'.bin',
			'.cache',
			'pkg',
		]);
		expect(await readlink(join(copy, 'node_modules', '.bin', 'pkg'))).toBe('../pkg/index.js');
		await writeFile(join(copy, 'node_modules', 'pkg', 'index.js'), 'changed\n');
		await mkdir(join(copy, 'node_modules', '.cache', 'tsc', 'new'), { recursive: true });
		expect(await readFile(join(repo, 'node_modules', 'pkg', 'index.js'), 'utf8')).toBe('pkg\n');
		await expect(readdir(join(repo, 'node_modules', '.cache', 'tsc'))).resolves.toEqual([]);
		expect(await readdir(join(copy, 'packages', 'a', 'node_modules'))).toEqual([]);
		expect((await lstat(join(copy, '.env.test'))).isFile()).toBe(true);
		expect(await readFile(join(copy, '.env.test'), 'utf8')).toBe('X=1\n');
	});

	test('allows the object stores the copy reads through alternates (nested ones too) whatever the settings say', async () => {
		const copy = join(base, 'copy');
		const upstream = join(base, 'upstream', 'objects');
		const origin = join(base, 'origin', '.git', 'objects');
		await mkdir(join(upstream, 'info'), { recursive: true });
		await mkdir(join(origin, 'info'), { recursive: true });
		await mkdir(join(copy, '.git', 'objects', 'info'), { recursive: true });
		await writeFile(join(copy, '.git', 'objects', 'info', 'alternates'), `${origin}\n`);
		// Relative paths are relative to the objects directory
		await writeFile(join(origin, 'info', 'alternates'), '# comment\n../../../upstream/objects\n');

		const access = await prepareSandboxAccess({
			copyDir: copy,
			repoRoot: join(base, 'origin'),
			readPaths: [],
			linkPaths: [],
			home: base,
		});
		expect(access.rules).toEqual([`read_file(${origin})`, `read_file(${upstream})`]);
		expect(access.notes).toEqual([]);
	});
});

describe('copyInto', () => {
	let base: string;
	beforeEach(async () => {
		base = await realpath(await mkdtemp(join(tmpdir(), 'agy-copy-')));
	});
	afterEach(async () => {
		await rm(base, { recursive: true, force: true });
	});

	test('the replication command is clonefile on macOS, reflink on Linux (an ordinary copy if not possible), and none elsewhere (left to fs.cp)', () => {
		expect(cloneCommands('darwin', '/s', '/t')).toEqual([['cp', ['-c', '-R', '/s', '/t']]]);
		expect(cloneCommands('linux', '/s', '/t')).toEqual([
			['cp', ['-R', '--reflink=auto', '/s', '/t']],
		]);
		expect(cloneCommands('win32', '/s', '/t')).toEqual([]);
	});

	test('copies with fs.cp, including links inside, where there is no replication command', async () => {
		const source = join(base, 'src');
		await mkdir(join(source, 'pkg'), { recursive: true });
		await writeFile(join(source, 'pkg', 'a.txt'), 'a\n');
		await symlink('pkg/a.txt', join(source, 'rel'));
		const target = join(base, 'copy', 'deep', 'dst');
		expect(await copyInto(source, target, 'win32')).toEqual([]);
		expect(await readFile(join(target, 'pkg', 'a.txt'), 'utf8')).toBe('a\n');
		expect(await readlink(join(target, 'rel'))).toBe('pkg/a.txt');
	});

	// A package with dependencies must load even when the sandbox hides the original repository (the parent of where
	// the dependencies live).
	// When links were used, Bun looked for dependencies by walking up from the real location of the link and failed
	// with `Cannot find package`.
	// sandbox-exec cannot be nested inside a sandbox (when agy or Codex runs this test), so try it before running
	const sandboxExec = '/usr/bin/sandbox-exec';
	const canSandbox =
		process.platform === 'darwin' &&
		existsSync(sandboxExec) &&
		spawnSync(sandboxExec, [
			'-p',
			// A profile without restrictions passes even when nested, so try with one restriction
			'(version 1)(allow default)(deny file-read* (subpath "/review-loop-sandbox-probe"))',
			'/usr/bin/true',
		]).status === 0;
	test.skipIf(!canSandbox)(
		'元のリポジトリを隠したサンドボックスでも、依存先を持つパッケージを読み込める（macOS）',
		async () => {
			const repo = join(base, 'repo');
			const copy = join(base, 'copy');
			const nodeModules = join(repo, 'node_modules');
			await mkdir(join(nodeModules, 'outer'), { recursive: true });
			await mkdir(join(nodeModules, 'review-loop-inner-dep'), { recursive: true });
			await writeFile(
				join(nodeModules, 'outer', 'package.json'),
				JSON.stringify({ name: 'outer', main: 'index.js' }),
			);
			await writeFile(
				join(nodeModules, 'outer', 'index.js'),
				'module.exports = "outer+" + require("review-loop-inner-dep");\n',
			);
			await writeFile(
				join(nodeModules, 'review-loop-inner-dep', 'package.json'),
				JSON.stringify({ name: 'review-loop-inner-dep', main: 'index.js' }),
			);
			await writeFile(
				join(nodeModules, 'review-loop-inner-dep', 'index.js'),
				'module.exports = "inner";\n',
			);
			await mkdir(copy, { recursive: true });
			await writeFile(join(copy, 'main.mjs'), 'import outer from "outer";\nconsole.log(outer);\n');

			const access = await prepareSandboxAccess({
				copyDir: copy,
				repoRoot: repo,
				readPaths: [],
				linkPaths: ['node_modules'],
				home: base,
			});
			expect(access.rules).toEqual([`read_file(${nodeModules})`]);
			// As with the agy permissions, hide the original repository and make only the allowed real location (node_modules)
			// readable
			const profile = `(version 1)(allow default)(deny file-read* (subpath "${repo}"))(allow file-read* (subpath "${nodeModules}"))`;
			const result = await runProcess(
				sandboxExec,
				['-p', profile, process.execPath, 'main.mjs'],
				{ cwd: copy, timeoutMs: 30_000 },
			);
			expect(result.stderr).toBe('');
			expect(result.stdout.trim()).toBe('outer+inner');
		},
	);
});

describe('buildAgySettings', () => {
	test('carries over the permissions of the user (including deny and ask) and adds rules to allow', () => {
		expect(
			buildAgySettings(
				{
					model: 'x',
					permissions: {
						allow: ['command(bun lint)'],
						deny: ['read_file(/secret)'],
					},
				},
				['read_file(/tools)'],
			),
		).toEqual({
			permissions: {
				allow: ['command(bun lint)', 'read_file(/tools)'],
				deny: ['read_file(/secret)'],
			},
		});
		expect(buildAgySettings(null, ['read_file(/tools)'])).toEqual({
			permissions: { allow: ['read_file(/tools)'] },
		});
	});

	test('builds settings from MCP allow rules alone, and is null when there are no rules to add (--settings is not passed)', () => {
		expect(
			buildAgySettings(
				{ permissions: { ask: ['mcp(supabase/apply_migration)'], deny: ['mcp(fmp/*)'] } },
				['mcp(supabase/*)'],
			),
		).toEqual({
			permissions: {
				allow: ['mcp(supabase/*)'],
				ask: ['mcp(supabase/apply_migration)'],
				deny: ['mcp(fmp/*)'],
			},
		});
		expect(
			buildAgySettings({ permissions: { allow: ['command(bun lint)'] } }, []),
		).toBeNull();
	});
});

describe('mcpRulesOverlap', () => {
	test('overlap when they are the same tool on the same server, or when either is *', () => {
		expect(mcpRulesOverlap('mcp(supabase/*)', 'mcp(supabase/execute_sql)')).toBe(true);
		expect(mcpRulesOverlap('mcp(supabase/execute_sql)', 'mcp(supabase/*)')).toBe(true);
		expect(mcpRulesOverlap('mcp(supabase/execute_sql)', 'mcp(supabase/execute_sql)')).toBe(true);
		expect(mcpRulesOverlap('mcp(*)', 'mcp(supabase/execute_sql)')).toBe(true);
		expect(mcpRulesOverlap('mcp(supabase/list_tables)', 'mcp(supabase/execute_sql)')).toBe(false);
		expect(mcpRulesOverlap('mcp(fmp/*)', 'mcp(supabase/execute_sql)')).toBe(false);
		expect(mcpRulesOverlap('command(*)', 'mcp(supabase/execute_sql)')).toBe(false);
		expect(mcpRulesOverlap('mcp(supabase)', 'mcp(supabase/execute_sql)')).toBe(false);
	});
});

describe('parseAgyStream', () => {
	test('extracts the last result and the commands run, skipping lines that are not JSON', () => {
		const stream = [
			event({ event: 'init' }),
			'not json',
			commandStep('git diff HEAD abc'),
			resultEvent({ status: 'SUCCESS', structured_output: output }),
			'',
		].join('\n');
		expect(parseAgyStream(stream)).toEqual({
			result: { status: 'SUCCESS', structured_output: output },
			commands: ['git diff HEAD abc'],
			deniedRules: [],
		});
		expect(parseAgyStream('').result).toBeNull();
	});

	test('extracts the denied targets in rule form from the error messages of tools denied by permissions (duplicates count once)', () => {
		const stream = [
			// Tool errors unrelated to permissions are not picked up
			event({
				event: 'step_update',
				step_update: {
					state: 'ERROR',
					tool_info: { error: { type: 'TOOL_ERROR', message: 'file does not exist' } },
				},
			}),
			mcpDeniedStep('supabase', 'execute_sql'),
			mcpDeniedStep('supabase', 'execute_sql'),
			mcpDeniedStep('j-quants-doc-mcp', 'search'),
			mcpDeniedResult,
		].join('\n');
		expect(parseAgyStream(stream).deniedRules).toEqual([
			'mcp(supabase/execute_sql)',
			'mcp(j-quants-doc-mcp/search)',
		]);
	});
});

describe('judgeAgyRun', () => {
	test('a tool matching a deny rule of the user only returns an error without cutting the run off, so it stays a success and the target is logged', () => {
		// Shape measured on 2026-12-05 with agy 1.5.24 (no denied_actions, and it goes on to the final response)
		const denyStep = event({
			event: 'step_update',
			step_update: {
				state: 'ERROR',
				tool_name: 'call_mcp_tool',
				tool_info: {
					parameters: { ServerName: 'supabase', ToolName: 'list_migrations' },
					error: {
						type: 'TOOL_ERROR',
						message:
							'permission check failed for mcp "supabase/list_migrations": Permission denied for mcp(supabase/list_migrations). Matches user-configured deny rule.',
					},
				},
			},
		});
		const judged = judgeAgyRun(
			processResult(
				[denyStep, resultEvent({ status: 'SUCCESS', structured_output: output })].join('\n'),
			),
			30,
			['mcp(supabase/*)'],
		);
		expect(judged.outcome).toEqual({ ok: true, output });
		expect(judged.notes).toContain('拒否された対象: mcp(supabase/list_migrations)');
	});

	test('succeeds when there is a structured final response and logs the commands run', () => {
		const judged = judgeAgyRun(
			processResult(
				[
					commandStep('git diff --stat HEAD abc'),
					resultEvent({ status: 'SUCCESS', structured_output: output }),
				].join('\n'),
			),
			30,
		);
		expect(judged.outcome).toEqual({ ok: true, output });
		expect(judged.notes).toEqual([
			'実行したコマンド: git diff --stat HEAD abc',
		]);
	});

	test('fails even with exit 0 and SUCCESS when an operation was denied and the run ended midway', () => {
		const judged = judgeAgyRun(
			processResult(
				resultEvent({
					status: 'SUCCESS',
					response: '',
					denied_actions: [{ action: 'command', display_name: 'Bash' }],
				}),
			),
			30,
		);
		expect(judged.outcome).toEqual({
			ok: false,
			message: expect.stringContaining('許可されていない操作（Bash）'),
		});
		expect(judged.notes).toContain('拒否された操作: Bash');
		// Fails even with a final response, because it may be an incomplete review that was cut off
		expect(
			judgeAgyRun(
				processResult(
					resultEvent({
						status: 'SUCCESS',
						structured_output: output,
						denied_actions: [{ action: 'write_file', display_name: 'Edit' }],
					}),
				),
				30,
			).outcome,
		).toEqual({ ok: false, message: expect.stringContaining('（Edit）') });
	});

	test('for an MCP denial, shows the denied target and how to add it to this Run and the next (does not suggest a rerun)', () => {
		const judged = judgeAgyRun(
			processResult(
				[
					mcpDeniedStep('supabase', 'execute_sql'),
					mcpDeniedStep('fmp', 'quote'),
					mcpDeniedResult,
				].join('\n'),
			),
			30,
			// Even when unrelated rules were passed, it is reported as a missing target
			['mcp(j-quants-doc-mcp/*)'],
		);
		if (judged.outcome.ok) throw new Error('失敗のはず');
		const { message } = judged.outcome;
		expect(message).toContain('許可していない MCP のツール（mcp(supabase/execute_sql)、mcp(fmp/quote)）');
		expect(message).toContain('再実行しても同じ所で止まります');
		expect(message).toContain("--agy-allow-rule 'mcp(supabase/execute_sql),mcp(fmp/quote)'");
		expect(message).toContain('.claude/review-loop.json の agy.allowRules');
		expect(message).toContain('--skip-reviewer agy');
		expect(message).not.toContain('同じコマンドで再実行するか');
		expect(judged.notes).toContain('拒否された操作: McpTool');
		expect(judged.notes).toContain('拒否された対象: mcp(supabase/execute_sql)、mcp(fmp/quote)');
	});

	test('when a target covered by the allow rules passed is denied, suggests checking the agy settings of the user', () => {
		const judged = judgeAgyRun(
			processResult([mcpDeniedStep('supabase', 'apply_migration'), mcpDeniedResult].join('\n')),
			30,
			['mcp(supabase/*)'],
		);
		if (judged.outcome.ok) throw new Error('失敗のはず');
		expect(judged.outcome.message).toContain('許可ルール（mcp(supabase/*)）は渡しています');
		expect(judged.outcome.message).toContain('permissions の ask');
		expect(judged.outcome.message).not.toContain('--agy-allow-rule');
	});

	test('when the target of an MCP denial cannot be read or its name has characters with meaning in a shell, shows how to read the log without the target', () => {
		for (const stream of [
			mcpDeniedResult,
			// Strings from agy's output never go straight into an example command (with and without spaces)
			[mcpDeniedStep("x'; rm -rf ~; '", 'tool name'), mcpDeniedResult].join('\n'),
			[mcpDeniedStep('srv', "q';id;'"), mcpDeniedResult].join('\n'),
			[mcpDeniedStep('srv$(id)', 'q'), mcpDeniedResult].join('\n'),
			[mcpDeniedStep('srv', 'q`id`'), mcpDeniedResult].join('\n'),
		]) {
			const judged = judgeAgyRun(processResult(stream), 30);
			if (judged.outcome.ok) throw new Error('失敗のはず');
			expect(judged.outcome.message).toContain('許可していない MCP のツールを呼ぼうとして');
			expect(judged.outcome.message).toContain("--agy-allow-rule 'mcp(<サーバー>/<ツール>)'");
			expect(judged.outcome.message).toContain('permission check failed for mcp');
			expect(judged.outcome.message).not.toMatch(/rm -rf|id;|\$\(id\)|`id`/);
		}
		// When mixed with targets that may be shown, only those are shown
		const mixed = judgeAgyRun(
			processResult(
				[
					mcpDeniedStep('srv', "q';id;'"),
					mcpDeniedStep('j-quants-doc-mcp', 'docs/search.v2'),
					mcpDeniedResult,
				].join('\n'),
			),
			30,
		);
		if (mixed.outcome.ok) throw new Error('失敗のはず');
		expect(mixed.outcome.message).toContain(
			"--agy-allow-rule 'mcp(j-quants-doc-mcp/docs/search.v2)' を付けて",
		);
		expect(mixed.outcome.message).not.toContain('id;');
	});

	test.each([
		['打ち切り（agy の print-timeout）', processResult('', { exitCode: 3 }), '30 分で打ち切りました'],
		['打ち切り（script の猶予切れ）', processResult('', { exitCode: null, timedOut: true }), '30 分で打ち切りました'],
		['終了コード', processResult('', { exitCode: 1 }), 'agy が失敗しました（exit 1）'],
		['結果なし', processResult(event({ event: 'init' })), 'result イベント'],
		[
			'status が SUCCESS 以外',
			processResult(resultEvent({ status: 'ERROR', error: 'authentication required' })),
			'status ERROR: authentication required',
		],
		[
			'途中で終わった',
			processResult(
				resultEvent({ status: 'SUCCESS', finished_reason: 'interrupted', structured_output: output }),
			),
			'interrupted',
		],
		['構造化された応答なし', processResult(resultEvent({ status: 'SUCCESS', response: 'x' })), 'structured_output'],
		[
			'形式の不正',
			processResult(resultEvent({ status: 'SUCCESS', structured_output: { verdict: 'ok' } })),
			'最終応答の形式が不正です',
		],
	] as const)('%s は失敗にする', (_, run, message) => {
		expect(judgeAgyRun(run, 30).outcome).toEqual({
			ok: false,
			message: expect.stringContaining(message),
		});
	});
});
