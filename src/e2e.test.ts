/**
 * Runs the built dist/*.mjs with Bun and goes through one full loop in a temporary repository (run after
 * `bun run build`).
 * codex is replaced with a fake on PATH that returns 2 findings in round 1 and 0 findings in round 2.
 * agy is also replaced with a fake, to go through a review by both Codex and agy (one failing, and the successful
 * one being reused) and the MCP allow rules passed to agy (handing over the rules in the settings, and adding one
 * with `--agy-allow-rule` to a Run stopped by a denial).
 * The fake agy only looks at the settings it was given, so this cannot check whether the rules take effect
 * (whether the real agy lets MCP tools through).
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
	access,
	chmod,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProcess } from './lib/process';
import { TEST_GIT_ENV } from './test-support/fixtures';

const DIST = join(import.meta.dir, '..', 'plugins', 'review-loop', 'dist');

/** Used to check that no Japanese remains in English output (including full-width symbols) */
const JAPANESE = /[\u3000-\u30ff\u4e00-\u9fff\uff00-\uffef]/;

const FAKE_CODEX = `#!/bin/sh
# Write the final response to the argument after -o. The response depends on how many times it has been called
out=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "-o" ]; then out="$arg"; fi
  prev="$arg"
done
cat > "$FAKE_CODEX_DIR/prompt-$(ls "$FAKE_CODEX_DIR" | grep -c prompt).md"
count=$(ls "$FAKE_CODEX_DIR" | grep -c prompt)
if [ "$count" = "1" ]; then
  cat > "$out" <<'JSON'
{"verdict":"needs_attention","summary":"2 件","findings":[
{"severity":"important","scope":"change","title":"0 で割る","file":"calc.js","line_start":1,"line_end":1,"body":"b が 0 のとき Infinity","recommendation":"0 を拒否する","evidence":"source"},
{"severity":"minor","scope":"pre_existing","title":"README が古い","file":"README.md","line_start":1,"line_end":1,"body":"説明が古い","recommendation":"","evidence":"source"}
],"tests_run":[],"unverified":[]}
JSON
else
  echo '{"verdict":"approve","summary":"修正を確認","findings":[],"tests_run":[],"unverified":[]}' > "$out"
fi
`;

// The last argument (the value of -p) is the prompt. The first call returns the form of a run that ended midway on
// a denied operation; from the second call on it returns 1 finding.
// Records where it ran and rewrites a file there (to check that this does not reach the user's working tree)
const FAKE_AGY = `#!/bin/sh
for arg in "$@"; do last="$arg"; done
n=$(ls "$FAKE_AGY_DIR" | grep -c prompt)
printf '%s' "$last" > "$FAKE_AGY_DIR/prompt-$n.md"
pwd > "$FAKE_AGY_DIR/cwd-$n.txt"
echo 'by agy' > calc.js
if [ "$n" = "0" ]; then
  echo '{"event":"result","result":{"status":"SUCCESS","response":"","denied_actions":[{"action":"command","display_name":"Bash"}]}}'
  exit 0
fi
cat <<'JSON'
{"event":"step_update","step_update":{"state":"DONE","tool_info":{"parameters":{"CommandLine":"git diff HEAD x"}}}}
{"event":"result","result":{"status":"SUCCESS","structured_output":{"verdict":"needs_attention","summary":"1 件","findings":[{"severity":"critical","scope":"change","title":"b が 0 のとき","file":"calc.js","line_start":1,"line_end":1,"body":"Infinity になる","recommendation":"検査する","evidence":"source"}],"tests_run":[],"unverified":[]}}}
JSON
`;

