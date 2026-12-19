/**
 * レビュー結果。`src/assets/review-result.schema.json` で各レビュアー（Codex・agy）の最終応答の形を固定し、
 * ここでは同じ形を Valibot で検証して、全レビュアーの所見を 1 つの一覧にまとめ、`R<ラウンド>-<番号>` の ID を振った
 * 保存形式にする。ID は script が振る（LLM に採番させると重複・欠番が起きる）。レビュアーをまたいだ重複は
 * script では除かず（言い回しが違う所見を機械的に同一視できない）、同じ箇所への所見に目印を付けて精査に任せる。
 * JSON スキーマとこのファイルの列挙値のずれは review-result.test.ts が突き合わせる。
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

/** 削除行への指摘や新規ファイル全体への指摘で 0 を許す */
const LineNumberSchema = v.pipe(v.number(), v.integer(), v.minValue(0));

// title・file・body の空文字の拒否と行番号の下限は、JSON スキーマ（src/assets/review-result.schema.json）には書いていない。
// 各 CLI の構造化出力が minLength などを受け付けるか確かめていないため（受け付けないと毎回のレビューが失敗する）。
// 食い違う応答はここで拒否し、review_failed（同じコマンドで再実行できる）にする。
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

/** 各レビュアーの最終応答（Codex は `--output-schema`、agy は `--json-schema` で形を指定したもの） */
export const ReviewerOutputSchema = v.object({
	verdict: v.picklist(REVIEW_VERDICTS),
	summary: v.string(),
	findings: v.array(ReviewerFindingSchema),
	tests_run: v.array(v.string()),
	unverified: v.array(v.string()),
});
export type ReviewerOutput = v.InferOutput<typeof ReviewerOutputSchema>;

/**
 * 1 人のレビュアーの、1 ラウンドの結果（`<round>.<reviewer>.output.json`）。同じラウンドをやり直すとき、
 * 同じツリー・同じモデルと effort で成功していた結果は使い回し、失敗したレビュアーだけを動かす。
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
	/** 所見を出したレビュアー。レビュアーが Codex だけだった頃の結果には無いので codex とみなす */
	reviewer: v.optional(v.picklist(REVIEWER_IDS), 'codex'),
	...ReviewerFindingSchema.entries,
});
export type ReviewFinding = v.InferOutput<typeof ReviewFindingSchema>;

/** レビュアーごとの判定と要約 */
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
 * `.tmp/review-loop/<run>/<round>.result.json` の形（全レビュアーの所見をまとめたもの）。
 * レビュアーが Codex だけだった頃の結果は `reviews` を持たない（読むのは所見だけなので空として扱う）。
 */
export const ReviewResultSchema = v.object({
	runId: v.string(),
	round: v.pipe(v.number(), v.integer(), v.minValue(1)),
	tree: ObjectNameSchema,
	previousTree: v.nullable(ObjectNameSchema),
	reviewedAt: v.pipe(v.string(), v.isoTimestamp()),
	/** 1 人でも needs_attention なら needs_attention */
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

/** レビュアーの結果を、渡された順（設定の reviewers の順）に 1 つの一覧へまとめて通し番号を振る */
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

/** 「同じ箇所」とみなす、指摘の開始行の差の上限 */
const SAME_PLACE_LINE_DISTANCE = 2;

/**
 * 同じ箇所への所見か。行の範囲が重なり、開始行も近いものに限る（関数全体やファイル全体を指す所見を
 * 範囲の重なりだけで結ぶと、ほとんどの所見に目印が付いて役に立たない。2026-12-03 の実際のレビューで確認）。
 * 0（ファイル全体・新規ファイル全体）への所見には付けない。
 */
const isSamePlace = (a: ReviewFinding, b: ReviewFinding): boolean =>
	a.line_start > 0 &&
	b.line_start > 0 &&
	Math.abs(a.line_start - b.line_start) <= SAME_PLACE_LINE_DISTANCE &&
	a.line_start <= Math.max(b.line_start, b.line_end) &&
	b.line_start <= Math.max(a.line_start, a.line_end);

/** 別のレビュアーが同じファイルの同じ箇所に出した所見（重複かどうかは精査で判断する） */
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

/** request-review が標準出力に出す、LLM が精査するための一覧 */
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
