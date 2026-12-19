import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	applyConfigOverrides,
	DEFAULT_CONFIG,
	describeConfig,
	loadConfig,
	migrateStoredConfig,
	resolveConventionFiles,
} from './config';

describe('applyConfigOverrides', () => {
	test('layers the settings file on the defaults and ignores undefined overrides', () => {
		expect(
			applyConfigOverrides(
				{ maxRounds: 3, testCommand: 'yarn test' },
				{ codex: { model: undefined }, autoCommit: true },
			),
		).toEqual({
			...DEFAULT_CONFIG,
			maxRounds: 3,
			testCommand: 'yarn test',
			autoCommit: true,
		});
		expect(applyConfigOverrides({ $schema: './x.json' }, {})).toEqual(
			DEFAULT_CONFIG,
		);
	});

	test('rejects unknown keys, values outside the enums, and paths pointing outside the repository', () => {
		expect(() => applyConfigOverrides({ maxRound: 3 }, {})).toThrow(
			'.claude/review-loop.json の形式が不正です',
		);
		expect(() =>
			applyConfigOverrides({ reasoningEffort: 'ultra' }, {}),
		).toThrow('.claude/review-loop.json の形式が不正です');
		for (const outOfScopeFile of ['/etc/todo.md', '../todo.md', 'a/../../b.md'])
			expect(() => applyConfigOverrides({ outOfScopeFile }, {})).toThrow(
				'.. を含まない',
			);
		expect(() => applyConfigOverrides([], {})).toThrow('形式が不正です');
		expect(() => applyConfigOverrides({}, { maxRounds: 0 })).toThrow(
			'review-loop の設定が不正です',
		);
	});
});

describe('language', () => {
	test('defaults to Japanese, is overridden by the settings file and then the argument, and rejects anything but ja / en', () => {
		expect(applyConfigOverrides({}, {}).language).toBe('ja');
		const config = applyConfigOverrides({ language: 'en' }, {});
		expect(config.language).toBe('en');
		expect(describeConfig(config).join('\n')).toContain('- 言語: 英語（English）');
		expect(
			applyConfigOverrides({ language: 'en' }, { language: 'ja' }).language,
		).toBe('ja');
		expect(() => applyConfigOverrides({ language: 'fr' }, {})).toThrow(
			'.claude/review-loop.json の形式が不正です',
		);
	});

	test('treats Runs from before language existed (up to 0.6.1) as Japanese and leaves saved values unchanged', () => {
		const { language: _, ...old } = DEFAULT_CONFIG;
		expect(migrateStoredConfig(old)).toEqual(DEFAULT_CONFIG);
		expect(migrateStoredConfig({ ...DEFAULT_CONFIG, language: 'en' })).toEqual({
			...DEFAULT_CONFIG,
			language: 'en',
		});
	});
});

