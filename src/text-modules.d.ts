// Types for `import x from './a.md' with { type: 'text' }`. Embedded as a string both at Bun runtime and when
// bundling
declare module '*.md' {
	const content: string;
	export default content;
}
