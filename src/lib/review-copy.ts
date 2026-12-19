/**
 * Throwaway copy for reviews. A reviewer without a read-only mode (agy) runs here instead of in the user's
 * repository.
 * `git clone --shared --no-checkout` creates an independent repository in a temporary directory, HEAD is set to
 * the same commit as the original repository's HEAD, and the snapshot under review (a tree object) is expanded
 * into the index and the working tree.
 *
 * - Objects are only read from the original repository through alternates, so copying is fast, and
 *   `git diff HEAD <tree>` and similar commands in the prompt work as they are.
 * - Branches, tags, stashes and configuration belong to the copy, so `git branch`, `git stash` or `git config` run
 *   by a reviewer does not reach the user's repository (`git worktree` shares .git, so there they would; measured
 *   on 2026-12-03).
 * - The remote pointing to the original repository is removed so that nothing is pushed by accident.
 * - The user's git hooks do not run. Files ignored by .gitignore (node_modules and so on) are not in the snapshot
 *   and therefore not in the copy (for agy, the agy.linkPaths setting can replicate them from the original
 *   repository; see reviewers/agy.ts).
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGitRunner, type RunGit, revParse, runGitOrThrow } from './git';

export type ReviewCopy = {
	dir: string;
	/** Removes the temporary directory. Does not throw on failure (cleanup must not lose the review result) */
	remove: () => Promise<void>;
};

const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null'];

/** Prefix of the temporary directory name (to recognise leftovers from a script that died midway) */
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
