import { describe, expect, test } from 'bun:test';
import reviewerSkill from '../../plugins/review-loop/skills/perform-code-review/SKILL.md' with {
	type: 'text',
};
import template from '../assets/reviewer-prompt.md' with { type: 'text' };
import type { ReviewFinding } from './review-result';
import {
	buildReviewerPrompt,
	interpolateTemplate,
	type PreviousRoundEntry,
	renderProjectSection,
	stripFrontmatter,
} from './reviewer-prompt';

const finding: ReviewFinding = {
	id: 'R1-1',
	reviewer: 'codex',
	severity: 'important',
	scope: 'change',
	title: '所見',
	file: 'src/a.ts',
	line_start: 1,
	line_end: 2,
	body: '本文',
	recommendation: '直す',
	evidence: 'source',
};

const base = {
	runId: '2026-10-16.183005',
	tree: 'b'.repeat(40),
	request: '# レビュー依頼: X\n\n本文\n',
	reviewerGuide: stripFrontmatter(reviewerSkill),
	conventionFiles: ['AGENTS.md'],
	language: 'ja' as const,
	lintCommand: 'npm run lint',
	testCommand: null,
};

describe('buildReviewerPrompt', () => {
	test('the first round contains the full diff command, the request and the body of the reviewer procedure, with no placeholders left', () => {
		const prompt = buildReviewerPrompt(template, {
			...base,
			round: 1,
			previousTree: null,
			previousRound: [],
		});
		expect(prompt).toContain(`git diff --stat HEAD ${base.tree}`);
		expect(prompt).toContain(`git diff HEAD ${base.tree}`);
		expect(prompt).not.toContain('fixes made in response to the previous findings');
		expect(prompt).toContain('# レビュー依頼: X');
		expect(prompt).toContain('# Perform Code Review');
		// The body is embedded instead of a file path to read (without frontmatter)
		expect(prompt).not.toContain('SKILL.md');
		expect(prompt).not.toContain('description:');
		expect(prompt).toContain('- Convention files: `AGENTS.md`.');
		expect(prompt).toContain('- lint: `npm run lint`');
		expect(prompt).toContain('None, because this is the first round');
		expect(prompt).not.toMatch(/\{\{[A-Z_]+\}\}/);
	});

	test('matches the language for writing findings to the settings', () => {
		const render = (language: 'ja' | 'en') =>
			buildReviewerPrompt(template, {
				...base,
				language,
				round: 1,
				previousTree: null,
				previousRound: [],
			});
		expect(render('ja')).toContain('Write the text in Japanese.');
		expect(render('en')).toContain('Write the text in English.');
		expect(render('en')).not.toContain('in Japanese');
	});

	test('from the second round on, contains the diff from the previous tree and the dispositions', () => {
		const previousRound: PreviousRoundEntry[] = [
			{ finding, disposition: 'rejected', note: '呼び出し元で検証済み' },
			{
				finding: { ...finding, id: 'R1-2' },
				disposition: 'addressed',
				note: '',
			},
		];
		const prompt = buildReviewerPrompt(template, {
			...base,
			round: 2,
			previousTree: 'a'.repeat(40),
			previousRound,
		});
		expect(prompt).toContain(`git diff ${'a'.repeat(40)} ${base.tree}`);
		expect(prompt).toContain('# レビュー依頼: X');
		expect(prompt).toContain(
			'- R1-1 [important] 所見 (src/a.ts:1-2 / reported by Codex) → rejected: 呼び出し元で検証済み',
		);
		expect(prompt).toContain(
			'- R1-2 [important] 所見 (src/a.ts:1-2 / reported by Codex) → addressed (fixed)\n',
		);
		expect(prompt).not.toMatch(/\{\{[A-Z_]+\}\}/);
	});

	test('fails when a placeholder without a value remains in the template', () => {
		expect(() =>
			interpolateTemplate('a {{MISSING}} b', { OTHER: 'x' }),
		).toThrow('{{MISSING}}');
	});

	test('does not replace {{X}} inside inserted values', () => {
		expect(interpolateTemplate('{{A}}', { A: '{{B}}', B: 'x' })).toBe(
			'{{B}}',
		);
	});
});

describe('renderProjectSection', () => {
	test('without convention files and commands, says to follow the existing code and conventions', () => {
		const text = renderProjectSection({
			conventionFiles: [],
			lintCommand: null,
			testCommand: null,
		});
		expect(text).toContain('No convention files');
		expect(text).toContain('- Tests: not specified');
	});
});

describe('stripFrontmatter', () => {
	test('removes only the leading frontmatter', () => {
		expect(stripFrontmatter('---\nname: a\n---\n# 本文\n---\n')).toBe(
			'# 本文\n---',
		);
		expect(stripFrontmatter('# 本文')).toBe('# 本文');
	});
});
