import { describe, expect, test } from 'bun:test';
import {
	addAgyAllowRules,
	checkReviewRequest,
	isReusableRun,
	isStaleReviewing,
	resolveRoundReviewers,
	REVIEWABLE_PHASES,
} from './request-review';
import type { ReviewerRun } from '../lib/review-result';
import type { RunPhase, RunState } from '../lib/state';
import { makeRunState } from '../test-support/fixtures';

const now = new Date('2026-10-16T10:00:00Z');

const makeState = (overrides: Partial<RunState> = {}): RunState =>
	makeRunState({
		startedAt: '2026-10-16T09:00:00.000Z',
		updatedAt: '2026-10-16T09:50:00.000Z',
		phase: 'reviewing',
		...overrides,
	});

describe('REVIEWABLE_PHASES', () => {
	test('a new review is possible from ready to finish and awaiting confirmation, as well as while implementing, addressing and after a failure', () => {
		const expected: RunPhase[] = [
			'implementing',
			'fixing',
			'review_failed',
			'ready_to_finish',
			'awaiting_confirmation',
		];
		expect([...REVIEWABLE_PHASES].sort()).toEqual(expected.sort());
	});
});

describe('isStaleReviewing', () => {
	const dead = () => false;
	const alive = () => true;

	test('counts as interrupted only when still reviewing after the saved time limit', () => {
		expect(isStaleReviewing(makeState(), now, dead)).toBe(false);
		expect(
			isStaleReviewing(
				makeState({ updatedAt: '2026-10-16T09:29:59.000Z' }),
				now,
				dead,
			),
		).toBe(true);
		// The time limit is judged by the value in state (a Run extended to 60 minutes by a CLI override waits 60 minutes)
		expect(
			isStaleReviewing(
				makeState({
					updatedAt: '2026-10-16T09:29:59.000Z',
					config: { ...makeState().config, timeoutMinutes: 60 },
				}),
				now,
				dead,
			),
		).toBe(false);
		expect(
			isStaleReviewing(
				makeState({ phase: 'triaging', updatedAt: '2026-10-16T09:00:00.000Z' }),
				now,
				dead,
			),
		).toBe(false);
	});

	test('waits past the time limit while any of the recorded pids is alive', () => {
		const overdue = makeState({
			updatedAt: '2026-10-16T09:00:00.000Z',
			reviewPids: { codex: 12345, agy: 23456 },
		});
		expect(isStaleReviewing(overdue, now, alive)).toBe(false);
		expect(isStaleReviewing(overdue, now, (pid) => pid === 23456)).toBe(false);
		expect(isStaleReviewing(overdue, now, dead)).toBe(true);
	});
});

describe('checkReviewRequest', () => {
	const dead = () => false;
	const alive = () => true;

	test('requests the next round while addressing', () => {
		expect(
			checkReviewRequest({
				state: makeState({ phase: 'fixing', round: 1 }),
				now,
				extendedMaxRounds: undefined,
			}),
		).toMatchObject({ ok: true, round: 2, staleReviewing: false });
	});

	test('a Run that reached the round limit resumes only when --max-rounds raises the limit', () => {
		const reached = makeState({ phase: 'max_rounds', round: 5 });
		expect(
			checkReviewRequest({ state: reached, now, extendedMaxRounds: undefined }),
		).toEqual({
			ok: false,
			message: expect.stringContaining(
				'依頼者が続行を選んだときだけ --max-rounds <n> で上限を増やして再開できます',
			),
		});
		const resumed = checkReviewRequest({
			state: reached,
			now,
			extendedMaxRounds: 6,
		});
		expect(resumed).toMatchObject({ ok: true, round: 6 });
		expect(resumed.ok && resumed.state.config.maxRounds).toBe(6);
		expect(
			checkReviewRequest({ state: reached, now, extendedMaxRounds: 5 }),
		).toEqual({
			ok: false,
			message: '--max-rounds は現在のラウンド 5 より大きい値にしてください: 5',
		});
	});

	test('a new review from ready to finish does not request a round beyond the limit either', () => {
		expect(
			checkReviewRequest({
				state: makeState({ phase: 'ready_to_finish', round: 5 }),
				now,
				extendedMaxRounds: undefined,
			}),
		).toEqual({
			ok: false,
			message:
				'最大ラウンド数 5 に達しています。残った所見と対応を依頼者に報告してください',
		});
	});

	test('a Run under review redoes the same round only when the time limit has passed and the reviewers have ended too', () => {
		const running = makeState({ round: 1, reviewPids: { codex: 12345 } });
		expect(
			checkReviewRequest({
				state: running,
				now,
				extendedMaxRounds: undefined,
				processAlive: alive,
			}),
		).toEqual({
			ok: false,
			message: expect.stringContaining('はレビューを実行中です'),
		});
		const overdue = { ...running, updatedAt: '2026-10-16T09:00:00.000Z' };
		// Even past the time limit, it is not started twice while a reviewer is running
		expect(
			checkReviewRequest({
				state: overdue,
				now,
				extendedMaxRounds: undefined,
				processAlive: alive,
			}),
		).toEqual({
			ok: false,
			message: expect.stringContaining('codex の pid 12345 が動いています'),
		});
		expect(
			checkReviewRequest({
				state: overdue,
				now,
				extendedMaxRounds: undefined,
				processAlive: dead,
			}),
		).toMatchObject({ ok: true, round: 2, staleReviewing: true });
	});
});

