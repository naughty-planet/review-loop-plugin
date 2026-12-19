import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeRunState, TEST_GIT_ENV } from '../test-support/fixtures';
import { applyConfigOverrides } from './config';
import { hasOutOfScopeRecord, outOfScopeTemplate } from './dispositions';
import { DEFAULT_LANGUAGE, setLanguage, t } from './i18n';
import { runProcess } from './process';
import { detectLanguage } from './run-main';
import { PHASE_LABELS, resolveRunState, writeRunState } from './state';

afterEach(() => setLanguage(DEFAULT_LANGUAGE));

describe('出力の言語', () => {
	test('文言・表・検証のメッセージは、読むときの言語で出る', () => {
		expect(t('日本語', 'English')).toBe('日本語');
		expect(PHASE_LABELS.done).toBe('完了');
		setLanguage('en');
		expect(t('日本語', 'English')).toBe('English');
		expect(PHASE_LABELS.fixing).toBe('fixing the findings');
		expect(() => applyConfigOverrides({ outOfScopeFile: '../x' }, {})).toThrow(
			'must be a path relative to the repository root',
		);
	});

	test('英語の雛形でも、一覧の行を照合できる', () => {
		setLanguage('en');
		const template = outOfScopeTemplate();
		const runId = '2026-10-16.183005';
		expect(hasOutOfScopeRecord(template, runId, 'R1-1')).toBe(false);
		expect(
			hasOutOfScopeRecord(
				`${template}| OOS-1 | 2026-10-16 | review-loop ${runId} R1-1 | a.ts:1 | x | y | open |\n`,
				runId,
				'R1-1',
			),
		).toBe(true);
	});

	test('引数、設定ファイル、既定の順に決め、読めない設定や不正な値は無視する', async () => {
		const repo = await mkdtemp(join(tmpdir(), 'review-loop-lang-'));
		try {
			await runProcess('git', ['init', '-q'], {
				cwd: repo,
				env: { ...process.env, ...TEST_GIT_ENV },
			});
			const configure = (text: string) =>
				writeFile(join(repo, '.claude', 'review-loop.json'), text);
			await mkdir(join(repo, '.claude'));
			expect(await detectLanguage([], repo)).toBe('ja');
			// 他の項目が不正でも、言語は読む（その間違いを英語で報告するため）
			await configure('{"language":"en","maxRound":3}');
			expect(await detectLanguage([], repo)).toBe('en');
			expect(await detectLanguage(['--language', 'ja'], repo)).toBe('ja');
			expect(await detectLanguage(['--language', 'fr'], repo)).toBe('en');
			await configure('{"language":"fr"}');
			expect(await detectLanguage([], repo)).toBe('ja');
			await configure('{');
			expect(await detectLanguage([], repo)).toBe('ja');
		} finally {
			await rm(repo, { recursive: true, force: true });
		}
	});

	test('Run の状態を読んだら、その Run の言語に合わせる', async () => {
		const workDir = await mkdtemp(join(tmpdir(), 'review-loop-lang-run-'));
		try {
			const state = makeRunState();
			await writeRunState(
				{ ...state, config: { ...state.config, language: 'en' } },
				workDir,
			);
			await resolveRunState(undefined, workDir);
			expect(t('日本語', 'English')).toBe('English');
		} finally {
			await rm(workDir, { recursive: true, force: true });
		}
	});
});
