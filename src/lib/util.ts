import { dirname } from 'node:path';
import * as v from 'valibot';
import { t } from './i18n';

export const errorMessage = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

export const formatIssues = (issues: readonly v.BaseIssue<unknown>[]): string =>
	issues
		.map((issue) => {
			const path = v.getDotPath(issue);
			return path ? `${path}: ${issue.message}` : issue.message;
		})
		.join('; ');

export const parseJsonWith = <TSchema extends v.GenericSchema>(
	schema: TSchema,
	text: string,
	label: string,
): v.InferOutput<TSchema> => {
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch (error) {
		throw new Error(
			t(
				`${label} を JSON として読めません: ${errorMessage(error)}`,
				`Cannot read ${label} as JSON: ${errorMessage(error)}`,
			),
		);
	}
	const result = v.safeParse(schema, data);
	if (!result.success) {
		throw new Error(
			t(
				`${label} の形式が不正です: ${formatIssues(result.issues)}`,
				`${label} is invalid: ${formatIssues(result.issues)}`,
			),
		);
	}
	return result.output;
};

/**
 * Command shown to the LLM as the next step. When running from a built `dist/<name>.mjs`, it shows the absolute
 * path in the same directory (the plugin cache is in a different place in each environment, so the path is derived
 * from the running file instead of being hard-coded).
 * The path is quoted only when it contains spaces or the like (to keep the same form as the allow rule
 * `Bash(bun <path> *)`).
 */
export const scriptCommand = (name: string): string => {
	const entry = process.argv[1];
	const distDir =
		entry?.endsWith('.mjs') === true
			? dirname(entry)
			: '${CLAUDE_PLUGIN_ROOT}/dist';
	const path = `${distDir}/${name}.mjs`;
	return /^[\w@%+=:,./-]+$/.test(path)
		? `bun ${path}`
		: `bun '${path.replaceAll("'", "'\\''")}'`;
};

export type FlagSpec = {
	valueFlags: readonly string[];
	switchFlags?: readonly string[];
	usage: string;
};
export type ParsedFlags = {
	values: Map<string, string>;
	switches: Set<string>;
};

/** Accepts only `--flag value` and `--switch`. Positional arguments, duplicates and missing values are usage errors */
export const parseFlags = (
	args: readonly string[],
	spec: FlagSpec,
): ParsedFlags => {
	const values = new Map<string, string>();
	const switches = new Set<string>();
	for (let index = 0; index < args.length; index += 1) {
		const flag = args[index];
		if (flag === undefined) break;
		if (spec.switchFlags?.includes(flag)) {
			if (switches.has(flag)) throw new Error(spec.usage);
			switches.add(flag);
			continue;
		}
		if (!spec.valueFlags.includes(flag)) {
			throw new Error(t(`${spec.usage}\n不明な引数: ${flag}`, `${spec.usage}\nUnknown argument: ${flag}`));
		}
		const value = args[index + 1];
		if (value === undefined || value.startsWith('--') || values.has(flag)) {
			throw new Error(spec.usage);
		}
		values.set(flag, value);
		index += 1;
	}
	return { values, switches };
};

export const parsePositiveInteger = (
	value: string | undefined,
	label: string,
): number | undefined => {
	if (value === undefined) return undefined;
	if (!/^\d+$/.test(value) || Number(value) < 1) {
		throw new Error(t(
			`${label} は 1 以上の整数で指定してください: ${value}`,
			`${label} must be an integer of 1 or more: ${value}`,
		));
	}
	return Number(value);
};

export const parseBooleanValue = (
	value: string | undefined,
	label: string,
): boolean | undefined => {
	if (value === undefined) return undefined;
	if (value === 'true') return true;
	if (value === 'false') return false;
	throw new Error(t(`${label} は true か false で指定してください: ${value}`, `${label} must be true or false: ${value}`));
};
