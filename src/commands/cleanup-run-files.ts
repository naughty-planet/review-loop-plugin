/**
 * Deletes a Run's working files (`.tmp/review-loop/<run>/`). They are kept as evidence by default; use this only
 * when asked to.
 *
 *   bun dist/cleanup-run-files.mjs --run <run-id>
 *
 * A Run in progress is not deleted (the Stop hook and the next phase read its state file). Only finished Runs
 * (done / aborted) and directories whose state file is missing or unreadable are deleted.
 */
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
	PHASE_LABELS,
	readRunState,
	resolveWorkspace,
	RUN_ID_PATTERN,
	runFileDisplayPath,
	TERMINAL_PHASES,
} from '../lib/state';
import { parseFlags, scriptCommand } from '../lib/util';
import { setLanguage, t } from '../lib/i18n';

export const main = async (args: readonly string[]): Promise<void> => {
	const usage = `Usage: ${scriptCommand('cleanup-run-files')} --run <run-id>`;
	const { values } = parseFlags(args, { valueFlags: ['--run'], usage });
	const runId = values.get('--run');
	// Restricting it to the Run ID form prevents deleting anything outside the working directory or other files
	if (runId === undefined || !RUN_ID_PATTERN.test(runId)) {
		throw new Error(usage);
	}
	const { workDir } = await resolveWorkspace();
	// Leftovers of a Run whose state file is missing or broken may be deleted
	const state = await readRunState(runId, workDir).catch(() => null);
	if (state !== null) setLanguage(state.config.language);
	if (state !== null && !TERMINAL_PHASES.has(state.phase)) {
		throw new Error(
			t(
				`Run ${runId} は「${PHASE_LABELS[state.phase]}」で進行中のため消せません。先に完了させるか --abort で中止してください`,
				`Run ${runId} is still in progress (${PHASE_LABELS[state.phase]}) and cannot be deleted. Finish it first, or abort it with --abort`,
			),
		);
	}
	await rm(join(workDir, runId), { recursive: true, force: true });
	console.log(t(`削除しました: ${runFileDisplayPath(runId, '')}`, `Deleted: ${runFileDisplayPath(runId, '')}`));
};