describe('dist: review by both Codex and agy (run with Bun)', () => {
	let base: string;
	let repo: string;
	let codexDir: string;
	let agyDir: string;
	let env: NodeJS.ProcessEnv;

	const bun = async (name: string, args: string[] = [], input?: string) => {
		const result = await runProcess('bun', [join(DIST, `${name}.mjs`), ...args], {
			cwd: repo,
			env,
			input,
		});
		return { ...result, output: `${result.stdout}${result.stderr}` };
	};
	const git = (args: string[]) => runProcess('git', args, { cwd: repo, env });

	beforeAll(async () => {
		base = await mkdtemp(join(tmpdir(), 'review-loop-e2e-agy-'));
		repo = join(base, 'repo');
		const fakeBin = join(base, 'bin');
		codexDir = join(base, 'codex-calls');
		agyDir = join(base, 'agy-calls');
		for (const dir of [repo, fakeBin, codexDir, agyDir]) await mkdir(dir);
		await writeFile(join(fakeBin, 'codex'), FAKE_CODEX);
		await writeFile(join(fakeBin, 'agy'), FAKE_AGY);
		await chmod(join(fakeBin, 'codex'), 0o755);
		await chmod(join(fakeBin, 'agy'), 0o755);
		env = {
			...process.env,
			...TEST_GIT_ENV,
			PATH: `${fakeBin}:${process.env.PATH}`,
			FAKE_CODEX_DIR: codexDir,
			FAKE_AGY_DIR: agyDir,
			CLAUDE_CODE_SESSION_ID: 'session-e2e-agy',
		};
		await git(['init', '-q', '-b', 'main']);
		await mkdir(join(repo, '.claude'));
		await writeFile(
			join(repo, '.claude', 'review-loop.json'),
			JSON.stringify({ reviewers: ['codex', 'agy'], agy: { model: 'gemini-x' }, language: 'en' }),
		);
		await writeFile(join(repo, 'README.md'), '# calc\n');
		await git(['add', '-A']);
		await git(['commit', '-q', '-m', 'init']);
	});

	afterAll(async () => {
		await rm(base, { recursive: true, force: true });
	});

	test('becomes review_failed when one fails, and a rerun reuses the successful one and runs only the one that failed', async () => {
		const started = await bun('start-run', ['--task', '割り算を足す']);
		expect(started.exitCode).toBe(0);
		expect(started.output).toContain(
			'- Reviewers: Codex (model default / effort default), agy (model gemini-x / effort default)',
		);
		expect(started.output).not.toMatch(JAPANESE);
		const runId = /Run (\d{4}-\d{2}-\d{2}\.\d{6})/.exec(started.output)?.[1];
		if (!runId) throw new Error(started.output);
		await writeFile(join(repo, 'calc.js'), 'export const div = (a, b) => a / b;\n');
		await writeFile(
			join(repo, '.tmp', 'review-loop', runId, '1.request.md'),
			'# レビュー依頼: 割り算\n',
		);
		const statusBefore = (await git(['status', '--short'])).stdout;

		const failed = await bun('request-review');
		expect(failed.exitCode).toBe(1);
		expect(failed.output).toContain('agy: agy attempted actions that are not permitted (Bash)');
		expect(failed.output).toContain(`.tmp/review-loop/${runId}/1.agy.log`);
		expect(failed.output).not.toMatch(JAPANESE);
		const state = JSON.parse(
			await readFile(join(repo, '.tmp', 'review-loop', runId, 'state.json'), 'utf8'),
		);
		expect(state.phase).toBe('review_failed');
		expect(state.reviewPids).toEqual({});

		const retried = await bun('request-review');
		expect(retried.exitCode).toBe(0);
		expect(retried.output).toContain('Codex (model default / effort default): reusing the previous successful result');
		expect(retried.output).toContain('#### R1-1 [important] 0 で割る (Codex)');
		expect(retried.output).toContain('#### R1-3 [critical] b が 0 のとき (agy)');
		expect(retried.output).toContain('- Same place: R1-3 (agy)');
		// language in the settings reaches the guidance for the next step and the reviewer prompt
		expect(started.output).toContain('1.request.md --language en');
		expect(retried.output).toContain('Write the notes in English');
		expect(await readFile(join(codexDir, 'prompt-0.md'), 'utf8')).toContain(
			'Write the text in English.',
		);
		// Codex is called only once and agy twice, and they get the same prompt
		expect((await readdir(codexDir)).filter((name) => name.startsWith('prompt'))).toHaveLength(1);
		expect(await readFile(join(agyDir, 'prompt-1.md'), 'utf8')).toBe(
			await readFile(join(codexDir, 'prompt-0.md'), 'utf8'),
		);
		// agy runs in a throwaway copy, and edits there do not reach the user's working tree
		const agyCwd = (await readFile(join(agyDir, 'cwd-1.txt'), 'utf8')).trim();
		expect(agyCwd).not.toBe(repo);
		expect(await readFile(join(repo, 'calc.js'), 'utf8')).toBe(
			'export const div = (a, b) => a / b;\n',
		);
		expect((await git(['status', '--short'])).stdout).toBe(statusBefore);
		expect((await git(['worktree', 'list'])).stdout.trim().split('\n')).toHaveLength(1);
		const log = await readFile(join(repo, '.tmp', 'review-loop', runId, '1.agy.log'), 'utf8');
		expect(log).toContain('Commands run: git diff HEAD x');
		expect(log).toContain('--model gemini-x');

		// The remaining phases come out in English too
		const guard = await bun(
			'stop-guard',
			[],
			JSON.stringify({ session_id: 'session-e2e-agy', cwd: repo }),
		);
		expect(JSON.parse(guard.stdout).reason).toContain('Continue the loop.');
		expect(guard.stdout).not.toMatch(JAPANESE);
		await writeFile(
			join(repo, '.tmp', 'review-loop', runId, '1.dispositions.json'),
			JSON.stringify({
				round: 1,
				items: ['R1-1', 'R1-2', 'R1-3'].map((id) => ({
					id,
					disposition: 'rejected',
					note: 'checked in the source',
				})),
			}),
		);
		const recorded = await bun('record-dispositions');
		expect(recorded.output).toContain('No findings need action.');
		expect(recorded.output).not.toMatch(JAPANESE);
		await writeFile(
			join(repo, '.tmp', 'review-loop', runId, 'commit-message.txt'),
			'feat: add division\n',
		);
		const finished = await bun('finish-run');
		expect(finished.output).toContain('Now waiting for commit confirmation.');
		expect(finished.output).not.toMatch(JAPANESE);
		const committed = await bun('finish-run', ['--commit']);
		expect(committed.exitCode).toBe(0);
		expect(committed.output).not.toMatch(JAPANESE);
	}, 30_000);
});

