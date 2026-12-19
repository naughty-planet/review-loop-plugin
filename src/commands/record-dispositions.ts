/**
 * Validates the dispositions of the findings and decides the next phase (back to fixing / on to completion / round
 * limit).
 *
 *   bun dist/record-dispositions.mjs [--run <run-id>] [--file <path of the dispositions>] [--none]
 *
 * `--none` can be used only when there are zero findings. For out_of_scope findings, it checks that a "review-loop
 * <Run ID> <finding ID>" row has already been added to the list in the out-of-scope record file (outOfScopeFile in
 * the settings). If the record file is absent, it is created from the template.
 * Dispositions that pass validation are saved to the standard path even when read from elsewhere with `--file`
 * (the next round reads only that path).
 */
import { join } from 'node:path';
import {
	checkNoneAllowed,
	countDispositions,
	type DispositionsFile,
	DispositionsFileSchema,
	decideNextPhase,
	type NextPhaseAfterTriage,
	outOfScopeTemplate,
	validateDispositions,
} from '../lib/dispositions';
import { readTextIfExists, writeJson, writeText } from '../lib/fs';
import { ReviewResultSchema } from '../lib/review-result';
import {
	PHASE_LABELS,
	type RunState,
	resolveRepoPath,
	resolveRunState,
	resolveWorkspace,
	roundFileName,
	runFileDisplayPath,
	runFilePath,
	writeRunState,
} from '../lib/state';
import { parseFlags, parseJsonWith, scriptCommand } from '../lib/util';
import { t } from '../lib/i18n';

const usage = (): string =>
	`Usage: ${scriptCommand('record-dispositions')} [--run <run-id>] [--file <${t('対応表のパス', 'path to the disposition table')}>] [--none]`;

/** Guidance on the commands to run after fixing. Without settings, the convention files are to be followed */
export const describeChecks = (state: RunState): string => {
	const commands = [state.config.testCommand, state.config.lintCommand].filter(
		(command): command is string => command !== null,
	);
	return commands.length === 0
		? t('影響するテストと lint（規約ファイルの決まりに従う）', 'the affected tests and lint (follow the convention files)')
		: commands.map((command) => `\`${command}\``).join(t(' と ', ' and '));
};

export const renderNextStepAfterTriage = (
	phase: NextPhaseAfterTriage,
	state: RunState,
): string => {
	switch (phase) {
		case 'fixing':
			return t(
				`次の工程: addressed の所見を修正し、${describeChecks(state)}を通してから ${scriptCommand('request-review')} --run ${state.runId} を再実行する（ラウンド ${state.round + 1}。依頼書は作り直さない）`,
				`Next step: fix the addressed findings, get ${describeChecks(state)} to pass, then rerun ${scriptCommand('request-review')} --run ${state.runId} (round ${state.round + 1}; do not rewrite the review request)`,
			);
		case 'ready_to_finish':
			return t(
				`対応すべき所見はありません。次の工程: review-loop スキルの「Writing the commit message」に従ってメッセージを書いて ${runFileDisplayPath(state.runId, 'commit-message.txt')} に保存し、${scriptCommand('finish-run')} --run ${state.runId} を実行する`,
				`No findings need action. Next step: write a commit message following the "Writing the commit message" section of the review-loop skill, save it to ${runFileDisplayPath(state.runId, 'commit-message.txt')}, and run ${scriptCommand('finish-run')} --run ${state.runId}`,
			);
		case 'max_rounds':
			return t(
				`最大ラウンド数 ${state.config.maxRounds} に達しました。addressed の所見は修正しますがレビューは出さず、残った所見と対応を依頼者に報告して判断を仰いでください（ターンを終えてよいです）`,
				`Reached the maximum of ${state.config.maxRounds} rounds. Fix the addressed findings but do not request another review. Report the remaining findings and their dispositions to the user and ask them to decide (you may end the turn)`,
			);
	}
};

