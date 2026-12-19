import { DEFAULT_CONFIG } from '../lib/config';
import type { RunState } from '../lib/state';

/** Run state for tests. Each test overrides only the fields that matter to it */
export const makeRunState = (overrides: Partial<RunState> = {}): RunState => ({
	runId: '2026-10-16.183005',
	task: 'テスト',
	startedAt: '2026-10-16T09:30:05.000Z',
	updatedAt: '2026-10-16T09:30:05.000Z',
	baseCommit: 'a'.repeat(40),
	phase: 'implementing',
	round: 0,
	snapshots: {},
	config: DEFAULT_CONFIG,
	paused: false,
	sessionId: null,
	reviewPids: {},
	commitSha: null,
	lastError: null,
	...overrides,
});

/**
 * Creates a temporary repository using git that reads no settings files, so that the developer machine's global
 * settings (signing, hooks) have no effect
 */
export const TEST_GIT_ENV = {
	GIT_CONFIG_GLOBAL: '/dev/null',
	GIT_CONFIG_SYSTEM: '/dev/null',
	GIT_AUTHOR_NAME: 'test',
	GIT_AUTHOR_EMAIL: 'test@example.com',
	GIT_COMMITTER_NAME: 'test',
	GIT_COMMITTER_EMAIL: 'test@example.com',
};