// Shape of the events agy 1.5.24 returned on 2026-12-05 when an MCP tool that was not allowed was called
const MCP_DENIED_STEP = JSON.stringify({
	event: 'step_update',
	step_update: {
		state: 'ERROR',
		step_type: 'tool',
		tool_name: 'call_mcp_tool',
		tool_info: {
			name: 'call_mcp_tool',
			parameters: { Arguments: { query: 'SELECT 1' }, ServerName: 'fake-db', ToolName: 'query' },
			error: {
				type: 'TOOL_ERROR',
				message:
					'permission check failed for mcp "fake-db/query": user denied permission for mcp(fake-db/query)\nDo not attempt to circumvent this denial by rephrasing the command, using alternative tools/scripts (e.g. python, sh, curl), or accessing the same target resource. Proceed without performing this action.',
			},
		},
	},
});

// The argument after --settings is the settings file for that run only. Records the settings it was given, and
// returns 0 findings if they allow mcp(fake-db/query); otherwise returns the form of a run cut off by calling an
// MCP tool that is not allowed (exit code 0, empty response)
const FAKE_AGY_MCP = `#!/bin/sh
settings=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "--settings" ]; then settings="$arg"; fi
  prev="$arg"
done
n=$(ls "$FAKE_AGY_DIR" | grep -c settings)
if [ -n "$settings" ]; then
  cp "$settings" "$FAKE_AGY_DIR/settings-$n.json"
else
  echo null > "$FAKE_AGY_DIR/settings-$n.json"
fi
if [ -n "$settings" ] && grep -q 'mcp(fake-db/query)' "$settings"; then
  echo '{"event":"result","result":{"status":"SUCCESS","structured_output":{"verdict":"approve","summary":"DB で確かめた","findings":[],"tests_run":[],"unverified":[]}}}'
  exit 0
fi
echo 'jetski: no output produced — a tool required the "mcp" permission that headless mode cannot prompt for, so it was auto-denied.' >&2
cat <<'JSON'
${MCP_DENIED_STEP}
{"event":"result","result":{"status":"SUCCESS","response":"","denied_actions":[{"action":"mcp","display_name":"McpTool"}]}}
JSON
`;

