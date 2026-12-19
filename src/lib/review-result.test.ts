import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import reviewSchema from '../assets/review-result.schema.json';
import {
	countBySeverity,
	findOverlappingFindings,
	mergeReviewerRuns,
	type ReviewerOutput,
	ReviewerOutputSchema,
	type ReviewerRun,
	ReviewResultSchema,
	renderReviewResult,
} from './review-result';

const output: ReviewerOutput = {
	verdict: 'needs_attention',
	summary: '要約',
	findings: [
		{
			severity: 'important',
			scope: 'change',
			title: 'null を扱っていない',
			file: 'src/a.ts',
			line_start: 10,
			line_end: 12,
			body: '本文',
			recommendation: '分岐を足す',
			evidence: 'source',
		},
		{
			severity: 'minor',
			scope: 'pre_existing',
			title: '命名',
			file: 'src/b.ts',
			line_start: 1,
			line_end: 1,
			body: '本文2',
			recommendation: '',
			evidence: 'inferred',
		},
	],
	tests_run: ['npm test: 3 pass'],
	unverified: [],
};

const meta = {
	runId: '2026-10-16.183005',
	round: 2,
	tree: 'b'.repeat(40),
	previousTree: 'a'.repeat(40),
	reviewedAt: '2026-10-16T10:00:00.000Z',
};

const reviewerRun = (
	reviewer: ReviewerRun['reviewer'],
	reviewerOutput: ReviewerOutput,
): ReviewerRun => ({
	reviewer,
	tree: meta.tree,
	previousTree: meta.previousTree,
	model: null,
	effort: 'high',
	reviewedAt: meta.reviewedAt,
	elapsedSeconds: 10,
	output: reviewerOutput,
});

const approve: ReviewerOutput = {
	verdict: 'approve',
	summary: '問題なし',
	findings: [],
	tests_run: [],
	unverified: ['E2E'],
};

describe('mergeReviewerRuns (one reviewer)', () => {
	test('gives findings consecutive IDs with the round and passes validation of the saved form', () => {
		const result = mergeReviewerRuns([reviewerRun('codex', output)], meta);
		expect(result.findings.map((finding) => finding.id)).toEqual([
			'R2-1',
			'R2-2',
		]);
		expect(() => v.parse(ReviewResultSchema, result)).not.toThrow();
		expect(countBySeverity(result.findings)).toEqual({
			critical: 0,
			important: 1,
			minor: 1,
		});
	});

	test('shows the ID, target, source of evidence and unverified items in the list', () => {
		const text = renderReviewResult(
			mergeReviewerRuns([reviewerRun('codex', output)], meta),
		);
		expect(text).toContain('#### R2-1 [important] null を扱っていない');
		expect(text).toContain('- 対象: src/a.ts:10-12（今回の変更）');
		expect(text).toContain('- 対象: src/b.ts:1-1（変更前からの問題）');
		expect(text).toContain('- 根拠の出所: 推測');
		expect(text).toContain('- 推奨: なし');
		expect(text).toContain('- npm test: 3 pass');
		expect(text).toContain('### Codex が確認できなかったこと\n- なし');
		// With one reviewer, findings do not carry the reviewer name
		expect(text).not.toContain('null を扱っていない（Codex）');
	});

	test('also reads results from when Codex was the only reviewer (no reviewer or reviews)', () => {
		const { reviews: _, ...legacy } = mergeReviewerRuns(
			[reviewerRun('codex', output)],
			meta,
		);
		const parsed = v.parse(ReviewResultSchema, {
			...legacy,
			model: null,
			reasoningEffort: null,
			summary: '要約',
			testsRun: [],
			unverified: [],
			findings: legacy.findings.map(({ reviewer: __, ...finding }) => finding),
		});
		expect(parsed.reviews).toEqual([]);
		expect(parsed.findings.map((finding) => finding.reviewer)).toEqual([
			'codex',
			'codex',
		]);
	});
});

