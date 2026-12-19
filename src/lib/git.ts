/**
 * Running git, and the tree snapshots that pin down what is reviewed in each round.
 *
 * In a temporary index, `read-tree HEAD` → `add -A` → `write-tree` records the working tree, including untracked
 * files, as a tree object. The real index (what is staged) is not touched. "Only the diff from the second round
 * on" is cut out with `git diff <previous tree> <current tree>`. Marking the boundary with the staging state was
 * rejected because new files do not appear in `git diff` and a `git add` midway erases the boundary.
 * Nothing references the tree objects, so they may disappear once git gc's grace period (two weeks by default) has
 * passed.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProcess } from './process';
import { t } from './i18n';

/**
 * Environment variables that, when inherited from the caller (a git hook, for example), would make git operate on
 * another repository or index instead of the one in cwd.
 * They are removed when operating on the repository in cwd (the same procedure as DESCRIPTION in githooks(5)).
 */
const GIT_LOCAL_ENV_VARS = new Set([
	'GIT_ALTERNATE_OBJECT_DIRECTORIES',
	'GIT_CONFIG',
	'GIT_CONFIG_PARAMETERS',
	'GIT_CONFIG_COUNT',
	'GIT_OBJECT_DIRECTORY',
	'GIT_DIR',
	'GIT_WORK_TREE',
	'GIT_IMPLICIT_WORK_TREE',
	'GIT_GRAFT_FILE',
	'GIT_INDEX_FILE',
	'GIT_NO_REPLACE_OBJECTS',
	'GIT_REPLACE_REF_BASE',
	'GIT_PREFIX',
	'GIT_SHALLOW_FILE',
	'GIT_COMMON_DIR',
]);

/** Removes GIT_LOCAL_ENV_VARS from env so that git looks for the repository from cwd */
export const withoutGitLocalEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
	Object.fromEntries(
		Object.entries(env).filter(([name]) => !GIT_LOCAL_ENV_VARS.has(name)),
	);

export type GitCommandResult = {
	exitCode: number;
	stdout: string;
	stderr: string;
};
export type RunGit = (
	args: readonly string[],
	env?: Record<string, string>,
) => Promise<GitCommandResult>;

/**
 * Runs git on the repository in cwd. Drops the caller's GIT_DIR and the like, then layers the env given for each
 * call
 */
export const createGitRunner =
	(cwd: string, baseEnv: Record<string, string> = {}): RunGit =>
	async (args, env = {}) => {
		const result = await runProcess('git', args, {
			cwd,
			env: { ...withoutGitLocalEnv(process.env), ...baseEnv, ...env },
		});
		// Treat termination by a signal as a failure
		return {
			exitCode: result.exitCode ?? 1,
			stdout: result.stdout,
			stderr: result.stderr,
		};
	};

export const runGitOrThrow = async (
	git: RunGit,
	args: readonly string[],
	env?: Record<string, string>,
): Promise<string> => {
	const result = await git(args, env);
	if (result.exitCode !== 0) {
		throw new Error(
			t(
				`git ${args.join(' ')} が失敗しました（exit ${result.exitCode}）: ${result.stderr.trim()}`,
				`git ${args.join(' ')} failed (exit ${result.exitCode}): ${result.stderr.trim()}`,
			),
		);
	}
	return result.stdout;
};

/** Root of the working tree containing cwd, or null outside a git repository */
export const findRepoRoot = async (cwd: string): Promise<string | null> => {
	try {
		const result = await createGitRunner(cwd)(['rev-parse', '--show-toplevel']);
		return result.exitCode === 0 ? result.stdout.trim() : null;
	} catch {
		// git cannot be started, for example because cwd does not exist
		return null;
	}
};

/** Returns the tree object name of the working tree (including untracked files; .gitignore is respected) */
export const snapshotWorkingTree = async (git: RunGit): Promise<string> => {
	const dir = await mkdtemp(join(tmpdir(), 'review-loop-index-'));
	const env = { GIT_INDEX_FILE: join(dir, 'index') };
	try {
		await runGitOrThrow(git, ['read-tree', 'HEAD'], env);
		await runGitOrThrow(git, ['add', '-A'], env);
		return (await runGitOrThrow(git, ['write-tree'], env)).trim();
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
};

export const hasDiff = async (
	git: RunGit,
	from: string,
	to: string,
): Promise<boolean> => {
	const result = await git(['diff', '--quiet', from, to]);
	if (result.exitCode === 0) return false;
	if (result.exitCode === 1) return true;
	throw new Error(
		t(
			`git diff --quiet ${from} ${to} が失敗しました（exit ${result.exitCode}）: ${result.stderr.trim()}`,
			`git diff --quiet ${from} ${to} failed (exit ${result.exitCode}): ${result.stderr.trim()}`,
		),
	);
};

export const getDiffStat = async (
	git: RunGit,
	from: string,
	to: string,
): Promise<string> =>
	(await runGitOrThrow(git, ['diff', '--stat', from, to])).trimEnd();

export const revParse = async (git: RunGit, ref: string): Promise<string> =>
	(await runGitOrThrow(git, ['rev-parse', '--verify', ref])).trim();

export const getStatusShort = async (git: RunGit): Promise<string> =>
	(
		await runGitOrThrow(git, ['status', '--short', '--untracked-files=all'])
	).trimEnd();

/** Paths changed between from and to (relative to the repository root). -z returns non-ASCII paths without quoting */
export const listChangedPaths = async (
	git: RunGit,
	from: string,
	to: string,
): Promise<string[]> =>
	(
		await runGitOrThrow(git, [
			'diff',
			'--name-only',
			'--no-renames',
			'-z',
			from,
			to,
		])
	)
		.split('\0')
		.filter((path) => path !== '');

/**
 * Turns the contents of the real index into a tree object (compared with the reviewed tree right before
 * committing)
 */
export const writeIndexTree = async (git: RunGit): Promise<string> =>
	(await runGitOrThrow(git, ['write-tree'])).trim();

/**
 * Contents of a file in the tree, or null if the path is not there (git exits with 128 and "Not a valid object
 * name")
 */
export const readTreeFile = async (
	git: RunGit,
	tree: string,
	path: string,
): Promise<string | null> => {
	const result = await git(['cat-file', 'blob', `${tree}:${path}`]);
	if (result.exitCode === 0) return result.stdout;
	if (result.exitCode === 128) return null;
	throw new Error(
		t(
			`git cat-file blob ${tree}:${path} が失敗しました（exit ${result.exitCode}）: ${result.stderr.trim()}`,
			`git cat-file blob ${tree}:${path} failed (exit ${result.exitCode}): ${result.stderr.trim()}`,
		),
	);
};

/** Whether a path is ignored by .gitignore (used to check that working files do not get into snapshots and commits) */
export const isIgnored = async (git: RunGit, path: string): Promise<boolean> => {
	const result = await git(['check-ignore', '-q', '--no-index', path]);
	if (result.exitCode === 0) return true;
	if (result.exitCode === 1) return false;
	throw new Error(
		t(
			`git check-ignore ${path} が失敗しました（exit ${result.exitCode}）: ${result.stderr.trim()}`,
			`git check-ignore ${path} failed (exit ${result.exitCode}): ${result.stderr.trim()}`,
		),
	);
};
