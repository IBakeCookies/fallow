/**
 * What a weekday's budget usually is, so a day with no stored session opens on
 * the hours that weekday has had before instead of on 0 — a reading the user
 * overwrites by typing, and one nothing persists until the day is saved for a
 * reason of its own (ROADMAP item 16).
 *
 * Only days the user actually budgeted count. A stored day with no hours is a
 * day they added a task to and left, or one they typed to 0 — a day off, not
 * evidence of how long the weekday runs — and folding those in drags every
 * median toward the 0 this replaces.
 *
 * No lookback window, for `title-memory.ts`'s reason: a weekday read from a year
 * ago is still a better guess than no reading at all.
 */

import type { DailySession } from '#lib/data/type/index.ts';
import { fromISO } from '#lib/business/utils/date.ts';

/** The hours each budgeted day ran with, by its date: a day saved again since the
 *  boot read replaces what it said, where a list of hours would count it twice. */
export type BudgetHistory = ReadonlyMap<string, number>;

/**
 * The lower of the two middles on an even count, so the answer is always a
 * number the user really declared rather than an average of two they did.
 */
function median(hours: number[]): number {
	if (hours.length === 0) return 0;

	return [...hours].sort((a, b) => a - b)[Math.ceil(hours.length / 2) - 1];
}

/** @param held what an earlier fold answered, for days saved since it ran. */
export function summarizeBudgetHistory(
	sessions: Pick<DailySession, 'date' | 'availableHours'>[],
	held: BudgetHistory = new Map(),
): BudgetHistory {
	const hoursByDate = new Map(held);

	for (const { date, availableHours } of sessions) {
		if (availableHours > 0) hoursByDate.set(date, availableHours);
		else hoursByDate.delete(date);
	}

	return hoursByDate;
}

/** The weekday's own median, or the overall one for a weekday with no history. */
export function prefillBudgetFor(history: BudgetHistory, date: string): number {
	const weekday = fromISO(date).getDay();
	const sameWeekday = [...history].filter(([day]) => fromISO(day).getDay() === weekday);

	return median(
		sameWeekday.length > 0 ? sameWeekday.map(([, hours]) => hours) : [...history.values()],
	);
}