describe('reviewer settings', () => {
	test('defaults to Codex only, adds agy through reviewers, and layers model and effort per reviewer', () => {
		expect(DEFAULT_CONFIG.reviewers).toEqual(['codex']);
		const config = applyConfigOverrides(
			{
				reviewers: ['codex', 'agy'],
				codex: { reasoningEffort: 'high' },
				agy: { model: 'gemini-4-neon-high' },
			},
			{ agy: { effort: 'max', model: undefined } },
		);
		expect(config.reviewers).toEqual(['codex', 'agy']);
		expect(config.codex).toEqual({ model: null, reasoningEffort: 'high' });
		expect(config.agy).toEqual({
			model: 'gemini-4-neon-high',
			effort: 'max',
			readPaths: [],
			linkPaths: [],
			allowRules: [],
		});
		expect(describeConfig(config)[0]).toBe(
			'- レビュアー: Codex（モデル 既定 / effort high）、agy（モデル gemini-4-neon-high / effort max）',
		);
		expect(applyConfigOverrides({ reviewers: ['agy'] }, {}).reviewers).toEqual([
			'agy',
		]);
		// reviewers given as an argument replaces the value in the settings file
		expect(
			applyConfigOverrides({ reviewers: ['codex'] }, { reviewers: ['agy'] })
				.reviewers,
		).toEqual(['agy']);
	});

	test('accepts top-level model / reasoningEffort as aliases of codex.* and rejects using both forms', () => {
		expect(
			applyConfigOverrides({ model: 'gpt-5.5', reasoningEffort: 'low' }, {})
				.codex,
		).toEqual({ model: 'gpt-5.5', reasoningEffort: 'low' });
		expect(() =>
			applyConfigOverrides({ model: 'a', codex: { model: 'b' } }, {}),
		).toThrow('古い書き方');
		// Overrides from arguments beat the old form
		expect(
			applyConfigOverrides({ model: 'a' }, { codex: { model: 'b' } }).codex
				.model,
		).toBe('b');
	});

	test('rejects empty, duplicate and unknown reviewers, and efforts that do not fit the reviewer', () => {
		expect(() => applyConfigOverrides({ reviewers: [] }, {})).toThrow(
			'1 つ以上',
		);
		expect(() =>
			applyConfigOverrides({ reviewers: ['codex', 'codex'] }, {}),
		).toThrow('重複');
		expect(() => applyConfigOverrides({ reviewers: ['gemini'] }, {})).toThrow(
			'形式が不正です',
		);
		expect(() => applyConfigOverrides({ agy: { effort: 'none' } }, {})).toThrow(
			'形式が不正です',
		);
		expect(() =>
			applyConfigOverrides({ codex: { effort: 'high' } }, {}),
		).toThrow('形式が不正です');
	});

	test('reads the settings in the state file of an old Run as a Codex-only reviewer setup', () => {
		const { reviewers, codex, agy, ...rest } = DEFAULT_CONFIG;
		expect(
			migrateStoredConfig({ ...rest, model: 'gpt-5.5', reasoningEffort: 'high' }),
		).toEqual({
			...DEFAULT_CONFIG,
			codex: { model: 'gpt-5.5', reasoningEffort: 'high' },
		});
		expect(migrateStoredConfig(DEFAULT_CONFIG)).toEqual(DEFAULT_CONFIG);
		// A Run from before readPaths and linkPaths existed (0.4.0)
		expect(
			migrateStoredConfig({
				...DEFAULT_CONFIG,
				agy: { model: 'm', effort: null },
			}),
		).toEqual({ ...DEFAULT_CONFIG, agy: { ...DEFAULT_CONFIG.agy, model: 'm' } });
		// A Run from before allowRules existed (up to 0.5.1). The saved readPaths and linkPaths are kept as they are
		expect(
			migrateStoredConfig({
				...DEFAULT_CONFIG,
				agy: { model: null, effort: null, readPaths: ['~/.local/bin'], linkPaths: ['node_modules'] },
			}),
		).toEqual({
			...DEFAULT_CONFIG,
			agy: {
				model: null,
				effort: null,
				readPaths: ['~/.local/bin'],
				linkPaths: ['node_modules'],
				allowRules: [],
			},
		});
		void reviewers;
		void codex;
		void agy;
	});
});

describe('locations shown to the agy sandbox', () => {
	test('accepts only absolute or ~/ paths for readPaths, and only relative paths inside the repository (not .git) for linkPaths', () => {
		const config = applyConfigOverrides(
			{
				agy: {
					readPaths: ['~/.local/share/mise', '/opt/homebrew'],
					linkPaths: ['node_modules', 'packages/a/node_modules'],
				},
			},
			{},
		);
		expect(config.agy.readPaths).toEqual(['~/.local/share/mise', '/opt/homebrew']);
		expect(config.agy.linkPaths).toEqual(['node_modules', 'packages/a/node_modules']);
		for (const readPath of ['relative/bin', '~other', '*', '/a(b)', ''])
			expect(() =>
				applyConfigOverrides({ agy: { readPaths: [readPath] } }, {}),
			).toThrow('.claude/review-loop.json の形式が不正です');
		for (const linkPath of ['/abs', '../x', '.git', '.git/hooks'])
			expect(() =>
				applyConfigOverrides({ agy: { linkPaths: [linkPath] } }, {}),
			).toThrow('.claude/review-loop.json の形式が不正です');
	});

	test('appear in the settings summary only when agy is enabled and they are set', () => {
		const line = '- agy のサンドボックスに見せる場所: 読み取り ~/.local/bin / 複製 なし';
		expect(
			describeConfig(
				applyConfigOverrides(
					{ reviewers: ['agy'], agy: { readPaths: ['~/.local/bin'] } },
					{},
				),
			),
		).toContain(line);
		expect(
			describeConfig(applyConfigOverrides({ agy: { readPaths: ['~/.local/bin'] } }, {})),
		).not.toContain(line);
	});
});

