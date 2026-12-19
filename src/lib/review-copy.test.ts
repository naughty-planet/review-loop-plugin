import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGitRunner, runGitOrThrow, snapshotWorkingTree } from './git';
import { createReviewCopy } from './review-copy';
import { TEST_GIT_ENV } from '../test-support/fixtures';

describe('createReviewCopy', () => {
	let repo: string;
	const git = () => createGitRunner(repo, TEST_GIT_ENV);

	beforeAll(async () => {
		repo = await mkdtemp(join(tmpdir(), 'review-loop-copy-test-'));
		await runGitOrThrow(git(), ['init', '-q', '-b', 'main']);
		await writeFile(join(repo, 'a.txt'), 'a\n');
		await writeFile(join(repo, 'gone.txt'), 'gone\n');
		await runGitOrThrow(git(), ['add', '-A']);
		await runGitOrThrow(git(), ['commit', '-q', '-m', 'init']);
	});

	afterAll(async () => {
		await rm(repo, { recursive: true, force: true });
	});

	test('expands the snapshot (changes, additions, deletions), keeps edits and git operations in the copy away from the original repository, and disappears on cleanup', async () => {
		await writeFile(join(repo, 'a.txt'), 'changed\n');
		await writeFile(join(repo, 'new.txt'), 'new\n');
		await rm(join(repo, 'gone.txt'));
		const tree = await snapshotWorkingTree(git());
		const refsBefore = await runGitOrThrow(git(), ['for-each-ref']);
		const configBefore = await runGitOrThrow(git(), ['config', '--local', '--list']);

		const copy = await createReviewCopy(git(), repo, tree);
		const copyGit = createGitRunner(copy.dir, TEST_GIT_ENV);
		expect(await readFile(join(copy.dir, 'a.txt'), 'utf8')).toBe('changed\n');
		expect(await readFile(join(copy.dir, 'new.txt'), 'utf8')).toBe('new\n');
		await expect(access(join(copy.dir, 'gone.txt'))).rejects.toThrow();
		// The command in the prompt (diff from HEAD) works as is
		const diff = await runGitOrThrow(copyGit, ['diff', '--name-status', 'HEAD', tree]);
		expect(diff).toContain('D\tgone.txt');
		expect(diff).toContain('A\tnew.txt');
		expect(await runGitOrThrow(copyGit, ['remote'])).toBe('');

		// Writes a reviewer might make (files, branches, stashes, configuration)
		await writeFile(join(copy.dir, 'a.txt'), 'by reviewer\n');
		await runGitOrThrow(copyGit, ['branch', 'by-reviewer']);
		await runGitOrThrow(copyGit, ['stash', '-u']);
		await runGitOrThrow(copyGit, ['config', 'review.probe', '1']);
		expect(await snapshotWorkingTree(git())).toBe(tree);
		expect(await runGitOrThrow(git(), ['for-each-ref'])).toBe(refsBefore);
		expect(await runGitOrThrow(git(), ['config', '--local', '--list'])).toBe(configBefore);

		await copy.remove();
		await expect(access(copy.dir)).rejects.toThrow();
	});

	test('cleanup does not follow links placed in the copy and does not delete their targets (the original node_modules and so on)', async () => {
		const deps = join(repo, 'deps-outside');
		await mkdir(deps, { recursive: true });
		await writeFile(join(deps, 'keep.txt'), 'keep\n');
		const tree = await snapshotWorkingTree(git());
		const copy = await createReviewCopy(git(), repo, tree);
		await symlink(deps, join(copy.dir, 'linked'));
		await copy.remove();
		await expect(access(copy.dir)).rejects.toThrow();
		expect(await readFile(join(deps, 'keep.txt'), 'utf8')).toBe('keep\n');
		await rm(deps, { recursive: true, force: true });
	});
});
