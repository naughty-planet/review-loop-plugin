/**
 * Starting child processes (Bun.spawn). Collects stdout and stderr as strings and stops the process at the time
 * limit
 */

export type ProcessResult = {
	/** null when terminated by a signal */
	exitCode: number | null;
	timedOut: boolean;
	stdout: string;
	stderr: string;
};

export type ProcessOptions = {
	cwd: string;
	env?: Record<string, string | undefined>;
	/** String passed to stdin. When omitted, stdin is closed */
	input?: string;
	timeoutMs?: number;
	/** Receives the pid right after startup. If it fails, the child process is stopped and that failure is returned */
	onSpawn?: (pid: number) => Promise<void>;
};

/** Rejects when startup itself fails, for example because the command is not found (Bun.spawn throws synchronously) */
export const runProcess = async (
	command: string,
	args: readonly string[],
	options: ProcessOptions,
): Promise<ProcessResult> => {
	const child = Bun.spawn([command, ...args], {
		cwd: options.cwd,
		env: options.env ?? process.env,
		stdin:
			options.input === undefined
				? 'ignore'
				: new TextEncoder().encode(options.input),
		stdout: 'pipe',
		stderr: 'pipe',
	});
	let timedOut = false;
	const timer =
		options.timeoutMs === undefined
			? undefined
			: setTimeout(() => {
					timedOut = true;
					child.kill();
				}, options.timeoutMs);
	try {
		// Start reading before awaiting onSpawn so that the child does not block on its output
		const outputs = Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
			child.exited,
		]);
		if (options.onSpawn) {
			// Returning the result before onSpawn finishes writing could let its older contents overwrite the caller's later
			// write
			try {
				await options.onSpawn(child.pid);
			} catch (error) {
				child.kill();
				outputs.catch(() => {});
				throw error;
			}
		}
		const [stdout, stderr] = await outputs;
		return { exitCode: child.exitCode, timedOut, stdout, stderr };
	} finally {
		clearTimeout(timer);
	}
};
