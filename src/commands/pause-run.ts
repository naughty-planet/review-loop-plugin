/**
 * Pauses a Run. Used when the LLM wants to end its turn to ask the requester a question or for a decision.
 * While paused, the Stop hook lets it stop. The pause is cleared when any script next writes the state.
 *
 *   bun dist/pause-run.mjs [--run <run-id>] [--reason "<reason>"]
 */
import {
	PHASE_LABELS,
	resolveRunState,
	resolveWorkspace,
	TERMINAL_PHASES,
	writePausedRunState,
} from '../lib/state';
import { parseFlags, scriptCommand } from '../lib/util';
import { t } from '../lib/i18n';

export const main = async (args: readonly string[]): Promise<void> => {
	const { values } = parseFlags(args, {
		valueFlags: ['--run', '--reason'],
		usage: `Usage: ${scriptCommand('pause-run')} [--run <run-id>] [--reason "<${t('理由', 'reason')}>"]`,
	});
	const { workDir } = await resolveWorkspace();
	const state = await resolveRunState(values.get('--run'), workDir);
	if (TERMINAL_PHASES.has(state.phase)) {
		throw new Error(
			t(
				`Run ${state.runId} は「${PHASE_LABELS[state.phase]}」のため一時停止できません`,
				`Run ${state.runId} cannot be paused (${PHASE_LABELS[state.phase]})`,
			),
		);
	}
	await writePausedRunState(state, workDir);
	const reason = values.get('--reason');
	console.log(
		[
			t(
				`Run ${state.runId} を一時停止しました（工程「${PHASE_LABELS[state.phase]}」のまま）。ターンを終えてよいです。`,
				`Paused Run ${state.runId} (the phase stays "${PHASE_LABELS[state.phase]}"). You may end the turn.`,
			),
			...(reason ? [t(`- 理由: ${reason}`, `- Reason: ${reason}`)] : []),
			t(
				'- 再開: 次の工程の script（request-review / record-dispositions / finish-run）を実行すると解除されます。',
				'- To resume: running the script for the next step (request-review / record-dispositions / finish-run) clears the pause.',
			),
		].join('\n'),
	);
};
