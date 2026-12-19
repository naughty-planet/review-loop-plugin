/**
 * Checks that the version in plugins/review-loop/.claude-plugin/plugin.json and in .claude-plugin/marketplace.json
 * is the same.
 * If only one is raised, updates may not reach installed environments, or the displayed version may not match the
 * contents.
 */
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const pluginPath = join('plugins', 'review-loop', '.claude-plugin', 'plugin.json');
const marketplacePath = join('.claude-plugin', 'marketplace.json');

const plugin = await Bun.file(join(root, pluginPath)).json();
const marketplace = await Bun.file(join(root, marketplacePath)).json();

const pluginVersion: unknown = plugin.version;
const entry = marketplace.plugins?.find((p: { name?: string }) => p.name === plugin.name);
const marketplaceVersion: unknown = entry?.version;

if (typeof pluginVersion !== 'string' || typeof marketplaceVersion !== 'string') {
	console.error(`version が見つからない: ${pluginPath}=${pluginVersion}, ${marketplacePath}=${marketplaceVersion}`);
	process.exit(1);
}
if (pluginVersion !== marketplaceVersion) {
	console.error(`version がずれている: ${pluginPath}=${pluginVersion}, ${marketplacePath}=${marketplaceVersion}`);
	process.exit(1);
}
console.log(`version ${pluginVersion}`);
