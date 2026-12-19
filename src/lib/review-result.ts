/**
 * Review results. `src/assets/review-result.schema.json` fixes the shape of each reviewer's (Codex, agy) final
 * response; this file validates the same shape with Valibot, merges the findings of all reviewers into one list,
 * and converts them to the saved form with IDs of the form `R<round>-<number>`. The script assigns the IDs (an LLM
 * numbering them produces duplicates and gaps). Duplicates across reviewers are not removed by the script
 * (differently worded findings cannot be equated mechanically); findings on the same place are marked and left to
 * triage.
 * review-result.test.ts checks that the enum values in the JSON schema and in this file do not drift apart.
 */
import * as v from 'valibot';
import { REVIEWER_IDS, REVIEWER_LABELS, type ReviewerId } from './config';
import { ObjectNameSchema } from './state';
import { localizedRecord, t } from './i18n';

export const REVIEW_VERDICTS = ['approve', 'needs_attention'] as const;
export const FINDING_SEVERITIES = ['critical', 'important', 'minor'] as const;
export const FINDING_SCOPES = ['change', 'pre_existing'] as const;
export const EVIDENCE_KINDS = ['source', 'measured', 'inferred'] as const;

export const SCOPE_LABELS = localizedRecord<(typeof FINDING_SCOPES)[number]>(
	{ change: '今回の変更', pre_existing: '変更前からの問題' },
	{ change: 'this change', pre_existing: 'pre-existing problem' },
);
export const EVIDENCE_LABELS = localizedRecord<(typeof EVIDENCE_KINDS)[number]>(
	{ source: 'ソース確認', measured: '実測', inferred: '推測' },
	{ source: 'read in the source', measured: 'measured', inferred: 'inferred' },
);

/** 0 is allowed, for findings on deleted lines or on a whole new file */
const LineNumberSchema = v.pipe(v.number(), v.integer(), v.minValue(0));

// The JSON schema (src/assets/review-result.schema.json) does not state that title, file and body must be
// non-empty, nor the lower bound of line numbers.
// It has not been verified whether each CLI's structured output accepts minLength and the like (if it did not,
// every review would fail).
// Responses that violate this are rejected here and become review_failed (the same command can be run again).
const ReviewerFindingSchema = v.object({
	severity: v.picklist(FINDING_SEVERITIES),
	scope: v.picklist(FINDING_SCOPES),
	title: v.pipe(v.string(), v.minLength(1)),
	file: v.pipe(v.string(), v.minLength(1)),
	line_start: LineNumberSchema,
	line_end: LineNumberSchema,
	body: v.pipe(v.string(), v.minLength(1)),
	recommendation: v.string(),
	evidence: v.picklist(EVIDENCE_KINDS),
});

/**
 * Final response of each reviewer (its shape is specified with `--output-schema` for Codex and `--json-schema` for
 * agy)
 */
export const ReviewerOutputSchema = v.object({
	verdict: v.picklist(REVIEW_VERDICTS),
	summary: v.string(),
	findings: v.array(ReviewerFindingSchema),
	tests_run: v.array(v.string()),
	unverified: v.array(v.string()),
});
export type ReviewerOutput = v.InferOutput<typeof ReviewerOutputSchema>;

/**
 * One reviewer's result for one round (`<round>.<reviewer>.output.json`). When the same round is redone, results
 * that succeeded with the same tree, model and effort are reused, and only the reviewers that failed are run.
 */
export const ReviewerRunSchema = v.object({
	reviewer: v.picklist(REVIEWER_IDS),
	tree: ObjectNameSchema,
	previousTree: v.nullable(ObjectNameSchema),
	model: v.nullable(v.string()),
	effort: v.nullable(v.string()),
	reviewedAt: v.pipe(v.string(), v.isoTimestamp()),
	elapsedSeconds: v.pipe(v.number(), v.minValue(0)),
	output: ReviewerOutputSchema,
});
export type ReviewerRun = v.InferOutput<typeof ReviewerRunSchema>;

export const FINDING_ID_PATTERN = /^R\d+-\d+$/;

export const ReviewFindingSchema = v.object({
	id: v.pipe(v.string(), v.regex(FINDING_ID_PATTERN)),
	/**
	 * Reviewer that reported the finding. Results from when Codex was the only reviewer lack it, so they count as
	 * codex
	 */
	reviewer: v.optional(v.picklist(REVIEWER_IDS), 'codex'),
	...ReviewerFindingSchema.entries,
});
export type ReviewFinding = v.InferOutput<typeof ReviewFindingSchema>;

