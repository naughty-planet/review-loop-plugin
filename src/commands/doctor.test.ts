import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_CONFIG } from '../lib/config';
import {
	checkAgyAccess,
	checkAgyAllowRules,
	checkBun,
	findAllowRule,
	findLowAgyQuotas,
	formatReport,
	isVersionAtLeast,
	matchesAllowRule,
} from './doctor';

describe('isVersionAtLeast', () => {
	test('数字の部分ごとに比べ、桁数の違いと接尾辞は無視する', () => {
		expect(isVersionAtLeast('1.3.0', '1.3.0')).toBe(true);
		expect(isVersionAtLeast('1.10.0', '1.3.0')).toBe(true);
		expect(isVersionAtLeast('1.2.9', '1.3.0')).toBe(false);
		expect(isVersionAtLeast('1.3', '1.3.0')).toBe(true);
		expect(isVersionAtLeast('1.4.0-canary', '1.3.0')).toBe(true);
	});

	test('checkBun は下限を下回ると NG にして更新を案内する', () => {
		expect(checkBun('1.4.2').status).toBe('ok');
		expect(checkBun('1.2.0')).toMatchObject({
			status: 'fail',
			hint: 'bun upgrade で更新する',
		});
	});
});

describe('matchesAllowRule', () => {
	const command = 'bun /Users/a/.claude/plugins/cache/review-loop/review-loop/0.2.0/dist/start-run.mjs --task x';

	test('README の規則と、Bash 全体・前方一致の書き方が当てはまる', () => {
		expect(
			matchesAllowRule(
				'Bash(bun */.claude/plugins/cache/review-loop/review-loop/*/dist/*)',
				command,
			),
		).toBe(true);
		expect(matchesAllowRule('Bash', command)).toBe(true);
		expect(matchesAllowRule('Bash(*)', command)).toBe(true);
		expect(matchesAllowRule('Bash(bun:*)', command)).toBe(true);
	});

	test('別のコマンド・別のツール・正規表現の記号は当てはまらない', () => {
		expect(
			matchesAllowRule(
				'Bash(node */.claude/plugins/cache/review-loop/review-loop/*/dist/*)',
				command,
			),
		).toBe(false);
		expect(matchesAllowRule('Read(*)', command)).toBe(false);
		expect(matchesAllowRule('Bash(bun .claude)', 'bun xclaude')).toBe(false);
	});
});

describe('findAllowRule', () => {
	test('最初に当てはまった規則とファイルを返し、その後ろも含めて読めない JSON をすべて返す', () => {
		const result = findAllowRule(
			[
				{ path: 'missing.json', text: null },
				{ path: 'broken.json', text: '{' },
				{ path: 'other.json', text: '{"permissions":{"allow":["Bash(git:*)"]}}' },
				{ path: 'ok.json', text: '{"permissions":{"allow":[1,"Bash(bun *)"]}}' },
				{ path: 'later.json', text: '{"permissions":{"allow":["Bash(*)"]}}' },
				{ path: 'later-broken.json', text: '[' },
			],
			'bun /x/dist/start-run.mjs',
		);
		expect(result).toEqual({
			match: { path: 'ok.json', rule: 'Bash(bun *)' },
			unreadable: ['broken.json', 'later-broken.json'],
		});
	});

	test('どこにも無ければ null', () => {
		expect(
			findAllowRule([{ path: 'a.json', text: '{}' }], 'bun x').match,
		).toBeNull();
	});
});

describe('formatReport', () => {
	test('状態の印・複数行の詳細・NG と注意の対処・件数を出し、OK の対処は出さない', () => {
		expect(
			formatReport([
				{ label: 'A', status: 'ok', detail: '1 行目\n2 行目', hint: '出さない' },
				{ label: 'B', status: 'fail', detail: '壊れた', hint: '直す' },
				{ label: 'C', status: 'warn', detail: '怪しい' },
			]),
		).toBe(
			[
				'review-loop doctor',
				'[OK]   A: 1 行目',
				'        2 行目',
				'[NG]   B: 壊れた',
				'        → 直す',
				'[注意] C: 怪しい',
				'',
				'結果: NG 1 件 / 注意 1 件 / OK 1 件',
			].join('\n'),
		);
	});
});