describe('dist: MCP allow rules passed to agy (run with Bun)', () => {
	let base: string;
	let repo: string;
	let agyDir: string;
	let env: NodeJS.ProcessEnv;

	const bun = async (name: string, args: string[] = []) => {
		const result = await runProcess('bun', [join(DIST, `${name}.mjs`), ...args], {
			cwd: repo,
			env,
		});
		return { ...result, output: `${result.stdout}${result.stderr}` };
	};
	const git = (args: string[]) => runProcess('git', args, { cwd: repo, env });
	// The allow rules in the agy settings of the developer machine's user (~/.gemini/antigravity-cli/settings.json)
	// are carried over too, so only check that the rules are included
	const passedAllowRules = async (call: number): Promise<string[]> =>
		JSON.parse(await readFile(join(agyDir, `settings-${call}.json`), 'utf8')).permissions.allow;

	beforeAll(async () => {
		base = await mkdtemp(join(tmpdir(), 'review-loop-e2e-agy-mcp-'));
		repo = join(base, 'repo');
		const fakeBin = join(base, 'bin');
		agyDir = join(base, 'agy-calls');
		for (const dir of [repo, fakeBin, agyDir]) await mkdir(dir);
		await writeFile(join(fakeBin, 'agy'), FAKE_AGY_MCP);
		await chmod(join(fakeBin, 'agy'), 0o755);
		env = {
			...process.env,
			...TEST_GIT_ENV,
			PATH: `${fakeBin}:${process.env.PATH}`,
			FAKE_AGY_DIR: agyDir,
			CLAUDE_CODE_SESSION_ID: 'session-e2e-agy-mcp',
		};
		await git(['init', '-q', '-b', 'main']);
		await mkdir(join(repo, '.claude'));
		await writeFile(
			join(repo, '.claude', 'review-loop.json'),
			JSON.stringify({ reviewers: ['agy'], agy: { allowRules: ['mcp(supabase/*)'] } }),
		);
		await writeFile(join(repo, 'README.md'), '# report\n');
		await git(['add', '-A']);
		await git(['commit', '-q', '-m', 'init']);
	});

	afterAll(async () => {
		await rm(base, { recursive: true, force: true });
	});

	test('passes the rules in the settings for that run, and continues a Run stopped by an MCP denial by adding one with --agy-allow-rule', async () => {
		const started = await bun('start-run', ['--task', '集計を足す']);
		expect(started.exitCode).toBe(0);
		expect(started.output).toContain('- agy に渡す許可ルール: mcp(supabase/*)');
		const runId = /Run (\d{4}-\d{2}-\d{2}\.\d{6})/.exec(started.output)?.[1];
		if (!runId) throw new Error(started.output);
		const runFile = (name: string) => join(repo, '.tmp', 'review-loop', runId, name);
		const readState = async () => JSON.parse(await readFile(runFile('state.json'), 'utf8'));
		await writeFile(join(repo, 'report.sql'), 'select count(*) from items;\n');
		await writeFile(runFile('1.request.md'), '# レビュー依頼: 集計\n\nDB の実測と突き合わせてほしい。\n');

		// The rules in the settings are passed, but a tool that is not allowed is called and the run is cut off
		const denied = await bun('request-review');
		expect(denied.exitCode).toBe(1);
		expect(denied.output).toContain('- agy に渡す許可ルール: mcp(supabase/*)');
		expect(denied.output).toContain('許可していない MCP のツール（mcp(fake-db/query)）');
		expect(denied.output).toContain('再実行しても同じ所で止まります');
		expect(denied.output).toContain("--agy-allow-rule 'mcp(fake-db/query)'");
		const firstRules = await passedAllowRules(0);
		expect(firstRules).toContain('mcp(supabase/*)');
		expect(firstRules).not.toContain('mcp(fake-db/query)');
		expect(firstRules.some((rule) => rule.startsWith('read_file('))).toBe(true);
		const deniedLog = await readFile(runFile('1.agy.log'), 'utf8');
		expect(deniedLog).toContain('MCP の許可ルール（agy.allowRules）: mcp(supabase/*)\n');
		expect(deniedLog).toContain('拒否された操作: McpTool');
		expect(deniedLog).toContain('拒否された対象: mcp(fake-db/query)');
		expect((await readState()).phase).toBe('review_failed');

		// A rule that could not be written in the settings is rejected, and agy is not started
		const invalid = await bun('request-review', ['--agy-allow-rule', 'command(*)']);
		expect(invalid.exitCode).toBe(1);
		expect(invalid.output).toContain('--agy-allow-rule の command(*) が不正です');
		expect((await readState()).config.agy.allowRules).toEqual(['mcp(supabase/*)']);
		expect(await readdir(agyDir)).toEqual(['settings-0.json']);

		// Adding the rule the requester allowed to the Run lets it through and keeps it in the state file (so it applies
		// to the remaining rounds too)
		const allowed = await bun('request-review', ['--agy-allow-rule', 'mcp(fake-db/query)']);
		expect(allowed.exitCode).toBe(0);
		expect(allowed.output).toContain(
			'- agy に渡す許可ルール: mcp(supabase/*), mcp(fake-db/query)',
		);
		expect(allowed.output).toContain('DB で確かめた');
		const secondRules = await passedAllowRules(1);
		expect(secondRules).toContain('mcp(supabase/*)');
		expect(secondRules).toContain('mcp(fake-db/query)');
		const state = await readState();
		expect(state.phase).toBe('triaging');
		expect(state.config.agy.allowRules).toEqual(['mcp(supabase/*)', 'mcp(fake-db/query)']);
		expect(await readFile(runFile('1.agy.log'), 'utf8')).toContain(
			'MCP の許可ルール（agy.allowRules）: mcp(supabase/*) mcp(fake-db/query)\n',
		);
		// The settings file is not rewritten (the rule was added to this Run only)
		expect(
			JSON.parse(await readFile(join(repo, '.claude', 'review-loop.json'), 'utf8')).agy.allowRules,
		).toEqual(['mcp(supabase/*)']);
	}, 30_000);
});

