/**
 * Runs the Codex CLI (`codex exec`). `codex review` did not accept a target together with custom instructions and
 * did not follow output format instructions either (measured on 2026-10-16), so `codex exec` is used with
 * `--output-schema` to fix the shape of the final response. The prompt is passed on stdin (`-`) to avoid the
 * argument length limit.
 * Reviews always use `-s read-only`, whatever sandbox_mode is in the user's `~/.codex/config.toml`. `--ephemeral`
 * keeps the session from being saved, so it does not show up in the Codex app's list.
 */
import { readTextIfExists } from '../fs';
import { type ProcessResult, runProcess } from '../process';
import { ReviewerOutputSchema } from '../review-result';
import { errorMessage, parseJsonWith } from '../util';
import type { Reviewer } from './types';
import { t } from '../i18n';

export type CodexExecArgsInput = {
	repoRoot: string;
	model: string | null;
	reasoningEffort: string | null;
	schemaPath: string;
	outputPath: string;
};

export const buildCodexExecArgs = (input: CodexExecArgsInput): string[] => [
	'exec',
	'--ephemeral',
	'-s',
	'read-only',
	'-C',
	input.repoRoot,
	...(input.model === null ? [] : ['-m', input.model]),
	...(input.reasoningEffort === null
		? []
		: ['-c', `model_reasoning_effort="${input.reasoningEffort}"`]),
	'--output-schema',
	input.schemaPath,
	'-o',
	input.outputPath,
	'-',
];

export type CodexExecOptions = {
	cwd: string;
	timeoutMs: number;
	/**
	 * Receives the pid right after startup (recorded in the state file and used to check whether it is alive on a
	 * rerun). If it fails, the child process is stopped
	 */
	onSpawn?: (pid: number) => Promise<void>;
};

/** Rejects if startup fails, for example because `codex` is not found */
export const runCodexExec = (
	args: readonly string[],
	prompt: string,
	options: CodexExecOptions,
): Promise<ProcessResult> =>
	runProcess('codex', args, {
		cwd: options.cwd,
		input: prompt,
		timeoutMs: options.timeoutMs,
		onSpawn: options.onSpawn,
	});

/** The Codex reviewer. Runs in the user's working tree inside a read-only sandbox */
export const codexReviewer: Reviewer = {
	id: 'codex',
	run: async (invocation) => {
		const outputPath = `${invocation.filePrefix}.raw.json`;
		const args = buildCodexExecArgs({
			repoRoot: invocation.repoRoot,
			model: invocation.model,
			reasoningEffort: invocation.effort,
			schemaPath: invocation.schemaPath,
			outputPath,
		});
		const commandLine = `codex ${args.join(' ')} < ${invocation.promptDisplayPath}`;
		let run: ProcessResult;
		try {
			run = await runCodexExec(args, invocation.prompt, {
				cwd: invocation.repoRoot,
				timeoutMs: invocation.timeoutMinutes * 60_000,
				onSpawn: invocation.onSpawn,
			});
		} catch (error) {
			return {
				commandLine,
				process: null,
				notes: [],
				outcome: {
					ok: false,
					message: t(`codex を起動できません: ${errorMessage(error)}`, `Cannot start codex: ${errorMessage(error)}`),
				},
			};
		}
		const failed = (message: string) => ({
			commandLine,
			process: run,
			notes: [],
			outcome: { ok: false as const, message },
		});
		if (run.timedOut) {
			return failed(
				t(
					`Codex のレビューを ${invocation.timeoutMinutes} 分で打ち切りました`,
					`The Codex review timed out after ${invocation.timeoutMinutes} min`,
				),
			);
		}
		if (run.exitCode !== 0) {
			return failed(t(`codex exec が失敗しました（exit ${run.exitCode}）`, `codex exec failed (exit ${run.exitCode})`));
		}
		const text = await readTextIfExists(outputPath);
		if (text === null) {
			return failed(t('Codex の最終応答ファイルがありません', "Codex's final response file is missing"));
		}
		try {
			return {
				commandLine,
				process: run,
				notes: [],
				outcome: {
					ok: true,
					output: parseJsonWith(ReviewerOutputSchema, text, t('Codex の最終応答', "Codex's final response")),
				},
			};
		} catch (error) {
			return failed(errorMessage(error));
		}
	},
};
