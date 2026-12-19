/**
 * script の出力の言語。文言は `t('日本語', 'English')` のように 2 言語を並べて書き、片方だけ直して食い違うのを防ぐ。
 * 言語は実行ごとに 1 つで、入口（run-main.ts）が引数か設定ファイルから決め、Run の状態を読んだら、その Run の設定に合わせる。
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

/** 今の言語の文言 */
export const t = (ja: string, en: string): string => (current === 'en' ? en : ja);

/** 読むたびに今の言語で引く表。モジュールの読み込み時に言語を固定しない */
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