describe('findLowAgyQuotas', () => {
	test('残りが 10% を下回る枠だけを拾う', () => {
		const usage = [
			'Gemini Models\tWeekly Limit Remaining\t98%\t2026-12-09T03:14:19Z',
			'Gemini Models\tFive Hour Limit Remaining\t7%\t2026-12-03T05:57:18Z',
			'Claude and GPT models\tWeekly Limit Remaining\t100%\t1970-01-01T00:00:00Z',
			'Fetching...',
		].join('\n');
		expect(findLowAgyQuotas(usage)).toEqual([
			'Gemini Models の Five Hour Limit Remaining: 7%（リセット 2026-12-03T05:57:18Z）',
		]);
		expect(findLowAgyQuotas('')).toEqual([]);
	});
});

describe('checkAgyAccess', () => {
	test('指定が無ければ warn、あれば無い場所だけを warn で挙げる', async () => {
		const base = await mkdtemp(join(tmpdir(), 'doctor-agy-'));
		try {
			const home = join(base, 'home');
			const root = join(base, 'repo');
			await mkdir(join(home, 'tools'), { recursive: true });
			await mkdir(join(root, 'node_modules'), { recursive: true });
			const agy = (readPaths: string[], linkPaths: string[]) => ({
				agy: { ...DEFAULT_CONFIG.agy, readPaths, linkPaths },
			});
			expect((await checkAgyAccess(root, agy([], []), home)).status).toBe('warn');
			expect(
				await checkAgyAccess(root, agy(['~/tools'], ['node_modules']), home),
			).toEqual({
				label: 'agy のサンドボックスに見せる場所',
				status: 'ok',
				detail: '読み取り ~/tools / 複製 node_modules',
			});
			const missing = await checkAgyAccess(
				root,
				agy(['~/tools', '~/nope'], ['node_modules', 'vendor']),
				home,
			);
			expect(missing.status).toBe('warn');
			expect(missing.detail).toContain('readPaths: ~/nope');
			expect(missing.detail).toContain('linkPaths: vendor');
			expect(missing.detail).not.toContain('readPaths: ~/tools');
		} finally {
			await rm(base, { recursive: true, force: true });
		}
	});
});

describe('checkAgyAllowRules', () => {
	test('利用者の agy の設定の deny・ask に重なるルールがあれば warn で挙げ、無ければ ok', async () => {
		const home = await mkdtemp(join(tmpdir(), 'doctor-agy-rules-'));
		try {
			const config = {
				agy: {
					...DEFAULT_CONFIG.agy,
					allowRules: ['mcp(supabase/*)', 'mcp(fmp/quote)', 'mcp(j-quants-doc-mcp/*)'],
				},
			};
			const ok = {
				label: 'agy に渡す許可ルール',
				status: 'ok' as const,
				detail: 'mcp(supabase/*), mcp(fmp/quote), mcp(j-quants-doc-mcp/*)',
			};
			// 設定ファイルが無い
			expect(await checkAgyAllowRules(config, home)).toEqual(ok);
			const settingsDir = join(home, '.gemini', 'antigravity-cli');
			await mkdir(settingsDir, { recursive: true });
			const writeSettings = (permissions: unknown) =>
				writeFile(join(settingsDir, 'settings.json'), JSON.stringify({ permissions }));
			// allow と、重ならない deny・ask は問題にしない
			await writeSettings({
				allow: ['mcp(supabase/execute_sql)'],
				deny: ['command(rm -rf)', 'mcp(edinetdb/*)'],
				ask: ['mcp(fmp/profile)', 1],
			});
			expect(await checkAgyAllowRules(config, home)).toEqual(ok);
			await writeSettings({
				deny: ['mcp(fmp/*)'],
				ask: ['mcp(supabase/apply_migration)'],
			});
			const overridden = await checkAgyAllowRules(config, home);
			expect(overridden.status).toBe('warn');
			expect(overridden.detail.split('\n')).toEqual([
				ok.detail,
				'利用者の agy の設定に負けるルール:',
				'mcp(fmp/quote): 利用者の deny の mcp(fmp/*) が優先される（そのツールは使えないまま、レビューは続く）',
				'mcp(supabase/*): 利用者の ask の mcp(supabase/apply_migration) が優先される（呼ぶと確認を出せずに拒否され、レビューが打ち切られる）',
			]);
			expect(overridden.hint).toContain('permissions の deny・ask');
		} finally {
			await rm(home, { recursive: true, force: true });
		}
	});
});
