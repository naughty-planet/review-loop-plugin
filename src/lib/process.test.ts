import { describe, expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { runProcess } from './process';

const cwd = tmpdir();

describe('runProcess', () => {
	test('passes stdin and collects stdout, stderr and the exit code', async () => {
		const result = await runProcess(
			'sh',
			['-c', 'cat; echo err >&2; exit 3'],
			{ cwd, input: 'こんにちは' },
		);
		expect(result).toEqual({
			exitCode: 3,
			timedOut: false,
			stdout: 'こんにちは',
			stderr: 'err\n',
		});
	});

	test('stops the process after the time limit and sets timedOut', async () => {
		const result = await runProcess('sleep', ['5'], { cwd, timeoutMs: 50 });
		expect(result.timedOut).toBe(true);
		expect(result.exitCode).toBeNull();
	});

	test('does not return the result until onSpawn finishes, and stops the child and rejects when it fails', async () => {
		const order: string[] = [];
		await runProcess('true', [], {
			cwd,
			onSpawn: async () => {
				await new Promise((resolve) => setTimeout(resolve, 50));
				order.push('onSpawn');
			},
		});
		order.push('resolved');
		expect(order).toEqual(['onSpawn', 'resolved']);
		await expect(
			runProcess('sleep', ['5'], {
				cwd,
				onSpawn: async () => {
					throw new Error('書けない');
				},
			}),
		).rejects.toThrow('書けない');
	});

	test('rejects when the command does not exist', async () => {
		await expect(
			runProcess('review-loop-no-such-command', [], { cwd }),
		).rejects.toThrow(); // the message differs between Node and Bun
	});
});