describe('resolveRoundReviewers', () => {
	test('keeps the order of the settings and leaves out reviewers given with --skip-reviewer', () => {
		expect(resolveRoundReviewers(['codex', 'agy'], [])).toEqual(['codex', 'agy']);
		expect(resolveRoundReviewers(['codex', 'agy'], ['agy'])).toEqual(['codex']);
	});

	test('rejects skipping a reviewer that is not in this Run and skipping all of them', () => {
		expect(() => resolveRoundReviewers(['codex'], ['agy'])).toThrow(
			'この Run のレビュアー（codex）でないもの',
		);
		expect(() => resolveRoundReviewers(['codex', 'agy'], ['codex', 'agy'])).toThrow(
			'全員外すことはできません',
		);
	});
});

describe('addAgyAllowRules', () => {
	const withAgy = (allowRules: string[]) =>
		makeState({
			config: {
				...makeState().config,
				reviewers: ['codex', 'agy'],
				agy: { ...makeState().config.agy, readPaths: ['~/.local/bin'], allowRules },
			},
		});

	test('adds to agy.allowRules of the Run without duplicates, and returns state as is when nothing is given', () => {
		const state = withAgy(['mcp(supabase/*)']);
		expect(addAgyAllowRules(state, undefined)).toBe(state);
		const added = addAgyAllowRules(state, ['mcp(fmp/quote)', 'mcp(supabase/*)']);
		expect(added.config.agy).toEqual({
			...state.config.agy,
			allowRules: ['mcp(supabase/*)', 'mcp(fmp/quote)'],
		});
		// The original state is not modified
		expect(state.config.agy.allowRules).toEqual(['mcp(supabase/*)']);
	});

	test('rejects it in a Run where agy is not a reviewer', () => {
		expect(() => addAgyAllowRules(makeState(), ['mcp(fmp/quote)'])).toThrow(
			'--agy-allow-rule は agy がレビュアーの Run でだけ使えます（この Run のレビュアー: codex）',
		);
	});
});

describe('isReusableRun', () => {
	const run: ReviewerRun = {
		reviewer: 'codex',
		tree: 'b'.repeat(40),
		previousTree: null,
		model: null,
		effort: 'high',
		reviewedAt: '2026-10-16T10:00:00.000Z',
		elapsedSeconds: 1,
		output: { verdict: 'approve', summary: '', findings: [], tests_run: [], unverified: [] },
	};
	const expected = {
		reviewer: run.reviewer,
		tree: run.tree,
		previousTree: run.previousTree,
		model: run.model,
		effort: run.effort,
	};

	test('reuses only with the same reviewer, tree, scope, model and effort', () => {
		expect(isReusableRun(run, expected)).toBe(true);
		expect(isReusableRun(run, { ...expected, tree: 'c'.repeat(40) })).toBe(false);
		expect(isReusableRun(run, { ...expected, previousTree: 'a'.repeat(40) })).toBe(false);
		expect(isReusableRun(run, { ...expected, effort: 'low' })).toBe(false);
		expect(isReusableRun(run, { ...expected, model: 'gpt-5.5' })).toBe(false);
		expect(isReusableRun(run, { ...expected, reviewer: 'agy' })).toBe(false);
	});
});
