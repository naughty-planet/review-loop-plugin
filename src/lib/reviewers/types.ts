/**
 * Shape shared by the reviewers (Codex, agy). request-review builds the prompt once, passes the same prompt to
 * every enabled reviewer and runs them in parallel. Each reviewer starts its CLI and returns either the final
 * response in the shape of ReviewerOutputSchema or the reason it failed (it does not throw, so that one reviewer's
 * failure does not lose the others' results). request-review writes all the logs.
 */
import type { AgyConfig, ReviewerId } from '../config';
import type { ProcessResult } from '../process';
import type { RunGit } from '../git';
import type { ReviewerOutput } from '../review-result';

export type ReviewerInvocation = {
	repoRoot: string;
	git: RunGit;
	/** Snapshot under review */
	tree: string;
	prompt: string;
	/** Display path of the file holding the prompt (so that the full prompt need not go in the log) */
	promptDisplayPath: string;
	/** File with the JSON schema of the final response */
	schemaPath: string;
	/** Prefix of the files this reviewer may use in the Run's working directory (`<run dir>/<round>.<reviewer>`) */
	filePrefix: string;
	model: string | null;
	effort: string | null;
	timeoutMinutes: number;
	/**
	 * What a reviewer running in a review copy (agy) is allowed for that run only: the locations shown to the sandbox
	 * (agy.readPaths and agy.linkPaths in the settings) and the MCP allow rules (agy.allowRules)
	 */
	agy: Pick<AgyConfig, 'readPaths' | 'linkPaths' | 'allowRules'>;
	/** Receives the pid right after startup (recorded in the state file) */
	onSpawn: (pid: number) => Promise<void>;
};

export type ReviewerAttempt = {
	/** Command line written at the top of the log (without the full prompt) */
	commandLine: string;
	/** null when it could not be started */
	process: ProcessResult | null;
	/** Extra notes for the log (denied operations and so on) */
	notes: string[];
	outcome:
		| { ok: true; output: ReviewerOutput }
		| { ok: false; message: string };
};

export type Reviewer = {
	id: ReviewerId;
	run: (invocation: ReviewerInvocation) => Promise<ReviewerAttempt>;
};
