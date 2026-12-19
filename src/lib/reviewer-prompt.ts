/**
 * レビュアー（Codex・agy）に渡すレビュー依頼文を `src/assets/reviewer-prompt.md` の雛形から組み立てる。
 * 文面を script が組むのは、ラウンドごとに範囲（全体 / 前回からの差分）と前回の対応表を
 * 機械的に差し込み、LLM が書く依頼書は 1 回目の「diff から読めない意図」だけに保つため。
 */
import type { Disposition } from './dispositions';
import { DISPOSITION_LABELS } from './dispositions';
import { REVIEWER_LABELS } from './config';
import { type Language, t } from './i18n';
import type { ReviewFinding } from './review-result';

export type PreviousRoundEntry = {
	finding: ReviewFinding;
	disposition: Disposition;
	note: string;
};

export type ReviewerPromptInput = {
	runId: string;
	round: number;
	tree: string;
	/** 2 回目以降の「前回のスナップショット」。1 回目は null */
	previousTree: string | null;
	/** write-review-request が書いた依頼書の本文 */
	request: string;
	previousRound: readonly PreviousRoundEntry[];
	/** perform-code-review スキルの本文（frontmatter を除く）。レビュアーにファイルを読ませず、プロンプトに埋め込む */
	reviewerGuide: string;
	/** 規約ファイル（リポジトリルートからの相対）。無ければ空配列 */
	conventionFiles: readonly string[];
	/** 所見などの文章を書かせる言語 */
	language: Language;
	lintCommand: string | null;
	testCommand: string | null;
};

/** 依頼文（英語の雛形）に書く言語の名前 */
const LANGUAGE_NAMES: Record<Language, string> = { ja: 'Japanese', en: 'English' };

const PLACEHOLDER_PATTERN = /\{\{([A-Z_]+)\}\}/g;

/** `{{KEY}}` を values で置き換える。雛形に未知の差し込み先が残っていれば失敗させる */
export const interpolateTemplate = (
	template: string,
	values: Record<string, string>,
): string =>
	template.replace(PLACEHOLDER_PATTERN, (placeholder, key: string) => {
		const value = values[key];
		if (value === undefined) {
			throw new Error(t(
					`雛形の差し込み先に値がありません: ${placeholder}`,
					`The template has a placeholder with no value: ${placeholder}`,
				));
		}
		return value;
	});

export const renderScopeSection = (
	input: Pick<ReviewerPromptInput, 'round' | 'tree' | 'previousTree'>,
): string => {
	if (input.previousTree === null) {
		return [
			'First review. The target is every change in the working tree (including untracked files).',
			`- List of changed files: \`git diff --stat HEAD ${input.tree}\``,
			`- Changes: \`git diff HEAD ${input.tree}\``,
			`Tree \`${input.tree}\` is a snapshot of the working tree at the time of this request and is identical to the current working tree. You may read the files directly.`,
		].join('\n');
	}
	return [
		`Review round ${input.round}. Look at the fixes made in response to the previous findings (the diff only).`,
		`- Diff for this round: \`git diff ${input.previousTree} ${input.tree}\` (from the snapshot at the previous review to now)`,
		`- All changes (for context): \`git diff HEAD ${input.tree}\``,
		'Limit findings in this round to this diff and to what the diff broke. Raise a previously rejected finding again only if you have evidence that refutes the reason for rejecting it. For findings marked "addressed (fixed)" in the previous round, check that the diff really fixes them, and raise them again if it does not.',
	].join('\n');
};

export const renderProjectSection = (
	input: Pick<
		ReviewerPromptInput,
		'conventionFiles' | 'lintCommand' | 'testCommand'
	>,
): string => {
	const lines =
		input.conventionFiles.length === 0
			? [
					'- No convention files (such as AGENTS.md or CLAUDE.md) were found. Treat the style of the existing code as the conventions.',
				]
			: [
					`- Convention files: ${input.conventionFiles.map((path) => `\`${path}\``).join(', ')}. Read them first and judge against them (also read the documents they refer to as needed).`,
				];
	lines.push(
		`- lint: ${input.lintCommand === null ? 'not specified (follow the convention files if they say)' : `\`${input.lintCommand}\``}`,
		`- Tests: ${input.testCommand === null ? 'not specified (follow the convention files if they say)' : `\`${input.testCommand}\``}`,
	);
	return lines.join('\n');
};

/** SKILL.md の先頭の YAML frontmatter を除いた本文 */
export const stripFrontmatter = (markdown: string): string =>
	markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim();

export const renderPreviousRoundSection = (
	entries: readonly PreviousRoundEntry[],
): string => {
	if (entries.length === 0) {
		return 'There were no findings in the previous round.';
	}
	return entries
		.map(({ finding, disposition, note }) => {
			const location = `${finding.file}:${finding.line_start}-${finding.line_end}`;
			const noteText = note.trim() === '' ? '' : `: ${note.trim()}`;
			return `- ${finding.id} [${finding.severity}] ${finding.title} (${location} / reported by ${REVIEWER_LABELS[finding.reviewer]}) → ${DISPOSITION_LABELS[disposition]}${noteText}`;
		})
		.join('\n');
};

export const buildReviewerPrompt = (
	template: string,
	input: ReviewerPromptInput,
): string =>
	interpolateTemplate(template, {
		RUN_ID: input.runId,
		ROUND: String(input.round),
		LANGUAGE: LANGUAGE_NAMES[input.language],
		REVIEWER_GUIDE: input.reviewerGuide.trim(),
		PROJECT: renderProjectSection(input),
		SCOPE: renderScopeSection(input),
		REQUEST: input.request.trim(),
		PREVIOUS:
			input.previousTree === null
				? 'None, because this is the first round.'
				: renderPreviousRoundSection(input.previousRound),
	});
