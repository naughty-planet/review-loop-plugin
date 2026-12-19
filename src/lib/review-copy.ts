/**
 * レビュー用の使い捨てのコピー。読み取り専用のモードを持たないレビュアー（agy）は、利用者のリポジトリではなく
 * ここで動かす。`git clone --shared --no-checkout` で一時ディレクトリに独立したリポジトリを作り、HEAD を元の
 * リポジトリの HEAD と同じコミットに置き、レビュー対象のスナップショット（ツリー オブジェクト）を index と作業ツリーに展開する。
 *
 * - オブジェクトは元のリポジトリを alternates で読むだけなので、コピーは速く、依頼文の `git diff HEAD <ツリー>` などがそのまま通る。
 * - ブランチ・タグ・stash・設定はコピー側の独自のものなので、レビュアーが `git branch` や `git stash`、`git config` を
 *   実行しても利用者のリポジトリには届かない（`git worktree` は .git を共有するので届いてしまう。2026-12-03 実測）。
 * - 元のリポジトリを指す remote は消し、うっかり push できないようにする。
 * - 利用者の git フックは動かさない。.gitignore で無視されたファイル（node_modules など）はスナップショットに無いので、コピーにも無い
 *   （agy は設定の agy.linkPaths で、元のリポジトリから複製できる。reviewers/agy.ts）。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGitRunner, type RunGit, revParse, runGitOrThrow } from './git';

export type ReviewCopy = {
	dir: string;
	/** 一時ディレクトリを消す。失敗しても投げない（後片付けでレビューの結果を失わない） */
	remove: () => Promise<void>;
};

const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null'];

/** 一時ディレクトリの名前の接頭辞（script が途中で死んで残ったものを見分けるため） */
export const REVIEW_COPY_PREFIX = 'review-loop-copy-';

export const createReviewCopy = async (
	git: RunGit,
	repoRoot: string,
	tree: string,
): Promise<ReviewCopy> => {
	const head = await revParse(git, 'HEAD');
	const base = await mkdtemp(join(tmpdir(), REVIEW_COPY_PREFIX));
	const dir = join(base, 'repo');
	const remove = async (): Promise<void> => {
		await rm(base, { recursive: true, force: true }).catch(() => {});
	};
	try {
		await runGitOrThrow(git, [
			...NO_HOOKS,
			'clone',
			'--quiet',
			'--shared',
			'--no-checkout',
			repoRoot,
			dir,
		]);
		const copy = createGitRunner(dir);
		await runGitOrThrow(copy, ['remote', 'remove', 'origin']);
		await runGitOrThrow(copy, ['update-ref', '--no-deref', 'HEAD', head]);
		await runGitOrThrow(copy, [
			...NO_HOOKS,
			'restore',
			`--source=${tree}`,
			'--worktree',
			'--staged',
			':/',
		]);
	} catch (error) {
		await remove();
		throw error;
	}
	return { dir, remove };
};
