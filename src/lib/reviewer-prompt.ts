/**
 * Builds the review prompt passed to the reviewers (Codex, agy) from the template `src/assets/reviewer-prompt.md`.
 * The script composes the text so that the scope (everything / the diff since the previous round) and the previous
 * dispositions are inserted mechanically in each round, and the request written by the LLM stays limited to the
 * first round's "intent that cannot be read from the diff".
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
	/** The "previous snapshot" from the second round on. null in the first round */
	previousTree: string | null;
	/** Body of the request written by write-review-request */
	request: string;
	previousRound: readonly PreviousRoundEntry[];
	/**
	 * Body of the perform-code-review skill (without frontmatter). Embedded in the prompt instead of having the
	 * reviewer read a file
	 */
	reviewerGuide: string;
	/** Convention files (relative to the repository root). An empty array if there are none */
	conventionFiles: readonly string[];
	/** Language in which findings and other prose are to be written */
	language: Language;
	lintCommand: string | null;
	testCommand: string | null;
};

/** Name of the language as written in the prompt (an English template) */
const LANGUAGE_NAMES: Record<Language, string> = { ja: 'Japanese', en: 'English' };

const PLACEHOLDER_PATTERN = /\{\{([A-Z_]+)\}\}/g;

/** Replaces `{{KEY}}` with values. Fails if an unknown placeholder remains in the template */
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

/** Body of SKILL.md without the leading YAML frontmatter */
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
