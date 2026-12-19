/** CLI の入口。出力の言語を決めてから本体を動かす */
import { join } from 'node:path';
import { PROJECT_CONFIG_PATH } from './config';
import { readTextIfExists } from './fs';
import { findRepoRoot } from './git';
import { DEFAULT_LANGUAGE, isLanguage, type Language, setLanguage } from './i18n';
import { errorMessage } from './util';

/**
 * 出力の言語。引数の `--language`、設定ファイルの `language`、既定の順に見る。設定の検証より前に使うので、
 * 読めない設定ファイルや不正な値は無視する（間違いの報告は、あとの検証に任せる）
 */
export const detectLanguage = async (
	args: readonly string[],
	cwd: string,
): Promise<Language> => {
	const index = args.indexOf('--language');
	const fromArgs = index === -1 ? undefined : args[index + 1];
	if (isLanguage(fromArgs)) return fromArgs;
	try {
		const root = await findRepoRoot(cwd);
		const text =
			root === null ? null : await readTextIfExists(join(root, PROJECT_CONFIG_PATH));
		const language: unknown = text === null ? undefined : JSON.parse(text)?.language;
		return isLanguage(language) ? language : DEFAULT_LANGUAGE;
	} catch {
		return DEFAULT_LANGUAGE;
	}
};

/** 失敗はメッセージだけを stderr に出し、終了コード 1 にする */
export const runMain = async (
	main: (args: readonly string[]) => Promise<void>,
): Promise<void> => {
	const args = process.argv.slice(2);
	try {
		setLanguage(await detectLanguage(args, process.cwd()));
		await main(args);
	} catch (error) {
		console.error(errorMessage(error));
		process.exitCode = 1;
	}
};
