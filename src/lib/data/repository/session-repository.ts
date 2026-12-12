/**
 * CRUD access to the `sessions` object store (one record per calendar day).
 */

import type { DailySession } from '#lib/data/type/index.ts';
import { withStore } from '#lib/data/storage/indexed-db.ts';

/** Upsert: put() replaces the record for the same date, creating it if absent. */
export async function $updateSession(session: DailySession): Promise<void> {
	await withStore('sessions', 'readwrite', (store) => {
		store.put({
			...session,
			updatedAt: Date.now(),
		});
	});
}

export async function $readSessionByDate(date: string): Promise<DailySession | null> {
	const result = await withStore('sessions', 'readonly', (store) => store.get(date));

	return result || null;
}

/** Delete the record for a date; a date with none is a no-op. */
export async function $deleteSession(date: string): Promise<void> {
	await withStore('sessions', 'readwrite', (store) => {
		store.delete(date);
	});
}

/**
 * All sessions with startDate ≤ date ≤ endDate (inclusive), sorted ascending.
 * Dates are YYYY-MM-DD strings (the store's keyPath), so lexicographic key
 * order IS chronological order.
 */
export async function $readSessionsByDateRange(
	startDate: string,
	endDate: string,
): Promise<DailySession[]> {
	const result = await withStore('sessions', 'readonly', (store) =>
		store.getAll(IDBKeyRange.bound(startDate, endDate)),
	);

	return result || [];
}