export const main = async (args: readonly string[]): Promise<void> => {
	const { values, switches } = parseFlags(args, {
		valueFlags: ['--run', '--file'],
		switchFlags: ['--none'],
		usage: usage(),
	});
	const { root, workDir } = await resolveWorkspace();
	const state = await resolveRunState(values.get('--run'), workDir);
	if (state.phase !== 'triaging') {
		throw new Error(
			t(
				`Run ${state.runId} は「${PHASE_LABELS[state.phase]}」（${state.phase}）のため、対応表を記録できません。所見の精査待ちのときだけ記録できます`,
				`The disposition table cannot be recorded for Run ${state.runId}: ${PHASE_LABELS[state.phase]} (${state.phase}). It can only be recorded while the findings are waiting for triage`,
			),
		);
	}
	const round = state.round;
	const resultName = roundFileName(round, 'result.json');
	const resultText = await readTextIfExists(
		runFilePath(workDir, state.runId, resultName),
	);
	if (resultText === null) {
		throw new Error(
			t(
				`レビュー結果がありません: ${runFileDisplayPath(state.runId, resultName)}`,
				`The review result is missing: ${runFileDisplayPath(state.runId, resultName)}`,
			),
		);
	}
	const result = parseJsonWith(
		ReviewResultSchema,
		resultText,
		runFileDisplayPath(state.runId, resultName),
	);

	const dispositionsName = roundFileName(round, 'dispositions.json');
	const dispositionsDisplay = runFileDisplayPath(state.runId, dispositionsName);
	let dispositions: DispositionsFile;
	if (switches.has('--none')) {
		if (values.has('--file')) throw new Error(usage());
		const noneRejected = checkNoneAllowed(
			result.findings.length,
			dispositionsDisplay,
		);
		if (noneRejected !== null) throw new Error(noneRejected);
		dispositions = { round, items: [] };
	} else {
		const fileArg = values.get('--file');
		const path =
			fileArg === undefined
				? runFilePath(workDir, state.runId, dispositionsName)
				: resolveRepoPath(root, fileArg);
		const text = await readTextIfExists(path);
		if (text === null) {
			throw new Error(
				t(
					`対応表がありません: ${path}。所見 0 件なら --none を付けてください`,
					`The disposition table is missing: ${path}. If there are no findings, pass --none`,
				),
			);
		}
		dispositions = parseJsonWith(DispositionsFileSchema, text, path);
	}

	const outOfScopeFile = state.config.outOfScopeFile;
	const outOfScopePath = join(root, outOfScopeFile);
	let outOfScopeTodoText = await readTextIfExists(outOfScopePath);
	let createdTemplate = false;
	if (
		outOfScopeTodoText === null &&
		dispositions.items.some((item) => item.disposition === 'out_of_scope')
	) {
		outOfScopeTodoText = outOfScopeTemplate();
		await writeText(outOfScopePath, outOfScopeTodoText);
		createdTemplate = true;
	}
	const problems = validateDispositions({
		runId: state.runId,
		round,
		findings: result.findings,
		dispositions,
		outOfScopeFile,
		outOfScopeTodoText: outOfScopeTodoText ?? '',
	});
	if (problems.length > 0) {
		throw new Error(
			[
				...(createdTemplate
					? [
							t(
								`範囲外の記録ファイルが無かったので、雛形から ${outOfScopeFile} を作りました。記入の決まりに従って一覧へ行を追記してから再実行してください。`,
								`The out-of-scope file did not exist, so ${outOfScopeFile} was created from the template. Add rows to the list following its rules, then run this again.`,
							),
						]
					: []),
				t('対応表に問題があります:', 'The disposition table has problems:'),
				...problems.map((problem) => `- ${problem}`),
			].join('\n'),
		);
	}

	// The next round's request-review reads only the standard path, so leave the validated contents there
	await writeJson(runFilePath(workDir, state.runId, dispositionsName), dispositions);
	const nextPhase = decideNextPhase({
		items: dispositions.items,
		round,
		maxRounds: state.config.maxRounds,
	});
	const next = await writeRunState({ ...state, phase: nextPhase }, workDir);
	const counts = countDispositions(dispositions.items);
	console.log(
		t(
			`対応表を記録しました（Run ${state.runId} / ラウンド ${round} / ${dispositionsDisplay}）: 対応 ${counts.addressed} / 却下 ${counts.rejected} / 範囲外 ${counts.out_of_scope}`,
			`Recorded the disposition table (Run ${state.runId} / round ${round} / ${dispositionsDisplay}): addressed ${counts.addressed} / rejected ${counts.rejected} / out of scope ${counts.out_of_scope}`,
		),
	);
	console.log(renderNextStepAfterTriage(nextPhase, next));
};
