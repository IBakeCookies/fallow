import type { Persisted } from '#lib/data/type/index.ts';
import type { Undo } from '#lib/business/type/index.ts';
import { logError } from '#lib/logger.ts';
import type { StorageReporter } from '#lib/business/store/storage-status.svelte.ts';

/** One kind's storage. `read` validates what it returns (AGENTS.md R4). */
interface ObservationStorage<T> {
	read: () => Promise<Persisted<T>[]>;
	delete: (id: number) => Promise<void>;
	restore: (record: Persisted<T>) => Promise<void>;
	deleteAll: () => Promise<void>;
}

/**
 * One kind of measurement — ⚡, 🪫 or ☕ — as the store that owns it holds it. What a
 * write puts in the record is that store's; what happens to the held list, the banner
 * and the undo around the write is decided here, for all three.
 */
export class ObservationLog<T extends { id?: number }> {
	records = $state<Persisted<T>[]>([]);

	#kind: string;
	#reporter: StorageReporter;
	#storage: ObservationStorage<T>;

	constructor(kind: string, reporter: StorageReporter, storage: ObservationStorage<T>) {
		this.#kind = kind;
		this.#reporter = reporter;
		this.#storage = storage;
	}

	/** Log or correct a measurement. The re-read is what shows it, so the list never
	 *  claims a write that did not land. */
	async write(persist: () => Promise<void>) {
		await this.#attempt(`save ${this.#kind} observation`, async () => {
			await persist();
			this.records = await this.#storage.read();
		});
	}

	/**
	 * Drop one measurement and hand back the way to put it back: the whole record under
	 * its own id and stamp, since a re-log would be a second measurement to the fits.
	 *
	 * `undefined` where there is nothing to offer back: a record not held (a second click
	 * on a ✕ whose row is gone, which must not delete blind either), or a delete that
	 * failed, where the record is still there and the banner says so.
	 */
	async drop(id: number): Promise<Undo | undefined> {
		const dropped = this.records.find((record) => record.id === id);

		if (!dropped) return undefined;

		// What reaches IndexedDB must be a plain record, not a proxy.
		const record = $state.snapshot(dropped) as Persisted<T>;

		const hasLanded = await this.#attempt(`delete ${this.#kind} observation`, async () => {
			await this.#storage.delete(id);
			this.records = this.records.filter((other) => other.id !== id);
		});

		return hasLanded ? () => this.#restore(record) : undefined;
	}

	async #restore(record: Persisted<T>) {
		await this.#attempt(`restore ${this.#kind} observation`, async () => {
			await this.#storage.restore(record);
			this.records = await this.#storage.read();
		});
	}

	/** Delete every record of this kind; its fit goes back to the defaults. */
	async reset() {
		await this.#attempt(`reset ${this.#kind} observations`, async () => {
			await this.#storage.deleteAll();
			this.records = [];
		});
	}

	async #attempt(action: string, run: () => Promise<void>): Promise<boolean> {
		try {
			await run();

			return true;
		} catch (e) {
			logError(`Failed to ${action}`, e);
			this.#reporter.report('save-failed');

			return false;
		}
	}
}
