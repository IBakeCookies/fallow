// Why: presentation/AGENTS.md, "Both editors are open only while the PAGE holds a draft for that task"

import type { SessionStore } from '#lib/business/store/session-store.svelte.ts';
import type { EnergyObservationStore } from '#lib/business/store/energy-observation-store.svelte.ts';
import type { SessionTimerStore } from '#lib/business/store/session-timer-store.svelte.ts';
import type { DrainObservationRecord, Persisted } from '#lib/business/type/index.ts';
import { getPendingMinutes } from '#lib/business/utils/session-timer.ts';
import {
	claimPendingMinutes,
	drainDraftFromLog,
	newDrainDraft,
	newEditorDraft,
	spendsPendingMinutes,
	type DrainDraft,
	type EditorDraft,
	type EditorSource,
} from '#lib/presentation/utils/measurement-prompt.ts';
import {
	removeFlowLogWithUndo,
	removeLogWithUndo,
} from '#lib/presentation/utils/remove-log-with-undo.ts';

/** One row's readings, drafts and id-bound verbs. Why two ⚡ openers, and why 🪫's
 *  corrections are required: presentation/AGENTS.md,
 *  "Both writers are offered on any day up to today, the timer only today". */
export interface RowMeasurements {
	flowMinutes?: number;
	flowDraft: EditorDraft | null;
	drainLogs: Persisted<DrainObservationRecord>[];
	drainDraft: DrainDraft | null;
	openFlowLog?: (source: EditorSource) => void;
	editFlowLog: () => void;
	closeFlowLog: () => void;
	saveFlowLog: (minutes: number) => void;
	clearFlowLog: () => void;
	openDrainLog?: (source: EditorSource) => void;
	closeDrainLog: () => void;
	saveDrainLog: (entry: { hours: number; mind: number; body: number }) => void;
	editDrainLog: (log: Persisted<DrainObservationRecord>) => void;
	deleteDrainLog: (recordId: number) => void;
}

export class MeasurementEditors {
	// `!`: the lazy $derived fields below read these, which the constructor assigns first.
	#session!: SessionStore;
	#observations!: EnergyObservationStore;
	#timerStore: SessionTimerStore;
	#flowDrafts = $state<Record<number, EditorDraft>>({});
	#drainDrafts = $state<Record<number, DrainDraft>>({});
	// `/energy` is today-only (`energy/+page.ts`), so the viewed day is today there.
	#flowLogs = $derived(this.#session.flowMinutesOn(this.#session.selectedDate));
	#drainLogs = $derived(this.#observations.drainLogsOn(this.#session.selectedDate));

	constructor(
		session: SessionStore,
		observations: EnergyObservationStore,
		timerStore: SessionTimerStore,
	) {
		this.#session = session;
		this.#observations = observations;
		this.#timerStore = timerStore;
	}

	get flowDrafts(): Record<number, EditorDraft> {
		return this.#flowDrafts;
	}

	get drainDrafts(): Record<number, DrainDraft> {
		return this.#drainDrafts;
	}

	// The timer's minutes were counted today, so only today's 🪫 may take or spend them.
	get #pendingMinutes() {
		return this.#session.isViewingPast ? null : getPendingMinutes(this.#timerStore.timer);
	}

	// presentation/AGENTS.md, "A draft whose row leaves the day is inert".
	get #drainDraftsOnDay(): Record<number, DrainDraft> {
		return Object.fromEntries(
			this.#session.tasks
				.filter((task) => task.id in this.#drainDrafts)
				.map((task) => [task.id, this.#drainDrafts[task.id]]),
		);
	}

	openFlowLog = (taskId: number, source: EditorSource) => {
		this.#flowDrafts[taskId] = newEditorDraft(source);
	};

	closeFlowLog = (taskId: number) => {
		delete this.#flowDrafts[taskId];
	};

	saveFlowLog = (taskId: number, minutes: number) => {
		this.#session.logFlow(taskId, minutes);
		this.closeFlowLog(taskId);
	};

	clearFlowLog = (taskId: number) => {
		removeFlowLogWithUndo(this.#session, taskId);
		this.closeFlowLog(taskId);
	};

	openDrainLog = (taskId: number, source: EditorSource) => {
		this.#drainDrafts[taskId] = newDrainDraft(
			source,
			claimPendingMinutes(this.#drainDraftsOnDay, this.#pendingMinutes),
		);
	};

	editDrainLog = (taskId: number, log: Persisted<DrainObservationRecord>) => {
		this.#drainDrafts[taskId] = drainDraftFromLog(log);
	};

	closeDrainLog = (taskId: number) => {
		delete this.#drainDrafts[taskId];
	};

	// Re-logging a correction would count the session's hours twice.
	saveDrainLog = (taskId: number, entry: { hours: number; mind: number; body: number }) => {
		const draft = this.#drainDrafts[taskId];

		if (draft.recordId === undefined) {
			this.#observations.logDrain(taskId, entry.hours, entry.mind, entry.body);

			if (spendsPendingMinutes(draft, this.#pendingMinutes)) this.#timerStore.timer = null;
		} else {
			this.#observations.editDrainLog(draft.recordId, entry.hours, entry.mind, entry.body);
		}

		this.closeDrainLog(taskId);
	};

	deleteDrainLog = (taskId: number, recordId: number) => {
		removeLogWithUndo(this.#session, this.#observations, 'drain', recordId);
		this.closeDrainLog(taskId);
	};

	dropDrafts = (taskId: number) => {
		this.closeFlowLog(taskId);
		this.closeDrainLog(taskId);
	};

	buildRowMeasurements = (taskId: number, { canLog }: { canLog: boolean }): RowMeasurements => ({
		flowMinutes: this.#flowLogs.get(taskId),
		flowDraft: this.#flowDrafts[taskId] ?? null,
		drainLogs: this.#drainLogs.get(taskId) ?? [],
		drainDraft: this.#drainDrafts[taskId] ?? null,
		openFlowLog: canLog ? (source) => this.openFlowLog(taskId, source) : undefined,
		editFlowLog: () => this.openFlowLog(taskId, 'button'),
		closeFlowLog: () => this.closeFlowLog(taskId),
		saveFlowLog: (minutes) => this.saveFlowLog(taskId, minutes),
		clearFlowLog: () => this.clearFlowLog(taskId),
		openDrainLog: canLog ? (source) => this.openDrainLog(taskId, source) : undefined,
		closeDrainLog: () => this.closeDrainLog(taskId),
		saveDrainLog: (entry) => this.saveDrainLog(taskId, entry),
		editDrainLog: (log) => this.editDrainLog(taskId, log),
		deleteDrainLog: (recordId) => this.deleteDrainLog(taskId, recordId),
	});
}
