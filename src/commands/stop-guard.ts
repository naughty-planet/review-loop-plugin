/**
 * Claude Code Stop hook (called with bun from hooks/hooks.json). When a turn is about to end while a review-loop
 * Run is midway (in a phase waiting for the LLM's work), it makes the LLM continue, giving the next step as the
 * reason. The decision lives in the pure function decideStopGuard; main only handles input and output.
 *
 * - stdin: the JSON passed by Claude Code. Looks at `.tmp/review-loop/` of the repository in `cwd` (does nothing
 *   outside a git repository). If `session_id` differs from the session that started the Run
 *   (CLAUDE_CODE_SESSION_ID), the Run belongs to another session and is not watched. If `background_tasks` has
 *   something running (while waiting for a review in the background), stopping is allowed
 * - stdout: `{"decision":"block","reason":...}` only when making it continue. Otherwise prints nothing (= stopping
 *   is allowed)
 * - Failures of the hook itself are written to stderr with exit code 0 (so that a bug in the hook does not hold
 *   the session back)
 * - Runs not updated for 24 hours are not watched (so that leftovers of old Runs do not block stopping)
 */
import * as v from 'valibot';
import { findRepoRoot } from '../lib/git';
import {
	listRunStates,
	PHASE_LABELS,
	type RunState,
	roundFileName,
	runFileDisplayPath,
	STOPPABLE_PHASES,
	workspaceFor,
} from '../lib/state';
import { errorMessage, scriptCommand } from '../lib/util';
import { setLanguage, t } from '../lib/i18n';

export const STALE_RUN_MS = 24 * 60 * 60 * 1000;

const HookInputSchema = v.looseObject({
	session_id: v.optional(v.string()),
	cwd: v.optional(v.string()),
	background_tasks: v.optional(
		v.array(v.looseObject({ status: v.optional(v.string()) })),
	),
});

export type HookContext = {
	sessionId: string | null;
	/** Working directory of the session. If absent, the cwd of the hook process is used */
	cwd: string | null;
	backgroundTaskRunning: boolean;
};

/**
 * Reads only the values needed for watching from the hook input. Unreadable input is treated as "session unknown,
 * nothing running"
 */
export const readHookContext = (input: unknown): HookContext => {
	const result = v.safeParse(HookInputSchema, input);
	if (!result.success) {
		return { sessionId: null, cwd: null, backgroundTaskRunning: false };
	}
	return {
		sessionId: result.output.session_id ?? null,
		cwd: result.output.cwd ?? null,
		backgroundTaskRunning: (result.output.background_tasks ?? []).some(
			(task) => task.status === 'running',
		),
	};
};

export type StopGuardDecision =
	| { block: false; note: string | null }
	| { block: true; reason: string };

/** Treats a Run as another session's only when the session is known for both the Run and the hook and they differ */
const belongsToSession = (state: RunState, sessionId: string | null): boolean =>
	state.sessionId === null ||
	sessionId === null ||
	state.sessionId === sessionId;

export const renderNextStep = (state: RunState): string => {
	const run = state.runId;
	switch (state.phase) {
		case 'implementing':
			return t(
				`実装とテストを終えたら、write-review-request スキルを --out ${runFileDisplayPath(run, roundFileName(1, 'request.md'))} --language ${state.config.language} で実行し、${scriptCommand('request-review')} --run ${run} をバックグラウンドで実行する`,
				`once the implementation and tests are done, run the write-review-request skill with --out ${runFileDisplayPath(run, roundFileName(1, 'request.md'))} --language ${state.config.language}, then run ${scriptCommand('request-review')} --run ${run} in the background`,
			);
		case 'reviewing':
			return t(
				`request-review の完了を待つ。失敗していれば ${runFileDisplayPath(run, roundFileName(state.round + 1, '<レビュアー>.log'))} を見て、同じコマンドで再実行するか依頼者に報告する`,
				`wait for request-review to finish. If it failed, look at ${runFileDisplayPath(run, roundFileName(state.round + 1, '<reviewer>.log'))}, then rerun the same command or report to the user`,
			);
		case 'triaging':
			return t(
				`所見を現物で検証して対応表 ${runFileDisplayPath(run, roundFileName(state.round, 'dispositions.json'))} を書き、${scriptCommand('record-dispositions')} --run ${run} を実行する`,
				`check the findings against the actual code, write the disposition table ${runFileDisplayPath(run, roundFileName(state.round, 'dispositions.json'))}, and run ${scriptCommand('record-dispositions')} --run ${run}`,
			);
		case 'fixing':
			return t(
				`addressed の所見を修正してテストを通し、${scriptCommand('request-review')} --run ${run} を再実行する（ラウンド ${state.round + 1}）`,
				`fix the addressed findings, get the tests to pass, and rerun ${scriptCommand('request-review')} --run ${run} (round ${state.round + 1})`,
			);
		case 'ready_to_finish':
			return t(
				`review-loop スキルの「Writing the commit message」に従って ${runFileDisplayPath(run, 'commit-message.txt')} に書き、${scriptCommand('finish-run')} --run ${run} を実行する`,
				`write the commit message to ${runFileDisplayPath(run, 'commit-message.txt')} following the "Writing the commit message" section of the review-loop skill, and run ${scriptCommand('finish-run')} --run ${run}`,
			);
		default:
			return '';
	}
};

