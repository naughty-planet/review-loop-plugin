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

describe('output language', () => {
	test('messages, tables and validation messages come out in the language at the time they are read', () => {
		expect(t('日本語', 'English')).toBe('日本語');
		expect(PHASE_LABELS.done).toBe('完了');
		setLanguage('en');
		expect(t('日本語', 'English')).toBe('English');
		expect(PHASE_LABELS.fixing).toBe('fixing the findings');
		expect(() => applyConfigOverrides({ outOfScopeFile: '../x' }, {})).toThrow(
			'must be a path relative to the repository root',
		);
	});

	test('rows of the list can be matched in the English template too', () => {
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

	test('is decided by the argument, the settings file and the default in that order, ignoring unreadable settings and invalid values', async () => {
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
			// The language is read even if other keys are invalid (so that the mistake is reported in English)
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

	test('switches to the language of the Run once its state is read', async () => {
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
