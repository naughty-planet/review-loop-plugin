/** Entry point of the CLIs. Decides the output language, then runs the command itself */
import { join } from 'node:path';
import { PROJECT_CONFIG_PATH } from './config';
import { readTextIfExists } from './fs';
import { findRepoRoot } from './git';
import { DEFAULT_LANGUAGE, isLanguage, type Language, setLanguage } from './i18n';
import { errorMessage } from './util';

/**
 * Output language. Looks at the `--language` argument, then `language` in the settings file, then the default. It
 * is used before the settings are validated, so an unreadable settings file or an invalid value is ignored
 * (reporting the mistake is left to the later validation)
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

/** On failure, writes only the message to stderr and sets exit code 1 */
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
