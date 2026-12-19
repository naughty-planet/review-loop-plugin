import type { ReviewerId } from '../config';
import { agyReviewer } from './agy';
import { codexReviewer } from './codex';
import type { Reviewer } from './types';

export const REVIEWERS: Record<ReviewerId, Reviewer> = {
	codex: codexReviewer,
	agy: agyReviewer,
};