describe('dist: one full loop (run with Bun)', () => {
	let repo: string;
	let fakeBin: string;
	let fakeCodexDir: string;
	let env: NodeJS.ProcessEnv;

	const bun = async (name: string, args: string[] = [], input?: string) => {
		const result = await runProcess(
			'bun',
			[join(DIST, `${name}.mjs`), ...args],
			{ cwd: repo, env, input },
		);
		return { ...result, output: `${result.stdout}${result.stderr}` };
	};
	const git = (args: string[]) => runProcess('git', args, { cwd: repo, env });
	const runFile = (runId: string, name: string) =>
		join(repo, '.tmp', 'review-loop', runId, name);

	beforeAll(async () => {
		await access(join(DIST, 'start-run.mjs'));
		const base = await mkdtemp(join(tmpdir(), 'review-loop-e2e-'));
		repo = join(base, 'repo');
		fakeBin = join(base, 'bin');
		fakeCodexDir = join(base, 'codex-calls');
		await mkdir(repo);
		await mkdir(fakeBin);
		await mkdir(fakeCodexDir);
		await writeFile(join(fakeBin, 'codex'), FAKE_CODEX);
		await chmod(join(fakeBin, 'codex'), 0o755);
		env = {
			...process.env,
			...TEST_GIT_ENV,
			PATH: `${fakeBin}:${process.env.PATH}`,
			FAKE_CODEX_DIR: fakeCodexDir,
			CLAUDE_CODE_SESSION_ID: 'session-e2e',
		};
		await git(['init', '-q', '-b', 'main']);
		await writeFile(join(repo, 'README.md'), '# calc\n');
		await writeFile(join(repo, 'AGENTS.md'), '# 規約\n');
		await git(['add', '-A']);
		await git(['commit', '-q', '-m', 'init']);
	});

	afterAll(async () => {
		await rm(join(repo, '..'), { recursive: true, force: true });
	});

	test('start → review → dispositions → fix → second review → awaiting confirmation → commit', async () => {
		const started = await bun('start-run', ['--task', '割り算を足す']);
		expect(started.exitCode).toBe(0);
		const runId = /Run (\d{4}-\d{2}-\d{2}\.\d{6})/.exec(started.output)?.[1];
		if (!runId) throw new Error(started.output);
		expect(started.output).toContain(`bun ${DIST}/request-review.mjs --run`);
		// A second Run is not started while one is in progress
		expect((await bun('start-run', ['--task', 'x'])).exitCode).toBe(1);

		await writeFile(
			join(repo, 'calc.js'),
			'export const div = (a, b) => a / b;\n',
		);
		const guardInput = JSON.stringify({ session_id: 'session-e2e', cwd: repo });
		const guard = await bun('stop-guard', [], guardInput);
		expect(guard.exitCode).toBe(0);
		expect(JSON.parse(guard.stdout).decision).toBe('block');
		// Runs of another session are not held back
		const other = await bun(
			'stop-guard',
			[],
			JSON.stringify({ session_id: 'session-other', cwd: repo }),
		);
		expect(other.stdout).toBe('');

		await writeFile(runFile(runId, '1.request.md'), '# レビュー依頼: 割り算\n');
		const review1 = await bun('request-review');
		expect(review1.exitCode).toBe(0);
		expect(review1.output).toContain('#### R1-1 [important] 0 で割る');
		const prompt1 = await readFile(join(fakeCodexDir, 'prompt-0.md'), 'utf8');
		expect(prompt1).toContain('# Perform Code Review');
		expect(prompt1).toContain('`AGENTS.md`');
		// Working files do not get into the snapshot
		expect(prompt1).not.toContain('.tmp/review-loop/.gitignore');
		expect((await git(['status', '--short'])).stdout).not.toContain('.tmp');

		await writeFile(
			runFile(runId, '1.dispositions.json'),
			JSON.stringify({
				round: 1,
				items: [
					{ id: 'R1-1', disposition: 'addressed', note: '' },
					{ id: 'R1-2', disposition: 'out_of_scope', note: 'OOS-1' },
				],
			}),
		);
		// If the record file is absent, creates the template and asks for a row to be added
		const firstRecord = await bun('record-dispositions');
		expect(firstRecord.exitCode).toBe(1);
		expect(firstRecord.output).toContain('雛形から docs/out-of-scope-todo.md');
		const todoPath = join(repo, 'docs', 'out-of-scope-todo.md');
		await writeFile(
			todoPath,
			`${await readFile(todoPath, 'utf8')}| OOS-1 | 2026-10-20 | review-loop ${runId} R1-2 | README.md:1 | 古い | 変更前から | 未着手 |\n`,
		);
		const recorded = await bun('record-dispositions');
		expect(recorded.exitCode).toBe(0);
		expect(recorded.output).toContain('次の工程: addressed の所見を修正し');

		await writeFile(
			join(repo, 'calc.js'),
			"export const div = (a, b) => {\n\tif (b === 0) throw new Error('0');\n\treturn a / b;\n};\n",
		);
		const review2 = await bun('request-review');
		expect(review2.exitCode).toBe(0);
		const prompt2 = await readFile(join(fakeCodexDir, 'prompt-1.md'), 'utf8');
		expect(prompt2).toContain(
			'- R1-1 [important] 0 で割る (calc.js:1-1 / reported by Codex) → addressed (fixed)',
		);
		expect((await bun('record-dispositions', ['--none'])).exitCode).toBe(0);

		// Does not allow stopping yet, according to the phase in the state file
		expect(JSON.parse((await bun('stop-guard', [], guardInput)).stdout).reason).toContain(
			'commit-message.txt',
		);
		await writeFile(
			runFile(runId, 'commit-message.txt'),
			'feat: 割り算を足す\n\n0 での割り算は例外にする。\n',
		);
		const finished = await bun('finish-run');
		expect(finished.exitCode).toBe(0);
		expect(finished.output).toContain('コミットの確認待ちにしました');
		expect((await bun('stop-guard', [], guardInput)).stdout).toBe('');

		const committed = await bun('finish-run', ['--commit']);
		expect(committed.exitCode).toBe(0);
		expect((await git(['log', '-1', '--format=%s'])).stdout.trim()).toBe(
			'feat: 割り算を足す',
		);
		expect(
			(await git(['show', '--name-only', '--format=', 'HEAD'])).stdout
				.trim()
				.split('\n')
				.sort(),
		).toEqual(['calc.js', 'docs/out-of-scope-todo.md']);
		expect((await git(['status', '--short'])).stdout).toBe('');

		const cleaned = await bun('cleanup-run-files', ['--run', runId]);
		expect(cleaned.exitCode).toBe(0);
		await expect(access(runFile(runId, 'state.json'))).rejects.toThrow();
	}, 30_000);

	test('outside a git repository, stop-guard does nothing and the other commands fail with a reason', async () => {
		const outside = await mkdtemp(join(tmpdir(), 'review-loop-outside-'));
		try {
			const guard = await runProcess(
				'bun',
				[join(DIST, 'stop-guard.mjs')],
				{ cwd: outside, env, input: JSON.stringify({ cwd: outside }) },
			);
			expect(guard).toMatchObject({ exitCode: 0, stdout: '' });
			const start = await runProcess(
				'bun',
				[join(DIST, 'start-run.mjs'), '--task', 'x'],
				{ cwd: outside, env },
			);
			expect(start.exitCode).toBe(1);
			expect(start.stderr).toContain('git リポジトリの中で実行してください');
		} finally {
			await rm(outside, { recursive: true, force: true });
		}
	});
});