describe('allow rules passed to agy', () => {
	test('default to empty and accept only mcp(server/tool) and mcp(server/*)', () => {
		expect(DEFAULT_CONFIG.agy.allowRules).toEqual([]);
		const allowRules = [
			'mcp(supabase/*)',
			'mcp(j-quants-doc-mcp/*)',
			'mcp(supabase/execute_sql)',
			'mcp(my.server/tools/list_items)',
		];
		expect(applyConfigOverrides({ agy: { allowRules } }, {}).agy.allowRules).toEqual(
			allowRules,
		);
		for (const rule of [
			// Allowing everything, and * for only part of a tool name
			'mcp(*)',
			'mcp(*/*)',
			'mcp(*/execute_sql)',
			'mcp(supabase/list_*)',
			// Server or tool missing
			'mcp(supabase)',
			'mcp(supabase/)',
			'mcp(/execute_sql)',
			'mcp()',
			// Forms agy cannot parse (silently ignored, so the denial would recur)
			'mcp (supabase/execute_sql)',
			'mcp(supabase/execute_sql) ',
			'mcp(supabase/execute sql)',
			'MCP(supabase/execute_sql)',
			'mcp(supabase/execute_sql',
			'supabase/execute_sql',
			'',
			// A comma separates rules in --agy-allow-rule
			'mcp(supabase/a,b)',
			// Anything but mcp is rejected because it reaches outside the copy and the sandbox
			'command(git status)',
			'command(*)',
			'read_url(example.com)',
			'write_file(/tmp/x)',
			'read_file(/etc)',
			'unsandboxed(bun test)',
		])
			expect(() => applyConfigOverrides({ agy: { allowRules: [rule] } }, {})).toThrow(
				'mcp(サーバー/ツール) か mcp(サーバー/*) の形にしてください',
			);
		expect(() => applyConfigOverrides({ agy: { allowRules: 'mcp(a/b)' } }, {})).toThrow(
			'.claude/review-loop.json の形式が不正です',
		);
	});

	test('appear in the settings summary only when agy is enabled and they are set (on a separate line from the sandbox locations)', () => {
		const line = '- agy に渡す許可ルール: mcp(supabase/*), mcp(j-quants-doc-mcp/*)';
		const agy = { allowRules: ['mcp(supabase/*)', 'mcp(j-quants-doc-mcp/*)'] };
		const summary = describeConfig(applyConfigOverrides({ reviewers: ['agy'], agy }, {}));
		expect(summary).toContain(line);
		expect(summary.join('\n')).not.toContain('サンドボックスに見せる場所');
		expect(describeConfig(applyConfigOverrides({ agy }, {}))).not.toContain(line);
		expect(
			describeConfig(applyConfigOverrides({ reviewers: ['agy'] }, {})).join('\n'),
		).not.toContain('許可ルール');
	});
});

describe('loadConfig', () => {
	test('returns the defaults without a settings file, layers it when present, and fails when it is broken', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'review-loop-config-'));
		try {
			expect(await loadConfig(dir)).toEqual(DEFAULT_CONFIG);
			await mkdir(join(dir, '.claude'));
			await writeFile(
				join(dir, '.claude', 'review-loop.json'),
				JSON.stringify({ lintCommand: 'yarn lint' }),
			);
			expect(await loadConfig(dir, { maxRounds: 2 })).toEqual({
				...DEFAULT_CONFIG,
				lintCommand: 'yarn lint',
				maxRounds: 2,
			});
			await writeFile(join(dir, '.claude', 'review-loop.json'), '{');
			await expect(loadConfig(dir)).rejects.toThrow('JSON として読めません');
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});

describe('resolveConventionFiles', () => {
	test('returns the files as given when explicit, and only the existing ones in the default order when null', async () => {
		const exists = async (path: string) => path === 'CLAUDE.md';
		expect(
			await resolveConventionFiles({ conventionFiles: null }, exists),
		).toEqual(['CLAUDE.md']);
		expect(
			await resolveConventionFiles(
				{ conventionFiles: ['docs/rules.md'] },
				exists,
			),
		).toEqual(['docs/rules.md']);
	});
});
