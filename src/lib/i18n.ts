/**
 * Language of the script output. Each message is written in both languages side by side, as in
 * `t('<Japanese>', 'English')`, so that one is not edited without the other.
 * There is one language per execution: the entry point (run-main.ts) picks it from the arguments or the settings
 * file, and once a Run's state is read it switches to that Run's setting.
 */
export const LANGUAGES = ['ja', 'en'] as const;
export type Language = (typeof LANGUAGES)[number];

export const DEFAULT_LANGUAGE: Language = 'ja';

let current: Language = DEFAULT_LANGUAGE;

export const setLanguage = (language: Language): void => {
	current = language;
};

export const isLanguage = (value: unknown): value is Language =>
	(LANGUAGES as readonly unknown[]).includes(value);

/** The message in the current language */
export const t = (ja: string, en: string): string => (current === 'en' ? en : ja);

/** A table looked up in the current language on every read, so that the language is not fixed when the module loads */
export const localizedRecord = <K extends string>(
	ja: Record<K, string>,
	en: Record<K, string>,
): Readonly<Record<K, string>> => {
	const record = {} as Record<K, string>;
	for (const key of Object.keys(ja) as K[]) {
		Object.defineProperty(record, key, {
			enumerable: true,
			get: () => t(ja[key], en[key]),
		});
	}
	return record;
};
