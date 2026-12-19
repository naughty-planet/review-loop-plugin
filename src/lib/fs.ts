/** Only the reads and writes that review-loop uses (Bun.file / Bun.write) */

export const isNotFoundError = (error: unknown): boolean =>
	error instanceof Error && 'code' in error && error.code === 'ENOENT';

/** Contents of the file, or null if it does not exist (any other failure is thrown as is) */
export const readTextIfExists = async (path: string): Promise<string | null> => {
	try {
		return await Bun.file(path).text();
	} catch (error) {
		if (isNotFoundError(error)) return null;
		throw error;
	}
};

/** Bun.write creates the parent directory if it is missing */
export const writeText = async (path: string, text: string): Promise<void> => {
	await Bun.write(path, text);
};

export const writeJson = (path: string, data: unknown): Promise<void> =>
	writeText(path, `${JSON.stringify(data, null, '\t')}\n`);
