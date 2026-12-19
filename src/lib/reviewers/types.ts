/**
 * レビュアー（Codex・agy）の共通の形。request-review は依頼文を 1 回だけ組み立て、有効なレビュアーに同じ依頼文を渡して
 * 並列に動かす。各レビュアーは CLI を起動し、最終応答を ReviewerOutputSchema の形で返すか、失敗の理由を返す
 * （投げない。1 人の失敗で他のレビュアーの結果を失わないため）。ログは request-review がまとめて書く。
 */
import type { AgyConfig, ReviewerId } from '../config';
import type { ProcessResult } from '../process';
import type { RunGit } from '../git';
import type { ReviewerOutput } from '../review-result';

export type ReviewerInvocation = {
	repoRoot: string;
	git: RunGit;
	/** レビュー対象のスナップショット */
	tree: string;
	prompt: string;
	/** 依頼文を保存したファイルの表示用パス（ログに依頼文の全文を載せない代わり） */
	promptDisplayPath: string;
	/** 最終応答の JSON スキーマのファイル */
	schemaPath: string;
	/** Run の作業用ディレクトリの中で、このレビュアーが使ってよいファイルの接頭辞（`<run dir>/<round>.<reviewer>`） */
	filePrefix: string;
	model: string | null;
	effort: string | null;
	timeoutMinutes: number;
	/**
	 * レビュー用のコピーで動くレビュアー（agy）に、その回だけ許可するもの。サンドボックスに見せる場所（設定の agy.readPaths・agy.linkPaths）と、
	 * MCP の許可ルール（agy.allowRules）
	 */
	agy: Pick<AgyConfig, 'readPaths' | 'linkPaths' | 'allowRules'>;
	/** 起動直後に pid を受け取る（状態ファイルに記録する） */
	onSpawn: (pid: number) => Promise<void>;
};

export type ReviewerAttempt = {
	/** ログの先頭に書くコマンド行（依頼文の全文は含めない） */
	commandLine: string;
	/** 起動できなかったときは null */
	process: ProcessResult | null;
	/** ログに添える補足（拒否された操作など） */
	notes: string[];
	outcome:
		| { ok: true; output: ReviewerOutput }
		| { ok: false; message: string };
};

export type Reviewer = {
	id: ReviewerId;
	run: (invocation: ReviewerInvocation) => Promise<ReviewerAttempt>;
};