/** Verdict and summary per reviewer */
export const ReviewerSummarySchema = v.object({
	reviewer: v.picklist(REVIEWER_IDS),
	model: v.nullable(v.string()),
	effort: v.nullable(v.string()),
	verdict: v.picklist(REVIEW_VERDICTS),
	summary: v.string(),
	testsRun: v.array(v.string()),
	unverified: v.array(v.string()),
	findingCount: v.pipe(v.number(), v.integer(), v.minValue(0)),
});
export type ReviewerSummary = v.InferOutput<typeof ReviewerSummarySchema>;

/**
 * Shape of `.tmp/review-loop/<run>/<round>.result.json` (the findings of all reviewers merged).
 * Results from when Codex was the only reviewer have no `reviews` (only the findings are read, so it is treated as
 * empty).
 */
export const ReviewResultSchema = v.object({
	runId: v.string(),
	round: v.pipe(v.number(), v.integer(), v.minValue(1)),
	tree: ObjectNameSchema,
	previousTree: v.nullable(ObjectNameSchema),
	reviewedAt: v.pipe(v.string(), v.isoTimestamp()),
	/** needs_attention if even one reviewer says needs_attention */
	verdict: v.picklist(REVIEW_VERDICTS),
	findings: v.array(ReviewFindingSchema),
	reviews: v.optional(v.array(ReviewerSummarySchema), []),
});
export type ReviewResult = v.InferOutput<typeof ReviewResultSchema>;

export type ReviewResultMeta = Pick<
	ReviewResult,
	'runId' | 'round' | 'tree' | 'previousTree' | 'reviewedAt'
>;

export const buildFindingId = (round: number, index: number): string =>
	`R${round}-${index}`;

/**
 * Merges the reviewers' results into one list in the order given (the order of reviewers in the settings) and
 * numbers them consecutively
 */
export const mergeReviewerRuns = (
	runs: readonly ReviewerRun[],
	meta: ReviewResultMeta,
): ReviewResult => {
	const findings = runs.flatMap((run) =>
		run.output.findings.map((finding) => ({
			reviewer: run.reviewer,
			...finding,
		})),
	);
	return {
		...meta,
		verdict: runs.some((run) => run.output.verdict === 'needs_attention')
			? 'needs_attention'
			: 'approve',
		findings: findings.map((finding, index) => ({
			id: buildFindingId(meta.round, index + 1),
			...finding,
		})),
		reviews: runs.map((run) => ({
			reviewer: run.reviewer,
			model: run.model,
			effort: run.effort,
			verdict: run.output.verdict,
			summary: run.output.summary,
			testsRun: run.output.tests_run,
			unverified: run.output.unverified,
			findingCount: run.output.findings.length,
		})),
	};
};

/** Maximum difference between start lines for findings to count as "the same place" */
const SAME_PLACE_LINE_DISTANCE = 2;

/**
 * Whether two findings are on the same place. Limited to those whose line ranges overlap and whose start lines are
 * close (linking findings that point at a whole function or file by range overlap alone would mark almost every
 * finding and be useless; confirmed in an actual review on 2026-12-03).
 * Findings on line 0 (a whole file or a whole new file) are not marked.
 */
const isSamePlace = (a: ReviewFinding, b: ReviewFinding): boolean =>
	a.line_start > 0 &&
	b.line_start > 0 &&
	Math.abs(a.line_start - b.line_start) <= SAME_PLACE_LINE_DISTANCE &&
	a.line_start <= Math.max(b.line_start, b.line_end) &&
	b.line_start <= Math.max(a.line_start, a.line_end);

/** Findings by another reviewer on the same place in the same file (triage decides whether they are duplicates) */
export const findOverlappingFindings = (
	finding: ReviewFinding,
	findings: readonly ReviewFinding[],
): ReviewFinding[] =>
	findings.filter(
		(other) =>
			other.reviewer !== finding.reviewer &&
			other.file === finding.file &&
			isSamePlace(finding, other),
	);

export const countBySeverity = (
	findings: readonly ReviewFinding[],
): Record<(typeof FINDING_SEVERITIES)[number], number> => ({
	critical: findings.filter((finding) => finding.severity === 'critical')
		.length,
	important: findings.filter((finding) => finding.severity === 'important')
		.length,
	minor: findings.filter((finding) => finding.severity === 'minor').length,
});

