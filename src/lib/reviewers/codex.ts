/**
 * Codex CLI（`codex exec`）の起動。`codex review` は対象の指定とカスタム指示を同時に受け付けず、
 * 出力形式の指示にも従わなかった（2026-10-16 実測）ので、`codex exec` に `--output-schema` で
 * 最終応答の形を固定させる。プロンプトは引数の長さ制限を避けて stdin（`-`）で渡す。
 * 利用者の `~/.codex/config.toml` の sandbox_mode に関係なく、レビューでは必ず
 * `-s read-only` を付ける。`--ephemeral` でセッションを保存せず、Codex アプリの一覧に残さない。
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
	/** 起動直後に pid を受け取る（状態ファイルに記録して、再実行時の生存確認に使う）。失敗したら子プロセスを止める */
	onSpawn?: (pid: number) => Promise<void>;
};

/** `codex` が見つからないなど起動に失敗したら reject する */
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

/** Codex のレビュアー。利用者の作業ツリーで読み取り専用のサンドボックスに入れて動かす */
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