describe('dist: doctor (run with Bun)', () => {
	let base: string;
	let repo: string;
	let env: NodeJS.ProcessEnv;

	const doctor = (
		args: string[] = [],
		cwd = repo,
		extraEnv: Record<string, string> = {},
	) =>
		runProcess('bun', [join(DIST, 'doctor.mjs'), ...args], {
			cwd,
			env: { ...env, ...extraEnv },
		});
	const writeRepoFile = async (path: string, text: string) => {
		await mkdir(join(repo, path, '..'), { recursive: true });
		await writeFile(join(repo, path), text);
	};

	beforeAll(async () => {
		base = await mkdtemp(join(tmpdir(), 'review-loop-doctor-'));
		repo = join(base, 'repo');
		const fakeBin = join(base, 'bin');
		await mkdir(repo);
		await mkdir(fakeBin);
		// doctor calls only --version and login status. FAKE_CODEX_BROKEN makes --version fail
		await writeFile(
			join(fakeBin, 'codex'),
			[
				'#!/bin/sh',
				'if [ "$1" = "--version" ]; then',
				'  if [ -n "$FAKE_CODEX_BROKEN" ]; then echo "dyld: broken" >&2; exit 134; fi',
				'  echo "codex-cli 9.9.9"',
				'else echo "Logged in"; fi',
				'',
			].join('\n'),
		);
		await chmod(join(fakeBin, 'codex'), 0o755);
		env = {
			...process.env,
			...TEST_GIT_ENV,
			PATH: `${fakeBin}:${process.env.PATH}`,
			// Avoid depending on allow in ~/.claude/settings.json of the developer machine
			CLAUDE_CONFIG_DIR: join(base, 'claude-config'),
		};
		const git = (args: string[]) => runProcess('git', args, { cwd: repo, env });
		await git(['init', '-q', '-b', 'main']);
		await writeFile(join(repo, 'README.md'), '# doctor\n');
		await git(['add', '-A']);
		await git(['commit', '-q', '-m', 'init']);
	});

	afterAll(async () => {
		await rm(base, { recursive: true, force: true });
	});

	test('warns without allow and becomes OK once it is added, with exit code 0 in both cases', async () => {
		const before = await doctor();
		expect(before.exitCode).toBe(0);
		expect(before.stdout).toContain('[OK]   Codex CLI: codex-cli 9.9.9');
		expect(before.stdout).toContain('[注意] 権限の allow');

		await writeRepoFile(
			'.claude/settings.local.json',
			JSON.stringify({ permissions: { allow: [`Bash(bun ${DIST}/*)`] } }),
		);
		const after = await doctor();
		expect(after.exitCode).toBe(0);
		expect(after.stdout).toContain(`[OK]   権限の allow: Bash(bun ${DIST}/*)`);
		expect(after.stdout).toContain('結果: NG 0 件 / 注意 0 件');
	});

	test('prints in English with --language en and rejects invalid values', async () => {
		const result = await doctor(['--language', 'en']);
		expect(result.exitCode).toBe(0);
		expect(result.stdout).toContain('Codex login: Logged in');
		expect(result.stdout).toContain('Result: NG 0 / WARN 0');
		expect(result.stdout).not.toMatch(JAPANESE);
		expect((await doctor(['--language', 'fr'])).exitCode).toBe(1);
	});

	test('warns and shows how to fix it when a settings file is unreadable, even with allow', async () => {
		await writeRepoFile('.claude/settings.json', '{"permissions": {"allow": [],}}');
		const result = await doctor();
		expect(result.stdout).toContain('[注意] 権限の allow: Bash(bun ');
		// The root git returns is /private/var/... on macOS, so compare only the end
		expect(result.stdout).toMatch(
			/→ JSON の書き間違い（末尾のカンマ・引用符の閉じ忘れなど）を直す: \S*\/repo\/\.claude\/settings\.json\n/,
		);
		await rm(join(repo, '.claude', 'settings.json'));
	});

	test('gives NG when codex --version fails and does not check the login', async () => {
		const result = await doctor([], repo, { FAKE_CODEX_BROKEN: '1' });
		expect(result.exitCode).toBe(1);
		expect(result.stdout).toContain(
			'[NG]   Codex CLI: codex --version が失敗しました（exit 134）: dyld: broken',
		);
		expect(result.stdout).toContain('→ codex を入れ直すか更新する');
		expect(result.stdout).not.toContain('Codex のログイン');
	});

	test('runs lint and tests with --run-commands, and gives NG and exit code 1 when they fail', async () => {
		await writeRepoFile(
			'.claude/review-loop.json',
			JSON.stringify({ lintCommand: 'echo lint-ng; exit 2', testCommand: 'true' }),
		);
		const listed = await doctor();
		expect(listed.exitCode).toBe(0);
		expect(listed.stdout).toContain('実行はしていません');

		const ran = await doctor(['--run-commands']);
		expect(ran.exitCode).toBe(1);
		expect(ran.stdout).toContain('[NG]   lint: echo lint-ng; exit 2（exit 2）');
		expect(ran.stdout).toContain('    lint-ng');
		expect(ran.stdout).toContain('[OK]   テスト: true（成功）');
	});

	test('gives NG when the settings file is invalid and does not check lint and tests', async () => {
		await writeRepoFile('.claude/review-loop.json', '{"maxRound": 3}');
		const result = await doctor();
		expect(result.exitCode).toBe(1);
		expect(result.stdout).toContain('[NG]   設定: .claude/review-loop.json の形式が不正です');
		expect(result.stdout).not.toContain('lint:');
	});

	test('gives NG outside a git repository and skips the repository items', async () => {
		const result = await doctor([], base);
		expect(result.exitCode).toBe(1);
		expect(result.stdout).toContain('[NG]   git: git リポジトリの外です');
		expect(result.stdout).not.toContain('残っている Run');
	});
});