export const decideStopGuard = (input: {
	states: readonly RunState[];
	now: Date;
	context: HookContext;
}): StopGuardDecision => {
	const watched = input.states.filter(
		(state) =>
			!STOPPABLE_PHASES.has(state.phase) &&
			!state.paused &&
			belongsToSession(state, input.context.sessionId) &&
			input.now.getTime() - Date.parse(state.updatedAt) <= STALE_RUN_MS,
	);
	const state = watched.at(-1);
	if (!state) {
		return { block: false, note: null };
	}
	setLanguage(state.config.language);
	if (input.context.backgroundTaskRunning) {
		return {
			block: false,
			note: t(
				`review-loop Run ${state.runId} は「${PHASE_LABELS[state.phase]}」。バックグラウンドのコマンドが動いているので待ちます`,
				`review-loop Run ${state.runId}: ${PHASE_LABELS[state.phase]}. Waiting because a background command is running`,
			),
		};
	}
	return {
		block: true,
		reason: [
			t(
				`review-loop の Run ${state.runId} が「${PHASE_LABELS[state.phase]}」（${state.phase}）のままです。ループを続けてください。`,
				`review-loop Run ${state.runId} is not finished: ${PHASE_LABELS[state.phase]} (${state.phase}). Continue the loop.`,
			),
			t(`次の工程: ${renderNextStep(state)}`, `Next step: ${renderNextStep(state)}`),
			t(
				`依頼者に質問して止まる必要があるときは ${scriptCommand('pause-run')} --run ${state.runId}、中止するときは ${scriptCommand('finish-run')} --run ${state.runId} --abort を実行してから終えてください。`,
				`If you need to stop to ask the user something, run ${scriptCommand('pause-run')} --run ${state.runId} before ending the turn. To abort, run ${scriptCommand('finish-run')} --run ${state.runId} --abort first.`,
			),
		].join('\n'),
	};
};

/** Reads all of stdin. When started directly from a terminal (TTY), it does not wait and treats it as empty */
const readStdin = async (): Promise<string> => {
	if (process.stdin.isTTY) return '';
	const chunks: Buffer[] = [];
	for await (const chunk of process.stdin) {
		chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
	}
	return Buffer.concat(chunks).toString('utf8');
};

export const main = async (): Promise<void> => {
	let hookInput: unknown = {};
	try {
		const text = await readStdin();
		hookInput = text.trim() === '' ? {} : JSON.parse(text);
	} catch (error) {
		console.error(
			t(
				`stop-guard: フックの入力を読めません: ${errorMessage(error)}`,
				`stop-guard: cannot read the hook input: ${errorMessage(error)}`,
			),
		);
	}
	const context = readHookContext(hookInput);
	const root = await findRepoRoot(context.cwd ?? process.cwd());
	if (root === null) return;
	const { states } = await listRunStates(workspaceFor(root).workDir);
	const decision = decideStopGuard({ states, now: new Date(), context });
	if (decision.block) {
		process.stdout.write(
			`${JSON.stringify({ decision: 'block', reason: decision.reason })}\n`,
		);
	} else if (decision.note !== null) {
		console.error(decision.note);
	}
};
