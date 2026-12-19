import { main } from '../commands/stop-guard';
import { errorMessage } from '../lib/util';

// Exit with code 0 even on failure, so that a bug in the hook does not hold the session back
try {
	await main();
} catch (error) {
	console.error(`stop-guard: ${errorMessage(error)}`);
}