const listOrNone = (items: readonly string[]): string[] =>
	items.length === 0 ? [t('- なし', '- none')] : items.map((item) => `- ${item}`);

const reviewerLabel = (id: ReviewerId): string => REVIEWER_LABELS[id];

/** The list that request-review writes to stdout for the LLM to triage */
export const renderReviewResult = (result: ReviewResult): string => {
	const counts = countBySeverity(result.findings);
	const multiple = result.reviews.length > 1;
	const lines: string[] = [
		t(
			`## レビュー結果（Run ${result.runId} / ラウンド ${result.round}）`,
			`## Review result (Run ${result.runId} / round ${result.round})`,
		),
		t(
			`- 判定: ${result.verdict}（所見 ${result.findings.length} 件: critical ${counts.critical} / important ${counts.important} / minor ${counts.minor}）`,
			`- Verdict: ${result.verdict} (findings ${result.findings.length}: critical ${counts.critical} / important ${counts.important} / minor ${counts.minor})`,
		),
	];
	for (const review of result.reviews) {
		lines.push(
			t(
				`- ${reviewerLabel(review.reviewer)}: ${review.verdict}（所見 ${review.findingCount} 件 / モデル ${review.model ?? '既定'} / effort ${review.effort ?? '既定'}）`,
				`- ${reviewerLabel(review.reviewer)}: ${review.verdict} (findings ${review.findingCount} / model ${review.model ?? 'default'} / effort ${review.effort ?? 'default'})`,
			),
			t(`  - 要約: ${review.summary}`, `  - Summary: ${review.summary}`),
		);
	}
	if (result.findings.length > 0) {
		lines.push('', t('### 所見', '### Findings'));
		if (multiple) {
			lines.push(
				'',
				t(
					'複数のレビュアーの所見を 1 つの一覧にしている。「同じ箇所」は別のレビュアーが同じファイルのほぼ同じ行に出した所見で、同じ問題かどうかは現物で判断する（同じ問題なら同じ判定にし、メモに相手の ID を書く）。',
					'Findings from all reviewers are in one list. "Same place" marks a finding that another reviewer reported on nearly the same lines of the same file. Check the actual code to decide whether it is the same problem (if so, give both the same disposition and put the other ID in the note).',
				),
			);
		}
		for (const finding of result.findings) {
			const overlapping = findOverlappingFindings(finding, result.findings);
			lines.push(
				'',
				t(
					`#### ${finding.id} [${finding.severity}] ${finding.title}${multiple ? `（${reviewerLabel(finding.reviewer)}）` : ''}`,
					`#### ${finding.id} [${finding.severity}] ${finding.title}${multiple ? ` (${reviewerLabel(finding.reviewer)})` : ''}`,
				),
				t(
					`- 対象: ${finding.file}:${finding.line_start}-${finding.line_end}（${SCOPE_LABELS[finding.scope]}）`,
					`- Location: ${finding.file}:${finding.line_start}-${finding.line_end} (${SCOPE_LABELS[finding.scope]})`,
				),
				t(`- 内容: ${finding.body}`, `- Details: ${finding.body}`),
				t(`- 推奨: ${finding.recommendation || 'なし'}`, `- Recommendation: ${finding.recommendation || 'none'}`),
				t(`- 根拠の出所: ${EVIDENCE_LABELS[finding.evidence]}`, `- Evidence: ${EVIDENCE_LABELS[finding.evidence]}`),
			);
			if (overlapping.length > 0) {
				lines.push(
					t(
						`- 同じ箇所: ${overlapping.map((other) => `${other.id}（${reviewerLabel(other.reviewer)}）`).join('、')}`,
						`- Same place: ${overlapping.map((other) => `${other.id} (${reviewerLabel(other.reviewer)})`).join(', ')}`,
					),
				);
			}
		}
	}
	for (const review of result.reviews) {
		const label = reviewerLabel(review.reviewer);
		lines.push(
			'',
			t(`### ${label} が実行したテスト`, `### Tests run by ${label}`),
			...listOrNone(review.testsRun),
			'',
			t(`### ${label} が確認できなかったこと`, `### What ${label} could not verify`),
			...listOrNone(review.unverified),
		);
	}
	return lines.join('\n');
};