describe('mergeReviewerRuns (two reviewers)', () => {
	const agyOutput: ReviewerOutput = {
		...approve,
		verdict: 'needs_attention',
		findings: [
			{ ...output.findings[0]!, title: '同じ箇所の別の言い方', line_start: 12, line_end: 14 },
			{ ...output.findings[1]!, file: 'src/c.ts', line_start: 0, line_end: 0 },
		],
	};

	test('numbers findings in the order of the settings, attaches the reviewer, and gives needs_attention if even one says needs_attention', () => {
		const result = mergeReviewerRuns(
			[reviewerRun('codex', output), reviewerRun('agy', agyOutput)],
			meta,
		);
		expect(
			result.findings.map((finding) => [finding.id, finding.reviewer]),
		).toEqual([
			['R2-1', 'codex'],
			['R2-2', 'codex'],
			['R2-3', 'agy'],
			['R2-4', 'agy'],
		]);
		expect(result.verdict).toBe('needs_attention');
		expect(result.reviews.map((review) => review.findingCount)).toEqual([2, 2]);
		expect(() => v.parse(ReviewResultSchema, result)).not.toThrow();
		expect(
			mergeReviewerRuns(
				[reviewerRun('codex', approve), reviewerRun('agy', approve)],
				meta,
			).verdict,
		).toBe('approve');
	});

	test('marks findings by another reviewer on almost the same lines of the same file as the same place', () => {
		const result = mergeReviewerRuns(
			[reviewerRun('codex', output), reviewerRun('agy', agyOutput)],
			meta,
		);
		const [first, second, third] = result.findings;
		expect(
			findOverlappingFindings(first!, result.findings).map((f) => f.id),
		).toEqual(['R2-3']);
		// Findings by the same reviewer and findings on other files are not marked
		expect(findOverlappingFindings(second!, result.findings)).toEqual([]);
		// Findings on line 0 (a whole file) and wide-range findings with distant start lines are not marked
		expect(
			findOverlappingFindings(
				{ ...third!, reviewer: 'codex', file: 'src/c.ts', line_start: 5, line_end: 5 },
				result.findings,
			),
		).toEqual([]);
		expect(
			findOverlappingFindings(
				{ ...first!, reviewer: 'agy', line_start: 1, line_end: 40 },
				result.findings,
			),
		).toEqual([]);
		const text = renderReviewResult(result);
		expect(text).toContain('#### R2-1 [important] null を扱っていない（Codex）');
		expect(text).toContain('- 同じ箇所: R2-3（agy）');
		expect(text).toContain('- Codex: needs_attention（所見 2 件 / モデル 既定 / effort high）');
		expect(text).toContain('### agy が確認できなかったこと\n- E2E');
	});
});

// Reads only the shape of the JSON schema passed to the reviewers (review-result.ts is the authority on what the
// values mean)
const JsonSchemaShape = v.object({
	required: v.array(v.string()),
	properties: v.object({
		verdict: v.object({ enum: v.array(v.string()) }),
		findings: v.object({
			items: v.object({
				required: v.array(v.string()),
				properties: v.record(
					v.string(),
					v.looseObject({ enum: v.optional(v.array(v.string())) }),
				),
			}),
		}),
	}),
});

describe('validation of the final response of a reviewer', () => {
	test('the enums and required keys of the JSON schema (the shape given to reviewers) match those of Valibot', async () => {
		const schema = v.parse(
			JsonSchemaShape,
			reviewSchema,
		);
		expect([...schema.required].sort()).toEqual(
			Object.keys(ReviewerOutputSchema.entries).sort(),
		);
		// Compare the enums with the values in the Valibot schema itself (the shape given to the reviewers and the shape
		// that validates the response must allow the same values)
		expect(schema.properties.verdict.enum).toEqual([
			...ReviewerOutputSchema.entries.verdict.options,
		]);
		const finding = schema.properties.findings.items;
		const findingEntries =
			ReviewerOutputSchema.entries.findings.item.entries;
		expect([...finding.required].sort()).toEqual(
			Object.keys(findingEntries).sort(),
		);
		expect(finding.properties.severity?.enum).toEqual([
			...findingEntries.severity.options,
		]);
		expect(finding.properties.scope?.enum).toEqual([
			...findingEntries.scope.options,
		]);
		expect(finding.properties.evidence?.enum).toEqual([
			...findingEntries.evidence.options,
		]);
	});
});
