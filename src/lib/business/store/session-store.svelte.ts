import { getContext, setContext, onMount, untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import type {
	Persisted,
	Task,
	TaskImportance,
	DailySession,
	SavedRoutine,
	FlowObservationRecord,
} from '#lib/data/type/index.ts';
import type { Undo } from '#lib/business/type/index.ts';
import { logError } from '#lib/logger.ts';
// Namespace imports: the $-prefixed controller methods can't be imported by
// name inside .svelte.ts files ($ is reserved for runes), but property access
// on a namespace is fine.
import * as sessionRepository from '#lib/data/repository/session-repository.ts';
import * as routineRepository from '#lib/data/repository/routine-repository.ts';
import * as flowObservationRepository from '#lib/data/repository/flow-observation-repository.ts';
import { liveToday } from '#lib/business/state/today.svelte.ts';
import { addDays, AFTER_ANY_DATE, BEFORE_ANY_DATE, isISODate } from '#lib/business/utils/date.ts';
import {
	sanitizeFlowObservations,
	sanitizeRoutines,
	sanitizeSession,
} from '#lib/business/model/persisted.ts';
import { initializeStorage, readHistoryPrefills } from '#lib/business/session-history.ts';
import {
	DEMO_AVAILABLE_HOURS,
	DEMO_POOLS,
	DEMO_SWITCH_COST,
	buildDemoTasks,
	type DemoTaskTitles,
} from '#lib/business/demo-day.ts';
import { suggestTitles, type TitleRating } from '#lib/business/model/title-memory.ts';
import {
	normalizeTag,
	removeTagFromTasks,
	renameTagInTasks,
	toStoredTags,
} from '#lib/business/model/tags.ts';
import {
	prefillBudgetFor,
	summarizeBudgetHistory,
	type BudgetHistory,
} from '#lib/business/model/budget-memory.ts';
import {
	openConstraintsFor,
	summarizeDeclaredConstraints,
	type DeclaredConstraints,
	type OpeningConstraints,
} from '#lib/business/model/constraint-memory.ts';
import { getEffectiveDifficulty, isPinned } from '#lib/business/model/metric/calculation.ts';
import {
	summarizeDeferDestination,
	type DeferDestination,
} from '#lib/business/model/metric/defer-destination.ts';
import { fitFrom } from '#lib/business/model/causal-window.ts';
import { type CapacityPools, mapEffort, mapEnjoyability } from '#lib/business/model/zenith.ts';
import {
	createDebouncedWrite,
	type DebouncedWrite,
} from '#lib/business/store/debounced-write.svelte.ts';
import type {
	StorageReporter,
	StorageStatusStore,
} from '#lib/business/store/storage-status.svelte.ts';

const CONTEXT_KEY = Symbol();

/**
 * Reads the viewed day out of wherever the app keeps it (the URL, in this app).
 * Injected rather than imported so the store stays free of SvelteKit routing:
 * the caller owns the routing dependency, the store just observes a string.
 * Called inside a `$derived`, so any reactive source it reads is tracked.
 */
export type ReadDateParam = () => string | null;

/**
 * The example day's six titles when the visitor asked for it (`/?demo`), `null`
 * on their own day. One reader rather than a flag beside a title list: the copy
 * is presentation's (`demo-day.ts` says why), and a flag that can be true with no
 * titles to seed is a state nothing here could serve.
 * Read inside a `$derived`, like the date, so entering and leaving the demo
 * without a reload is a plain navigation.
 */
export type ReadDemoTitles = () => DemoTaskTitles | null;

/** business/AGENTS.md, "Task ids come from `nextTaskId` and nowhere else". */
function nextTaskId(tasks: readonly Task[]): number {
	return Math.max(Date.now(), ...tasks.map((task) => Math.floor(task.id) + 1));
}

/** Whether tomorrow already holds a row, for the carry count: the two fields
 *  `#toCarriedTask` copies verbatim — the copy takes a fresh id in the destination
 *  day's id space, so an id says nothing about where a row came from. */
function carriedIdentity(task: Pick<Task, 'title' | 'createdAt'>): string {
	return `${task.title}\n${task.createdAt}`;
}

/** What a task IS, stripped of the day it sat on. */
type TaskDefinition = Omit<Task, 'id' | 'createdAt' | 'completed'>;

/**
 * The one projection every import and every saved routine carries. Listed field
 * by field rather than omitted, because what a DAY owns has to stay behind —
 * `mustDoToday`, the id, the date, the checkbox — and a spread
 * would carry the next such field silently.
 */
function toTaskDefinition(task: TaskDefinition): TaskDefinition {
	return {
		title: task.title,
		physicalDifficulty: task.physicalDifficulty,
		mentalDifficulty: task.mentalDifficulty,
		enjoyment: task.enjoyment,
		importance: task.importance,
		tags: task.tags,
	};
}

/** What a day holds beside its tasks. */
interface DayConstraints extends OpeningConstraints {
	availableHours: number;
}

/** Whether a day a move created was given nothing since. By the sources and not the
 *  values: a carried one moves with the day it follows. */
const isAsCreated = (
	day: Pick<DailySession, 'availableHours' | 'switchCostSource' | 'poolsSource'>,
	created: DayConstraints,
) =>
	day.availableHours === created.availableHours &&
	day.switchCostSource !== undefined &&
	day.poolsSource !== undefined;

/**
 * The daily session as a shared reactive store: tasks, time budget, capacity
 * pools, flow observations, and their IndexedDB persistence. Created once in
 * the (app) layout via context — never at module level, so no state can leak
 * between SSR requests — and consumed by any page that needs live tasks
 * (main page, Energy Lab).
 *
 * Drain and rest measurements live in `EnergyObservationStore`: it is handed the
 * loaded day with its tasks, so none of the date-routing or auto-save machinery
 * here applies to them.
 */
export class SessionStore {
	// Assigned first thing in the constructor. The `!` is load-bearing: the
	// $derived fields below reference it in their initializers, and those are
	// lazy (never evaluated before the constructor body runs) — but TypeScript
	// checks declaration order, not laziness.
	#readDateParam!: ReadDateParam;
	#readDemoTitles!: ReadDemoTitles;
	#reporter!: StorageReporter;

	// ----- Daily session state -----
	#tasks = $state<Task[]>([]);
	// `null` is "this day has no hours of its own yet", which is what keeps a day
	// the user only browsed pristine: the prefill below answers for it, the
	// auto-save's dirty test reads this field, and the first edit assigns a number.
	#availableHours = $state<number | null>(null);
	// The same `null`, for the same reason, three more times: the carry-over below
	// answers for an untouched day (ROADMAP item 32).
	#switchCost = $state<number | null>(null);
	#cognitivePool = $state<number | null>(null);
	#physicalPool = $state<number | null>(null);
	#isLoading = $state(true);
	#yesterdaySession = $state<DailySession | null>(null);
	#routines = $state<SavedRoutine[]>([]);
	#flowObservations = $state<Persisted<FlowObservationRecord>[]>([]);
	// `$state` but not a SvelteMap: it is replaced wholesale when the read lands and
	// never mutated, so tracking the reference is the whole of it. Tracking it at all
	// matters because the banner's Retry lands a second read behind a form that is
	// already on screen, and a plain field would leave a list that had already asked
	// showing nothing until the next keystroke.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- read-only lookup, replaced not mutated
	#titleRatings = $state(new Map<string, TitleRating>());
	#budgetHistory = $state<BudgetHistory>(summarizeBudgetHistory([]));
	#declaredConstraints = $state.raw<DeclaredConstraints>(summarizeDeclaredConstraints([]));
	#tagVocabulary = $state<string[]>([]);

	// Session writes, counted per date. A reading held about a day OTHER than the
	// viewed one cannot key its freshness off that day's inputs — today → tomorrow
	// (edit it) → today reads identically — so it keys off the count for the day it
	// describes (`readDeferDestination`, ROADMAP item 21). Per date and not one
	// counter: today's own auto-save withdrew what tomorrow holds, which it cannot move.
	#writeGenerations = new SvelteMap<string, number>();

	// Session writes landed on a day already past. One counter and not a per-date
	// one, unlike the map above: its consumer reads EVERY finished day in a single
	// pass (`readStopObservations`), so any past-day write is a reason to re-read
	// and none of them can be told apart by the reading it withdraws.
	#pastWriteGeneration = $state(0);

	// Which date the in-memory state belongs to. Loads are async, so this lags
	// selectedDate during navigation — the auto-save guard uses it to avoid
	// persisting one day's tasks under another day's key.
	#loadedDate = $state<string | null>(null);

	// Whether the loaded date already has a persisted session. Auto-save skips
	// pristine days (so merely browsing future dates creates no records) but
	// keeps saving once a session exists (so deleting the last task persists).
	#loadedHadSession = $state(false);

	// The day's record as last read or saved, `null` where there is none: what an
	// untouched switch cost or pool field answers from.
	#storedDay = $state.raw<DailySession | null>(null);

	// The seeded example day is what is on screen. Not derivable from
	// `#demoTitles`: that says what the URL asked for, this says whether the seed
	// has happened, and the gap between them is a client-side arrival on `/?demo`
	// from a day that was already loaded.
	#isShowingDemo = $state(false);

	// Storage has been reached at all — set the moment `#boot` starts its reads,
	// and never by the demo, which skips them. A visitor who ARRIVED on `/?demo`
	// and then navigated to their own day has run no migration, read no routine
	// and folded no history prefill, so that day needs the whole boot rather than
	// a session read.
	#hasReadStorage = false;

	// The day's content as the last scheduled write left it, serialized — the
	// auto-save's "changed since" test. Set by a load too, so opening a day is not
	// an edit (but for a carried value that has moved, `#loadSession`), and `null`
	// while the day is pristine. A plain field and not `$state`: the effect that
	// compares it also assigns it.
	#scheduledContent: string | null = null;

	// Trailing-debounced auto-save, so a burst of edits collapses to one
	// IndexedDB put. Built in the constructor: it registers lifecycle hooks.
	#autoSave!: DebouncedWrite<DailySession>;

	// The URL is the single source of truth for the viewed day: /?date=YYYY-MM-DD
	// for any other day, plain / for today. Routes without a date param (Energy
	// Lab, calendar, …) always view today. Invalid dates fall back to today.
	#today = $derived(liveToday.value);
	#demoTitles = $derived(this.#readDemoTitles());
	// The demo ignores the date param: the example day is one fixture, and the date
	// it is shown under answers none of the questions the link exists to answer.
	#dateParam = $derived(this.#demoTitles === null ? this.#readDateParam() : null);
	#selectedDate = $derived(isISODate(this.#dateParam) ? this.#dateParam : this.#today);

	// Day modes: a past day is history you can correct but never defer from, a
	// future day a plan you can edit freely and never measure.
	#isViewingPast = $derived(this.#selectedDate < this.#today);
	#isViewingFuture = $derived(this.#selectedDate > this.#today);

	/** The layout's banner and `/`'s affordances: what the URL asked for. */
	get isDemo() {
		return this.#demoTitles !== null;
	}

	// The viewed day is the loaded one: the guard on every edit and on the
	// auto-save. Loads are async, so mid-navigation the in-memory day still belongs
	// to the previous date, and writing it under the incoming one would overwrite it.
	get #canEditPlan() {
		return this.#loadedDate === this.#selectedDate;
	}

	// What a day with no hours of its own opens on (ROADMAP item 16). Derived
	// rather than assigned at load, so every later day answers from the one held
	// fold. A past day gets nothing: a day the user did not plan has no budget, and
	// filling one in would be a claim about their history.
	#prefilledHours = $derived(
		this.#isViewingPast ? 0 : prefillBudgetFor(this.#budgetHistory, this.#selectedDate),
	);

	// What an untouched switch cost or pool field shows (business/AGENTS.md).
	#opening = $derived(
		openConstraintsFor(this.#storedDay, this.#declaredConstraints, this.#isViewingPast),
	);

	// Where a defer sends: the one definition, read by the move, by the preview and
	// by the freshness key the preview is held under (AGENTS.md R3).
	#deferDestinationDate = $derived(addDays(this.#selectedDate, 1));

	// Derived, not read in the effect: asking the map for a date it does not hold
	// tracks every write to it, and an unchanged key re-runs nothing.
	#yesterdayKey = $derived(this.destinationKeyFor(addDays(this.#today, -1)));

	// What tomorrow already holds, as the identities a carry would copy there.
	#destinationKey = $derived(this.destinationKeyFor(this.#deferDestinationDate));
	#destinationHolds = $state<string[]>([]);
	#destinationFor = $state<string | null>(null);

	#activeTasks = $derived(this.#tasks.filter((t) => !t.completed));
	// What one carry press moves — the count shown and the set written read this
	// one list (R3). The carry copies, so what stops a second press is what tomorrow
	// already holds; empty wherever the move itself would refuse, and while that
	// reading is stale, since offering an unanswered destination duplicates it.
	#carryableTasks = $derived.by(() => {
		if (!this.#canEditPlan || this.#isViewingPast || this.#isShowingDemo) return [];

		if (this.#destinationFor !== this.#destinationKey) return [];

		return this.#tasks.filter(
			(t) => !t.completed && !isPinned(t) && !this.#destinationHolds.includes(carriedIdentity(t)),
		);
	});

	// Capacity pools, sanitized (empty/invalid inputs → 0, i.e. no capacity)
	#pools = $derived({
		cognitiveHours: Math.max(0, Number(this.cognitivePool) || 0),
		physicalHours: Math.max(0, Number(this.physicalPool) || 0),
	});

	// business/model/AGENTS.md, "A plan for day D is fitted from logs dated strictly BEFORE D".
	#constantsFit = $derived(fitFrom(this.#flowObservations, this.#selectedDate));

	/** Logged but not yet counted — dated on or after the planned day. Both ⚡ lines
	 *  on /analytics say so rather than printing a total the fit did not use. */
	get pendingFlowLogCount() {
		return this.#constantsFit.pendingCount;
	}

	constructor(
		readDateParam: ReadDateParam,
		status: StorageStatusStore,
		readDemoTitles: ReadDemoTitles = () => null,
	) {
		this.#readDateParam = readDateParam;
		this.#readDemoTitles = readDemoTitles;

		// A failed read leaves #loadedDate null, which blocks the auto-save guard
		// forever — so this store is one the banner's retry has to cover.
		this.#reporter = status.register('session', () => this.retryLoad());

		this.#autoSave = createDebouncedWrite(
			async (session) => {
				const budgetsBefore = this.#budgetHistory;
				const declaredBefore = this.#declaredConstraints;
				const storedBefore = this.#storedDay;

				// Before the write and not after it: `#declare` compares against the
				// carry-over, and a value set back while the write is still landing would
				// read as untouched and then be answered by the value it took back.
				this.#hearConstraints(session);

				// Here for the same reason: a value the day has saved is its own from now on.
				if (session.date === this.#loadedDate) this.#storedDay = session;

				const declaredHere = this.#declaredConstraints;

				try {
					await this.#persistSession(session);
				} catch (error) {
					// Not saved after all, and kept it would outrank the record the day is
					// read from next. Unless something later has been heard meanwhile: both
					// prefills are heard together, so one of them tells.
					if (this.#declaredConstraints === declaredHere) {
						this.#declaredConstraints = declaredBefore;
						this.#budgetHistory = budgetsBefore;
					}

					if (this.#storedDay === session) this.#storedDay = storedBefore;

					throw error;
				}

				// Guard: a late flush of a previous date must not mark the currently
				// loaded (possibly pristine) day as having a session.
				if (session.date === this.#loadedDate) this.#loadedHadSession = true;
			},
			(error, session) => {
				logError('Failed to save session', error, {
					date: session.date,
				});

				this.#reporter.report('save-failed');
			},
		);

		onMount(() => {
			this.#boot();
		});

		// Yesterday is relative to the live clock and a tab can stay open across
		// midnight, so re-read it on every rollover rather than caching whichever
		// day the mount happened to see (the "import yesterday" action reads it), and
		// on every write that lands on it: a tag rename reaches it as an edit does.
		$effect(() => {
			void this.#yesterdayKey;

			if (this.#isLoading || this.#demoTitles) return;

			this.#readSession(addDays(this.#today, -1))
				.then((session) => (this.#yesterdaySession = session))
				// Decoration, not the viewed day: log it rather than raising the
				// banner, whose retry does not cover this read.
				.catch((e) => logError('Failed to load yesterday’s session', e));
		});

		// What tomorrow already holds, for the carry count. Re-read on that day's own
		// write generation, so today's auto-save cannot withdraw it — and not at all
		// once the carry has handed its destination write straight in.
		$effect(() => {
			const key = this.#destinationKey;

			if (this.#isLoading || this.#isShowingDemo || this.#isViewingPast) return;

			if (this.#destinationFor === key) return;

			this.#readSession(this.#deferDestinationDate)
				// Dropped once the key it was started for is no longer the one wanted, or
				// has been answered since — the carry handing in the record it has just
				// written, which no read started before it can improve on.
				.then((session) => {
					if (this.#destinationKey === key && this.#destinationFor !== key)
						this.#holdDestination(session?.tasks ?? [], key);
				})
				// The count is the carry's only guard, so a failed read leaves it
				// withdrawn: the control offers nothing rather than a second copy.
				.catch((e) => logError('Failed to read what tomorrow already holds', e));
		});

		// Reload whenever the viewed date changes, whatever triggered the
		// navigation (nav "Today" link, calendar deep-link, back/forward button,
		// switching to a route without a date param).
		$effect(() => {
			const demoTitles = this.#demoTitles;

			if (demoTitles) {
				// The date too, not only the seed: a tab left on the example day over
				// midnight advances `#selectedDate`, and a `#loadedDate` left behind it
				// makes `#canEditPlan` false — a demo nobody can poke at.
				if (!this.#isShowingDemo || this.#loadedDate !== this.#selectedDate) {
					this.#seedDemoDay(demoTitles);
				}

				return;
			}

			if (this.#isLoading) return;

			// Leaving the demo, not merely changing day: nothing has been read yet,
			// so the day needs boot's migrations and prefills and not just a session.
			if (!this.#hasReadStorage) this.#boot();
			// `#isShowingDemo` and not the dates: the seed set `#loadedDate` to the
			// viewed day, so a visitor who entered the demo from their OWN loaded day
			// leaves it with both dates already agreeing and the fixture still on
			// screen — no read would fire, and their day would never come back.
			else if (this.#isShowingDemo || this.#selectedDate !== this.#loadedDate) {
				this.#loadSession(this.#selectedDate);
			}
		});

		// Auto-save to IndexedDB on any day. Two guards: the day must be the loaded
		// one, and pristine never-saved days are skipped so browsing creates no
		// empty records.
		$effect(() => {
			// `#isShowingDemo`, not `#demoTitles`: leaving the demo drops the param
			// while the fixture is still in `#tasks`, and this effect ran in that gap
			// and saved it.
			if (this.#isShowingDemo) return;

			if (!this.#isLoading && this.#canEditPlan) {
				// The RAW field, never the prefill: a day whose hours the user has not
				// touched is pristine, so browsing ahead still creates no records.
				const dirty =
					this.#loadedHadSession ||
					this.#tasks.length > 0 ||
					this.#availableHours !== null ||
					this.#switchCost !== null ||
					this.#cognitivePool !== null ||
					this.#physicalPool !== null;

				// Cancelled, not merely skipped: an edit that empties a day again leaves
				// the payload from BEFORE it pending, and a flush (navigating off the
				// day arms one) would write that superseded state back as the day's
				// record — undoing the edit that cleaned it. And forgotten with it, or the
				// same edit made again reads as already scheduled and is never written.
				if (!dirty) {
					this.#autoSave.cancel();
					this.#scheduledContent = null;

					return;
				}

				// Snapshot inside the tracked effect, so deep task edits are seen.
				const content = this.#buildSessionContent();
				const fingerprint = JSON.stringify(content);

				// Opening a day re-runs this effect with content nobody changed, and
				// `updatedAt` alone would make that a write — one per visit, and on a
				// past day one `pastWriteGeneration` bump that re-folds the Lab's stop
				// observations. Compared against what was last SCHEDULED, not last
				// loaded, so an edit and its undo still write the undo back.
				if (fingerprint === this.#scheduledContent) return;

				this.#scheduledContent = fingerprint;

				this.#autoSave.schedule({
					...content,
					updatedAt: Date.now(),
				});
			}
		});

		// On returning to the tab, re-read the selected date so another tab's
		// writes are picked up. Only when nothing is pending: an edit of ours that
		// has not landed yet would be overwritten by the older stored day. (The
		// hidden half of this — flushing before a discard — is the writer's.)
		$effect(() => {
			const onVisibilityChange = () => {
				if (this.#demoTitles) return;

				if (!document.hidden && !this.#autoSave.pending) this.#loadSession(this.#selectedDate);
			};

			document.addEventListener('visibilitychange', onVisibilityChange);

			return () => document.removeEventListener('visibilitychange', onVisibilityChange);
		});
	}

	// Everything the app needs before it can show a day. Separate from onMount
	// because it is also the retry path: a boot that fails leaves the store
	// unable to load or save anything until it is run again.
	async #boot() {
		const demoTitles = this.#demoTitles;

		// The example day is served from the fixture alone: no migrations, no
		// repository reads, and so nothing that can fail into the banner.
		if (demoTitles) {
			this.#seedDemoDay(demoTitles);
			this.#isLoading = false;

			return;
		}

		// Before the first await, not in `finally`: `#loadSession` below moves
		// `#loadedDate`, which re-runs the day effect while boot is still in flight.
		this.#hasReadStorage = true;
		this.#booting = true;

		try {
			await initializeStorage();

			// Started here and awaited before the day, so it overlaps the two reads
			// below rather than landing behind the day it feeds: the budget an unseen
			// day opens on is on screen, and the constraints panel snapshots whether
			// that budget is 0 the moment the day lands (ROADMAP item 16).
			const prefills = this.#readHistoryPrefills();

			this.#routines = await this.#readRoutines();
			this.#flowObservations = await this.#readFlowObservations();
			await prefills;
			await this.#loadSession(this.#selectedDate);
		} catch (e) {
			logError('Failed to load from IndexedDB', e);
			this.#reporter.report('load-failed');
		} finally {
			this.#isLoading = false;
			this.#booting = false;
		}
	}

	// Every flow-observation read goes through here: the records feed the ϕ fit,
	// where one corrupt number would make every constant NaN (AGENTS.md R4).
	async #readFlowObservations(): Promise<Persisted<FlowObservationRecord>[]> {
		return sanitizeFlowObservations(await flowObservationRepository.$readAllFlowObservations());
	}

	/**
	 * Replace whatever day is on screen with the fixture. `#loadedDate` is set to
	 * the viewed day like a real load's, or `#canEditPlan` refuses every edit and
	 * the example day is a screenshot — the writes are refused one layer down
	 * instead (`#persistSession`).
	 */
	#seedDemoDay(titles: DemoTaskTitles) {
		// Before the flag: a pending edit is the visitor's own day, and `#persistSession` refuses under it.
		this.#autoSave.flush();
		this.#tasks = buildDemoTasks(titles, this.#selectedDate);
		this.#availableHours = DEMO_AVAILABLE_HOURS;
		this.#switchCost = DEMO_SWITCH_COST;
		this.#cognitivePool = DEMO_POOLS.cognitiveHours;
		this.#physicalPool = DEMO_POOLS.physicalHours;
		this.#loadedDate = this.#selectedDate;
		this.#loadedHadSession = false;
		this.#isShowingDemo = true;
	}

	// Every session read a day is LOADED from goes through here, so a new one
	// cannot quietly skip the validation (AGENTS.md R4). A day that fails it reads
	// as absent: the day loads empty, and the next edit overwrites the broken
	// record. `#rewriteTagInHistory` is the exception and says why it has to be: it
	// rewrites records rather than loading them, so it may not read through a rebuild.
	async #readSession(date: string): Promise<DailySession | null> {
		return sanitizeSession(await sessionRepository.$readSessionByDate(date));
	}

	// Every session write goes through here, so the generation above cannot be
	// forgotten at a new write site.
	async #persistSession(session: DailySession) {
		// Every session write, including the two that bypass the auto-save
		// (`#rewriteDay`, `#rewriteTagInHistory`): a fabricated task landing in a
		// real profile is the whole reason the demo is in memory.
		if (this.#isShowingDemo) return;

		await sessionRepository.$updateSession(session);
		this.#writeGenerations.set(session.date, this.writeGenerationFor(session.date) + 1);

		if (session.date < this.#today) this.#pastWriteGeneration += 1;
	}

	// The one session delete: the undo of a move that CREATED its destination, so a
	// day the user never opened is not left stored at a budget they never declared
	// (it would stand in the history every later prefill reads). Bumps the day's
	// generation like a write — the preview keyed on it must refresh — and never
	// meets a past day: the moves refuse there.
	async #deleteSession(date: string) {
		if (this.#isShowingDemo) return;

		await sessionRepository.$deleteSession(date);
		this.#writeGenerations.set(date, this.writeGenerationFor(date) + 1);
	}

	// What the carry count reads tomorrow as, under the generation it describes.
	#holdDestination(tasks: Task[], key: string) {
		this.#destinationHolds = tasks.map(carriedIdentity);
		this.#destinationFor = key;
	}

	/**
	 * The destination day as it stands, with the fallbacks the destination write
	 * uses — ONE definition for the move and for the preview it is shown under
	 * (AGENTS.md R3), so the two can never disagree about the day being sent to.
	 */
	async #readDestination(date: string) {
		const session = await this.#readSession(date);
		// `#opening` and `#declaredPools`, for the day at the other end: what it opens
		// on, and what this write may record for it.
		const opening = openConstraintsFor(session, this.#declaredConstraints, date < this.#today);

		const declaredPools: Partial<CapacityPools> =
			session && session.cognitivePool === undefined && session.physicalPool === undefined
				? {}
				: opening.pools;

		return {
			// Stored at all? A move into a day that is not creates it, and that day's
			// undo deletes it again rather than leave a record the user never made.
			exists: session !== null,
			tasks: session?.tasks ?? [],
			// A day this write creates is a day saved for a reason of its own, so it
			// records the hours it will open on — the rule the auto-save payload
			// follows. A 0 here would make the destination a STORED day at 0, which
			// no prefill may speak for (ROADMAP item 16).
			availableHours: session?.availableHours ?? prefillBudgetFor(this.#budgetHistory, date),
			...opening,
			declaredPools,
		};
	}

	/**
	 * What tomorrow already looks like, for the reading the advice card shows over
	 * its defer levers (ROADMAP item 21). Read-only — nothing here touches the
	 * destination record.
	 *
	 * `null` wherever the move would refuse, on the move's own guards: a reading
	 * about a day no button can send to is worse than no reading. A failed read is
	 * `null` too, on `#readHistoryPrefills`' policy — the advice it sits under is
	 * priced on today and still correct, so the line goes and the banner stays down.
	 */
	async readDeferDestination(): Promise<DeferDestination | null> {
		if (!this.#canEditPlan) return null;

		// A past day's tomorrow is another finished day.
		if (this.#isViewingPast) return null;

		// The example day reads nothing: this one would print the visitor's real
		// tomorrow under a banner saying the numbers are not theirs.
		if (this.#isShowingDemo) return null;

		// As the moves do, or the tile prints hours the defer would not write.
		this.#hearPendingEdit();

		try {
			const destination = await this.#readDestination(this.#deferDestinationDate);

			// Solved under the viewed day's fit: the constants are global, and refitting
			// them for tomorrow (which would allow today's ⚡ there) is a second window
			// definition for a reading that reports counts.
			return summarizeDeferDestination({
				...destination,
				constants: this.#constantsFit.constants,
				posterior: this.#constantsFit.posterior,
			});
		} catch (e) {
			logError('Failed to read the defer destination', e, {
				date: this.#selectedDate,
			});

			return null;
		}
	}

	// What each title was last rated and what each weekday is usually budgeted.
	// Its own failure surface: the form falls back to its 5/5/5 defaults and the
	// day to 0 hours, which is what both did before this existed — so a failure is
	// logged and never bannered, and the caught chain is what lets `#boot` await
	// this without a failed prefill taking the day down with it. The banner's
	// Retry does re-run it, via `#boot`, if it is raised for another read.
	#readHistoryPrefills(): Promise<void> {
		return readHistoryPrefills(this.#today)
			.then((prefills) => {
				this.#titleRatings = prefills.titleRatings;
				this.#budgetHistory = prefills.budgets;
				this.#declaredConstraints = prefills.constraints;
				this.#tagVocabulary = prefills.tags;
			})
			.catch((e) => logError('Failed to load history prefills', e));
	}

	// Both prefills are boot reads, and a day created or followed opens on them, so an
	// answer older than a day saved or read since would be shown there. Bounded at
	// today as the boot read is. Untracked: a flush runs this inside the day effect.
	#hearConstraints(session: DailySession) {
		untrack(() => {
			if (session.date > this.#today) return;

			this.#budgetHistory = summarizeBudgetHistory([session], this.#budgetHistory);

			this.#declaredConstraints = summarizeDeclaredConstraints(
				[session],
				this.#declaredConstraints,
			);
		});
	}

	// Before a move: tomorrow opens on hours, pools or a switch cost still inside the
	// debounce, too. With no edit pending the day ranks as it was last saved and not as now, or a
	// move out of it would outrank what another tab has declared there since.
	#hearPendingEdit() {
		this.#hearConstraints({
			...this.#buildSessionContent(),
			updatedAt: this.#autoSave.pending ? Date.now() : (this.#storedDay?.updatedAt ?? 0),
		});
	}

	// Routine tasks are imported straight into the live plan, so their numbers
	// get the same keep-and-clamp as session tasks (AGENTS.md R4).
	async #readRoutines(): Promise<SavedRoutine[]> {
		return sanitizeRoutines(await routineRepository.$readAllRoutines());
	}

	// Serializes #boot: a double-press would interleave two boots over the same
	// state. Not $state — nothing renders it.
	#booting = false;

	/**
	 * Re-run the initial read — registered as the banner's retry action. Back to
	 * loading while it runs, so the stale day on screen is not read as loaded.
	 */
	retryLoad() {
		if (this.#booting) return;

		this.#isLoading = true;
		this.#boot();
	}

	/** Rated titles a part-typed one could be naming; empty until it is a query. */
	suggestTitles(query: string): TitleRating[] {
		return suggestTitles(this.#titleRatings, query);
	}

	/** Every rated title, for a reading that ranks them rather than matching one. */
	get titleRatings(): Map<string, TitleRating> {
		return this.#titleRatings;
	}

	/** Every tag the stored days carry — the tag field's `<datalist>`. */
	get tagVocabulary(): string[] {
		return this.#tagVocabulary;
	}

	/** Everything a session write records except `updatedAt` — ONE definition for
	 *  the auto-save payload and for the baseline it is compared against, so the two
	 *  cannot disagree about what "unchanged" means (AGENTS.md R3). */
	#buildSessionContent(): Omit<DailySession, 'updatedAt'> {
		return {
			date: this.#selectedDate,
			tasks: $state.snapshot(this.#tasks),
			// The effective hours, so a day saved for another reason records the
			// budget it was showing while that happened.
			availableHours: this.availableHours,
			switchCost: this.switchCost,
			cognitivePool: this.#declaredPools.cognitiveHours,
			physicalPool: this.#declaredPools.physicalHours,
			switchCostSource: this.#switchCost === null ? this.#opening.switchCostSource : undefined,
			poolsSource:
				this.#cognitivePool === null && this.#physicalPool === null
					? this.#opening.poolsSource
					: undefined,
		};
	}

	/** Write an edit still inside the auto-save's debounce now, as a page is left. */
	flushPendingEdit() {
		this.#autoSave.flush();
	}

	async #loadSession(date: string) {
		// A pending debounced save may belong to the previous date — flush before
		// loading so a quick date switch can't drop the edit (the payload carries
		// its own date, so a late flush is always safe).
		this.#autoSave.flush();

		try {
			const session = await this.#readSession(date);

			if (date !== this.#selectedDate) return; // navigated again mid-load

			if (session) {
				this.#tasks = session.tasks;
				this.#availableHours = session.availableHours;
				this.#hearConstraints(session);
			} else {
				// No data for this date: nothing here is answered, so the day shows what
				// its weekday usually gets and how the last stored day worked, until the
				// user says otherwise.
				this.#tasks = [];
				this.#availableHours = null;
			}

			this.#storedDay = session;
			this.#switchCost = null;
			this.#cognitivePool = null;
			this.#physicalPool = null;
			this.#loadedHadSession = Boolean(session);
			this.#loadedDate = date;
			this.#isShowingDemo = false;

			// After the fields above, and through the same builder the effect uses, so
			// the baseline is what the auto-save would write for the day just read — but
			// for the values it only carried, as recorded: where a later declaration has
			// moved them, the day is stored on what it now opens on.
			this.#scheduledContent = JSON.stringify({
				...this.#buildSessionContent(),
				...(session?.switchCostSource && {
					switchCost: session.switchCost,
				}),
				...(session?.poolsSource && {
					cognitivePool: session.cognitivePool,
					physicalPool: session.physicalPool,
				}),
			});

			// Reading again worked, so the day is no longer unreachable — this is
			// what makes a load failure recover on the next date change too.
			this.#reporter.clearLoadFailure();
		} catch (e) {
			logError('Failed to load session', e, {
				date,
			});

			this.#reporter.report('load-failed');
		}
	}

	// ----- Read access -----

	get tasks() {
		return this.#tasks;
	}
	get activeTasks() {
		return this.#activeTasks;
	}
	get carryableCount(): number {
		return this.#carryableTasks.length;
	}
	get isLoading() {
		return this.#isLoading;
	}
	get today() {
		return this.#today;
	}
	get selectedDate() {
		return this.#selectedDate;
	}
	/** Which stored day the in-memory values belong to — lags `selectedDate` while a
	 *  day loads, and null while the example day shows, so it is the signal for
	 *  "these hours describe this day". */
	get loadedDate() {
		return this.#isShowingDemo ? null : this.#loadedDate;
	}
	/** The day a defer sends to — `readDeferDestination`'s subject, and what the
	 *  reading's holder keys its freshness on. */
	get deferDestinationDate() {
		return this.#deferDestinationDate;
	}
	/** The hours that day opens on while it has no record. */
	get deferDestinationHours() {
		return prefillBudgetFor(this.#budgetHistory, this.#deferDestinationDate);
	}
	/** The switch cost and pools it opens on where it set none, stored or not. */
	get deferDestinationConstraints() {
		const { switchCost, pools } = this.#declaredConstraints;

		return {
			switchCost,
			pools,
		};
	}
	/** How many session records have been written for `date` — the freshness key for
	 *  a reading about a day other than the viewed one (`readDeferDestination`). */
	writeGenerationFor(date: string): number {
		return this.#writeGenerations.get(date) ?? 0;
	}
	/** What a reading ABOUT `date` is held fresh under, for the two stores that hold
	 *  one (AGENTS.md R3). It cannot be a fingerprint over the VIEWED day's inputs:
	 *  today → tomorrow (edit it) → today reads identically while the day the reading
	 *  describes has moved. Keyed on the subject day's write count instead, which is
	 *  every part of it but what other days decide: the hours of a day with no record
	 *  (`deferDestinationHours`) and the constraints it carries (`deferDestinationConstraints`). */
	destinationKeyFor(date: string): string {
		return `${date}#${this.writeGenerationFor(date)}`;
	}
	/** How many session records have been written for days already past — the
	 *  freshness key for a reading that folds all of them at once (the Lab's λ₀
	 *  fit), which any write to a past day can move. */
	get pastWriteGeneration() {
		return this.#pastWriteGeneration;
	}
	get isViewingPast() {
		return this.#isViewingPast;
	}
	get isViewingFuture() {
		return this.#isViewingFuture;
	}
	get yesterdaySession() {
		return this.#yesterdaySession;
	}
	get routines() {
		return this.#routines;
	}
	get flowObservations() {
		return this.#flowObservations;
	}
	get pools() {
		return this.#pools;
	}
	get constantsFit() {
		return this.#constantsFit;
	}
	get userConstants() {
		return this.#constantsFit.constants;
	}

	// ----- Budget scalars (settable so inputs can two-way bind) -----

	/** The day's hours: the user's own where there are any, the weekday's usual
	 *  reading where the day has none (ROADMAP item 16). */
	/**
	 * What one of the four constraint fields holds after the user sets it: `null`
	 * while it still says what it was already showing. `NumberInput` reports on blur
	 * whether or not the value moved, so without this a tab through the panel
	 * declares the day and stores it — the phantom session the prefill's `null`
	 * exists to prevent (business/AGENTS.md).
	 */
	#declare(value: number, prefilled: number): number | null {
		return value === prefilled ? null : value;
	}

	get availableHours() {
		return this.#availableHours ?? this.#prefilledHours;
	}
	set availableHours(v: number) {
		this.#availableHours = this.#declare(v, this.#prefilledHours);
	}
	get switchCost() {
		return this.#switchCost ?? this.#opening.switchCost;
	}
	set switchCost(v: number) {
		this.#switchCost = this.#declare(v, this.#opening.switchCost);
	}

	/** The pools a write records: none for a stored day that never declared them,
	 *  because `constraint-memory.ts` reads the latest day carrying both fields as
	 *  the standing declaration, and the constants written here would outrank the
	 *  user's own older one. A day the write CREATES records what it opens on, the
	 *  rule its hours follow. */
	get #declaredPools(): Partial<CapacityPools> {
		const isStoredWithout =
			this.#storedDay !== null &&
			this.#storedDay.cognitivePool === undefined &&
			this.#storedDay.physicalPool === undefined;

		if (isStoredWithout && this.#cognitivePool === null && this.#physicalPool === null) return {};

		return {
			cognitiveHours: this.cognitivePool,
			physicalHours: this.physicalPool,
		};
	}

	get cognitivePool() {
		return this.#cognitivePool ?? this.#opening.pools.cognitiveHours;
	}
	set cognitivePool(v: number) {
		this.#cognitivePool = this.#declare(v, this.#opening.pools.cognitiveHours);
	}
	get physicalPool() {
		return this.#physicalPool ?? this.#opening.pools.physicalHours;
	}
	set physicalPool(v: number) {
		this.#physicalPool = this.#declare(v, this.#opening.pools.physicalHours);
	}

	// ----- Task mutations -----

	addTask(taskData: {
		title: string;
		physicalDifficulty: number;
		mentalDifficulty: number;
		enjoyment: number;
		mustDoToday?: boolean;
		importance?: TaskImportance;
		tags?: string[];
	}) {
		if (!this.#canEditPlan) return;

		// The form always answers the tag question, with `[]` when the user typed
		// none — which is not a field to store.
		const { tags: typed, ...definition } = taskData;
		const tags = toStoredTags(typed);

		this.#tasks = [
			{
				id: nextTaskId(this.#tasks),
				...definition,
				...(tags && {
					tags,
				}),
				createdAt: this.#selectedDate,
				completed: false,
			},
			...this.#tasks,
		];
	}

	// Completion can be toggled on ANY day — forgetting to check a task off
	// before midnight shouldn't falsify history.
	toggleTask(id: number) {
		// Same guard as the auto-save effect: loads are async, so mid-navigation
		// the in-memory tasks still belong to the previous day and writing them
		// under #selectedDate would overwrite the incoming day with them.
		if (this.#loadedDate !== this.#selectedDate) return;

		this.#tasks = this.#tasks.map((t) =>
			t.id === id
				? {
						...t,
						completed: !t.completed,
					}
				: t,
		);
	}

	/**
	 * Remove a task and hand back the way to put it back — the ✕ deletes at once and
	 * the page offers an undo for as long as its toast lives (`removeTaskWithUndo`).
	 * The undo is a closure because only the store knows what restoring means: the
	 * row's position, and the day it was removed from.
	 */
	removeTask(id: number): { task: Task; undo: () => void } | undefined {
		if (!this.#canEditPlan) return undefined;

		const index = this.#tasks.findIndex((t) => t.id === id);

		if (index === -1) return undefined;

		const task = this.#tasks[index];
		const loadedDate = this.loadedDate;

		this.#tasks = this.#tasks.filter((t) => t.id !== id);

		return {
			task,
			undo: () => {
				// A toast outlives a navigation: onto another day or the day whose load has
				// not landed (autosaved there), into or out of the example day, or onto a
				// reseeded one, whose ids repeat (shown twice).
				if (
					this.#loadedDate !== this.#selectedDate ||
					this.loadedDate !== loadedDate ||
					this.#tasks.some((t) => t.id === task.id)
				)
					return;

				// Its original id: `nextTaskId` is monotonic, so a task added in between
				// cannot have taken it, and the drain log that outlives a task
				// re-attaches to the row that produced it.
				this.#tasks = [...this.#tasks.slice(0, index), task, ...this.#tasks.slice(index)];
			},
		};
	}

	// Serializes moveTaskToTomorrow and carryUnfinishedToTomorrow: two overlapping
	// moves would each read-modify-write tomorrow's record and the second would
	// drop the first's task. Not $state — nothing renders it.
	#moving = false;

	// Definition and provenance only: a fresh id in the destination day's id space
	// (observation joins are per-date, so the old id keeps its ⚡ and 🪫 here — the
	// measurements stay with the day that took them) and no `mustDoToday`, a
	// statement about today rather than about the task. `importance` DOES travel,
	// for the same reason the sliders do: it is part of what the task is, not of
	// which day it sits on. `createdAt` travels verbatim so the slide badge keeps counting.
	#toCarriedTask(proxied: Task, id: number): Task {
		// `tags` is a nested array: IndexedDB's structured clone throws DataCloneError on a Proxy.
		const task = $state.snapshot(proxied);

		return {
			id,
			title: task.title,
			physicalDifficulty: task.physicalDifficulty,
			mentalDifficulty: task.mentalDifficulty,
			enjoyment: task.enjoyment,
			createdAt: task.createdAt,
			completed: false,
			...(task.importance && {
				importance: task.importance,
			}),
			...(task.tags && {
				tags: task.tags,
			}),
		};
	}

	/**
	 * Move one active task to tomorrow's plan: copy it there, then DROP it here —
	 * the advisor's lever is "suppose this task were not on today's list", and a
	 * row left behind would hold the day's completion under 100% for taking the
	 * advice. The carry copies instead, because the day it left still has to work
	 * them (business/AGENTS.md). The destination write is a read-modify-write
	 * against tomorrow's stored session. Ordered so the failure mode is a visible
	 * duplicate, never a vanished task: the local drop (persisted by auto-save)
	 * happens only after the destination write lands. Returns its way back, as the
	 * carry does — the lever's toast runs it.
	 */
	async moveTaskToTomorrow(id: number): Promise<Undo | undefined> {
		if (!this.#canEditPlan) return undefined;

		// A past day's tomorrow is another finished day.
		if (this.#isViewingPast) return undefined;

		// Refused rather than merely unpersisted: `#persistSession` would drop the
		// destination write and this would still report a move, and drop the task.
		if (this.#isShowingDemo) return undefined;

		if (this.#moving) return undefined;

		// The index too: the undo puts the row back where it was, as `removeTask` does.
		const index = this.#tasks.findIndex((t) => t.id === id);
		const task = this.#tasks[index];

		// A completed task IS history: it was worked here, so there is nothing to send on.
		if (!task || task.completed || isPinned(task)) return undefined;

		this.#moving = true;
		this.#hearPendingEdit();

		const tomorrow = this.#deferDestinationDate;
		const date = this.#selectedDate;

		try {
			const written = await this.#rewriteDay(tomorrow, (tasks) => [
				this.#toCarriedTask(task, nextTaskId(tasks)),
				...tasks,
			]);

			this.#tasks = this.#tasks.filter((t) => t.id !== id);

			const restored = $state.snapshot(task);

			return () =>
				this.#undoCarryOf(date, tomorrow, [written.tasks[0].id], written, (tasks) => [
					...tasks.slice(0, index),
					restored,
					...tasks.slice(index),
				]);
		} catch (e) {
			logError('Failed to move task to tomorrow', e, {
				date: this.#selectedDate,
			});

			this.#reporter.report('save-failed');

			return undefined;
		} finally {
			this.#moving = false;
		}
	}

	/**
	 * `moveTaskToTomorrow` for every task `carryableCount` counts, in ONE
	 * destination write: a loop over the single move cannot work — its latch
	 * refuses every call after the first. A COPY: the day it left keeps its rows,
	 * which is what stops the count offering them again (`#carryableTasks`).
	 */
	async carryUnfinishedToTomorrow(): Promise<Undo | undefined> {
		if (this.#moving) return undefined;

		// Empty under every guard the single move checks, so this is those guards too.
		const tasks = this.#carryableTasks;

		if (tasks.length === 0) return undefined;

		this.#moving = true;
		this.#hearPendingEdit();

		const tomorrow = this.#deferDestinationDate;
		const date = this.#selectedDate;

		try {
			const written = await this.#rewriteDay(tomorrow, (stored) => {
				let id = nextTaskId(stored);

				return [...tasks.map((t) => this.#toCarriedTask(t, id++)), ...stored];
			});

			const carried = written.tasks.slice(0, tasks.length);

			// Handed straight in rather than re-read: between the write and the
			// re-read the count would offer the same rows again, and a second press
			// is a second copy.
			this.#holdDestination(written.tasks, this.destinationKeyFor(tomorrow));

			return () =>
				this.#undoCarryOf(
					date,
					tomorrow,
					carried.map((t) => t.id),
					written,
				);
		} catch (e) {
			logError('Failed to carry unfinished tasks to tomorrow', e, {
				date: this.#selectedDate,
			});

			this.#reporter.report('save-failed');

			return undefined;
		} finally {
			this.#moving = false;
		}
	}

	// Puts the source day back the way its move left it, then takes the copies out
	// of tomorrow — the move's own order, so the failure mode is again a visible
	// duplicate and never a vanished task. Only the single move HAS a source half:
	// it drops its row, so it hands in the fold that re-splices it, and the carry —
	// which left its day untouched — hands in none.
	//
	// The toast outlives a click on another day, so each half lands on the day the
	// undo NAMES: the source in `#tasks` while it is the loaded day (the auto-save
	// persists it) and in its own record otherwise; the destination's record always,
	// and `#tasks` with it when that is the day being looked at, or the auto-save
	// puts the copies straight back. A destination the move CREATED and nothing else
	// has reached since is deleted whole (`#deleteSession`, on why); one that holds
	// anything else — a task, hours other than what the move wrote (`written`), or a
	// switch cost or pools set there — is rewritten.
	async #undoCarryOf(
		date: string,
		tomorrow: string,
		copyIds: number[],
		written: DayConstraints & { exists: boolean },
		restoreSource?: (tasks: Task[]) => Task[],
	) {
		// The moves' own two refusals: the example day reads and writes no storage.
		if (this.#isShowingDemo || this.#moving) return;

		// Which day the tasks in memory are, if the two dates have settled at all.
		// Re-read after the awaits: a navigation landing mid-write must not have the
		// other day's rows folded into it.
		const dayOnScreen = () => (this.#loadedDate === this.#selectedDate ? this.#loadedDate : null);
		const isSourceOnScreen = dayOnScreen() === date;

		this.#moving = true;

		if (restoreSource && isSourceOnScreen) this.#tasks = restoreSource(this.#tasks);

		try {
			// Leaving a day flushes the auto-save (`#loadSession`): its record holds what the move left.
			if (restoreSource && !isSourceOnScreen) await this.#rewriteDay(date, restoreSource);

			await this.#rewriteDay(tomorrow, (tasks, stored) => {
				const kept = tasks.filter((t) => !copyIds.includes(t.id));
				// The screen before the record: an edit inside the debounce is only there.
				const current = dayOnScreen() === tomorrow ? this.#buildSessionContent() : stored;
				const isDeleting = !written.exists && kept.length === 0 && isAsCreated(current, written);

				// Both in one synchronous step, before the write: an auto-save scheduled
				// between them flushes the half-undone day back. A deleted record leaves the
				// day reading as the unseen day it is again — `#loadSession`'s absent branch,
				// minus `#tasks`, already filtered — and any field left standing satisfies
				// the dirty test and re-creates the record at a budget nobody declared.
				if (dayOnScreen() === tomorrow) {
					this.#tasks = this.#tasks.filter((t) => !copyIds.includes(t.id));

					if (isDeleting) {
						this.#availableHours = null;
						this.#switchCost = null;
						this.#cognitivePool = null;
						this.#physicalPool = null;
						this.#storedDay = null;
						this.#loadedHadSession = false;
					}
				}

				return isDeleting ? null : kept;
			});
		} catch (e) {
			logError('Failed to undo the carry', e, {
				date,
			});

			this.#reporter.report('save-failed');
		} finally {
			this.#moving = false;
		}
	}

	// A whole-day write outside the auto-save — business/AGENTS.md, "Three writers carry
	// the whole day". `fold` runs synchronously between the read and the write; `null`
	// deletes the record.
	async #rewriteDay(
		date: string,
		fold: (tasks: Task[], day: DayConstraints) => Task[] | null,
	): Promise<DayConstraints & { exists: boolean; tasks: Task[] }> {
		const day = await this.#readDestination(date);
		const tasks = fold(day.tasks, day);

		if (tasks === null) {
			await this.#deleteSession(date);
		} else {
			await this.#persistSession({
				date,
				tasks,
				availableHours: day.availableHours,
				switchCost: day.switchCost,
				cognitivePool: day.declaredPools.cognitiveHours,
				physicalPool: day.declaredPools.physicalHours,
				switchCostSource: day.switchCostSource,
				poolsSource: day.poolsSource,
				updatedAt: Date.now(),
			});
		}

		return {
			...day,
			tasks: tasks ?? [],
		};
	}

	updateTask(
		id: number,
		changes: Partial<
			Pick<
				Task,
				| 'title'
				| 'physicalDifficulty'
				| 'mentalDifficulty'
				| 'enjoyment'
				| 'mustDoToday'
				| 'importance'
				| 'tags'
			>
		>,
	) {
		if (!this.#canEditPlan) return;

		this.#tasks = this.#tasks.map((t) => {
			if (t.id !== id) return t;

			const updated = {
				...t,
				...changes,
			};

			// Rebuilt without the key rather than spread as `[]`: an edit that clears
			// every tag stores no field at all. An edit that mentions no tag at all
			// keeps the task's own.
			if ('tags' in changes) {
				const tags = toStoredTags(changes.tags);

				if (tags) updated.tags = tags;
				else delete updated.tags;
			}

			return updated;
		});
	}

	// Import a specific day's tasks (stripped to their definition) into the
	// viewed day. Returns the imported count so the UI can react to empty days.
	async importFromDate(date: string): Promise<number> {
		// Their own tasks, read out of IndexedDB into the fixture: the example day
		// imports from nowhere.
		if (this.#isShowingDemo) return 0;

		try {
			const session = await this.#readSession(date);

			// The count the header reports is what actually landed, not what was read:
			// the await above outlives a date change, and `importTasks` then refuses.
			return this.importTasks(session?.tasks ?? []);
		} catch (e) {
			logError('Failed to load session for import', e, {
				date,
			});

			// 0 makes the header say "No tasks on that date", which is a claim about
			// the user's data that this failure cannot support. A failed read is
			// retryable, so raise the banner and let the count stay 0.
			this.#reporter.report('load-failed');

			return 0;
		}
	}

	/** Returns how many landed, so a caller reporting a count reports the truth. */
	importTasks(imported: TaskDefinition[]): number {
		if (!this.#canEditPlan) return 0;

		let id = nextTaskId(this.#tasks);

		const newTasks = imported.map((t) => ({
			...toTaskDefinition(t),
			id: id++,
			createdAt: this.#selectedDate,
			completed: false,
		}));

		this.#tasks = [...newTasks, ...this.#tasks];

		return newTasks.length;
	}

	// ----- Flow observations (model personalization) -----

	/** One task's ⚡ measurement for a day, or undefined. One per (task, date) by
	 *  construction — `$createOrUpdateFlowObservation` upserts on that key. */
	#flowLogFor(taskId: number, date: string) {
		return this.#flowObservations.find((o) => o.taskId === taskId && o.date === date);
	}

	/**
	 * One day's ⚡ readings in MINUTES, per task — what the row's badge shows and
	 * what its editor opens on. Minutes rather than `phiHours` because minutes is
	 * the unit the measurement is taken and shown in; hours is the fit's (MATH.md
	 * §2), and this converts between them the way `logFlow`'s `minutes / 60` does
	 * backwards — the only two places either direction is spelled.
	 *
	 * Takes the day for the reason `drainLogsOn` does: the main page renders any
	 * date, and a row must show the measurement of the day it is showing.
	 *
	 * A plain `Map`, not a `SvelteMap`: rebuilt on every read from `$state`
	 * observations, so the reactivity is already the array's.
	 */
	flowMinutesOn(date: string): ReadonlyMap<number, number> {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- derived, never mutated
		const byTask = new Map<number, number>();

		for (const log of this.#flowObservations) {
			if (log.date !== date) continue;

			byTask.set(log.taskId, Math.round(log.phiHours * 60));
		}

		return byTask;
	}

	// Log a measured "minutes until flow" for a task: upserts an (E, β, ϕ) data
	// point that personalizes the model constants, keyed by (task, date), which
	// is also the ⚡ badge the row reads back. Re-logging the same task on the
	// same day REPLACES the earlier measurement (typo correction).
	//
	// Stamped with the VIEWED day, not the live clock. A first measurement is
	// refused only ahead of today — a day nobody has worked yet; a correction
	// re-describes a measurement that exists, on any day.
	// The guard is here rather than only in the UI because the date is the store's.
	async logFlow(id: number, minutes: number) {
		// The example day's tasks are fabricated, so a ϕ measurement against one
		// would enter the visitor's own fit. Here and not at the call sites: the
		// planner hides the affordance, the Energy Lab renders this same day and
		// does not.
		if (this.#isShowingDemo) return;

		// Same guard as toggleTask: mid-navigation the task, its title and its
		// covariates are the previous day's, and the record stamps #selectedDate.
		if (this.#loadedDate !== this.#selectedDate) return;

		const task = this.#tasks.find((t) => t.id === id);

		if (!task) return;

		const date = this.#selectedDate;
		const existing = this.#flowLogFor(id, date);

		if (date > this.#today && !existing) return;

		// A CORRECTION keeps what the record froze; only a first measurement derives it.
		// The rule is about the correction and not the address it arrived by,
		// so the row obeys it as much as `editFlowLog` does: the covariates were captured
		// when the measurement was taken, and re-deriving them here would let a difficulty
		// raised on Friday re-price what Monday measured — including on a save that changes
		// nothing but re-submits the same number.
		const measured = existing ?? {
			taskTitle: task.title,
			difficulty: getEffectiveDifficulty(task),
			enjoyment: task.enjoyment,
			E: mapEffort(getEffectiveDifficulty(task)),
			beta: mapEnjoyability(task.enjoyment),
		};

		try {
			await flowObservationRepository.$createOrUpdateFlowObservation({
				date,
				taskId: id,
				taskTitle: measured.taskTitle,
				difficulty: measured.difficulty,
				enjoyment: measured.enjoyment,
				E: measured.E,
				beta: measured.beta,
				phiHours: minutes / 60,
			});

			// The re-read IS the badge: it lands only once the write did, so the row
			// never shows success for a failed persist.
			this.#flowObservations = await this.#readFlowObservations();
		} catch (e) {
			logError('Failed to save flow observation', e);
			this.#reporter.report('save-failed');
		}
	}

	// Correct one measurement by its RECORD rather than by its row (2026-08-10). The
	// analytics history shows every day at once and therefore views none of them, so it
	// has neither a viewed day to stamp nor that day's task to read — and needs neither,
	// because a correction rewrites only what the user measured.
	//
	// Through the repository's edit-by-id and NOT through `logFlow`'s upsert with the
	// record spread back in: those differ exactly when the record has been deleted since
	// the list read it, where the upsert's not-found branch would re-insert it with a
	// fresh stamp. `$updateFlowObservation` no-ops instead.
	async editFlowLog(recordId: number, minutes: number) {
		try {
			await flowObservationRepository.$updateFlowObservation(recordId, {
				phiHours: minutes / 60,
			});

			this.#flowObservations = await this.#readFlowObservations();
		} catch (e) {
			logError('Failed to save flow observation', e);
			this.#reporter.report('save-failed');
		}
	}

	// Remove one measured data point; the constants refit automatically since
	// they are derived from the observations, and so does the ⚡ badge of whatever
	// day it belonged to.
	//
	// Hands back the way to put it back, as `removeTask` does: the list's ✕ drops the
	// measurement at once and offers an undo for as long as its toast lives
	// (`removeLogWithUndo`). A closure, because only the store knows what restoring
	// means — the whole record under the id and stamp it was dropped with, a re-log
	// being a second measurement rather than the same one.
	//
	// Nothing to offer back in two cases, and `undefined` says so for both: a record
	// this store does not hold (a second click on a ✕ whose row is already gone, which
	// must not delete blind either), and a delete that failed — the record is still
	// there, and the banner already says the write did not land.
	async deleteFlowLog(id: number): Promise<Undo | undefined> {
		const dropped = this.#flowObservations.find((observation) => observation.id === id);

		if (!dropped) return undefined;

		// Snapshotted before the delete, for the reason every write out of a store's
		// state is: what reaches IndexedDB must be a plain record, not a proxy.
		const record = $state.snapshot(dropped);

		try {
			await flowObservationRepository.$deleteFlowObservation(id);
			this.#flowObservations = await this.#readFlowObservations();
		} catch (e) {
			logError('Failed to delete flow observation', e);
			this.#reporter.report('save-failed');

			return undefined;
		}

		return () => this.#restoreFlowLog(record);
	}

	async #restoreFlowLog(record: Persisted<FlowObservationRecord>) {
		try {
			await flowObservationRepository.$restoreFlowObservation(record);
			this.#flowObservations = await this.#readFlowObservations();
		} catch (e) {
			logError('Failed to restore flow observation', e);
			this.#reporter.report('save-failed');
		}
	}

	// Drop the ⚡ measurement a row is showing. The same delete as above, addressed
	// the way a row can address it — by its task — since the row has no record id and
	// (taskId, date) is what the log is keyed by anyway. The VIEWED day's, for the
	// reason logFlow gives: the reading a past row shows is that day's observation,
	// and dropping what is on screen is the one thing every row can do.
	//
	// The undo comes back out with it, on the same contract: the address a drop arrived
	// by is no reason for it to be reversible on one screen and permanent on the other.
	async clearFlowLog(id: number): Promise<Undo | undefined> {
		const record = this.#flowLogFor(id, this.#selectedDate);

		if (!record) return undefined;

		return this.deleteFlowLog(record.id);
	}

	// Delete all measured data points → model reverts to the article defaults.
	async resetFlowLogs() {
		try {
			await flowObservationRepository.$deleteAllFlowObservations();
			this.#flowObservations = [];
		} catch (e) {
			logError('Failed to reset flow observations', e);
			this.#reporter.report('save-failed');
		}
	}

	/**
	 * One tag rewritten everywhere it was ever used — every stored day, the loaded
	 * one, and every saved routine. The two verbs below differ in the fold and in
	 * what they leave `#tagVocabulary`; everything else is this method.
	 *
	 * Raw in, raw out: `sanitizeSession` and `sanitizeRoutines` rebuild a record
	 * field by field, so writing either one's output back would drop whatever a
	 * future field adds — the same failure mode as the whole-day write sites
	 * (business/AGENTS.md).
	 */
	async #rewriteTagInHistory(
		fold: <T extends { tags?: string[] }>(tasks: T[]) => T[],
	): Promise<boolean> {
		// The fixture's tasks carry tags, and this write never goes near the viewed
		// day's guards — so it is refused here, like every other write.
		if (this.#isShowingDemo) return false;

		try {
			// Unbounded in both directions: `moveTaskToTomorrow` puts tagged tasks on
			// future days, which would otherwise keep the old spelling.
			const sessions = await sessionRepository.$readSessionsByDateRange(
				BEFORE_ANY_DATE,
				AFTER_ANY_DATE,
			);

			for (const session of sessions) {
				// The one field this fold reads, checked rather than trusted: the read is
				// raw, `$importAllStores` puts a restored record back unvalidated, and a
				// day whose `tasks` is not an array would throw with half the days
				// already written — a rewrite no retry could ever finish (AGENTS.md R4).
				if (!Array.isArray(session.tasks)) continue;

				const tasks = fold(session.tasks);

				if (tasks === session.tasks) continue;

				await this.#persistSession({
					...session,
					tasks,
				});
			}

			// Raw here too, and for the same reason `sanitizeRoutines` is skipped.
			for (const routine of await routineRepository.$readAllRoutines()) {
				if (!Array.isArray(routine.tasks)) continue;

				const tasks = fold(routine.tasks);

				if (tasks === routine.tasks) continue;

				await routineRepository.$updateRoutine({
					...routine,
					tasks,
				});
			}

			// The menu renders this list and `importRoutine` reads it, so a rewrite
			// that stopped at storage hands the old tag back until the next reload.
			this.#routines = await this.#readRoutines();

			// Last, and after every write: the loaded day is held in memory the whole
			// time /analytics is open, so a rewrite that stopped at storage is undone
			// by the next auto-save — but a fold applied before a write that then threw
			// would persist a tag the banner has just said was not saved.
			this.#tasks = fold(this.#tasks);

			return true;
		} catch (e) {
			logError('Failed to rewrite a tag', e);
			this.#reporter.report('save-failed');

			return false;
		}
	}

	/** Respell one tag everywhere it was ever used — the analytics card's rename.
	 *  Merging onto a tag already in use is allowed and folds the two. */
	async renameTag(from: string, to: string): Promise<boolean> {
		const oldTag = normalizeTag(from);
		const newTag = normalizeTag(to);

		if (newTag.length === 0 || oldTag === newTag) return false;

		if (!(await this.#rewriteTagInHistory((tasks) => renameTagInTasks(tasks, oldTag, newTag))))
			return false;

		this.#tagVocabulary = [
			// eslint-disable-next-line svelte/prefer-svelte-reactivity -- spread straight back out, never held
			...new Set(this.#tagVocabulary.map((tag) => (tag === oldTag ? newTag : tag))),
		].sort((a, b) => a.localeCompare(b));

		return true;
	}

	/** Take one tag off every task it was ever put on — the card's delete. The
	 *  hours stay logged and fall to the breakdown's untagged row. */
	async deleteTag(tag: string): Promise<boolean> {
		const dropped = normalizeTag(tag);

		if (dropped.length === 0) return false;

		if (!(await this.#rewriteTagInHistory((tasks) => removeTagFromTasks(tasks, dropped))))
			return false;

		this.#tagVocabulary = this.#tagVocabulary.filter((held) => held !== dropped);

		return true;
	}

	/**
	 * Whether saving `draft` over `from` folds two tags into one — the rename
	 * editor's warning. Answered over `#tagVocabulary`, not over the card's viewed
	 * range, because the rename itself is over all of history: a warning scoped to
	 * the rows on screen stays silent on exactly the merges nothing else on the
	 * page would show. That vocabulary is the boot read's, so it covers the stored
	 * days up to today and not a tag only a future day carries — narrower than the
	 * rewrite, which reads unbounded.
	 */
	willMergeTag(from: string, draft: string): boolean {
		const newTag = normalizeTag(draft);

		return newTag !== normalizeTag(from) && this.#tagVocabulary.includes(newTag);
	}

	// ----- Routines -----

	async saveCurrentAsRoutine(name: string) {
		// The example day's six titles are not a routine the visitor wrote, and this
		// is the one write on the planner that `#persistSession` does not funnel.
		if (this.#isShowingDemo) return;

		const routine: SavedRoutine = {
			id: `routine-${Date.now()}`,
			name,
			// `tags` is a nested $state proxy, and structuredClone (IndexedDB's put)
			// throws DataCloneError on a Proxy — snapshot before building the record.
			tasks: $state.snapshot(this.#tasks).map(toTaskDefinition),
			createdAt: Date.now(),
		};

		try {
			await routineRepository.$updateRoutine(routine);
			this.#routines = await this.#readRoutines();
		} catch (e) {
			logError('Failed to save routine', e);
			this.#reporter.report('save-failed');
		}
	}

	async deleteRoutine(id: string) {
		// The visitor's real routines are still in `#routines` on the example day, and
		// this delete is the other write `#persistSession` does not funnel.
		if (this.#isShowingDemo) return;

		try {
			await routineRepository.$deleteRoutine(id);
			this.#routines = await this.#readRoutines();
		} catch (e) {
			logError('Failed to delete routine', e);
			this.#reporter.report('save-failed');
		}
	}
}

export function setSessionStore(
	readDateParam: ReadDateParam,
	status: StorageStatusStore,
	readDemoTitles?: ReadDemoTitles,
): SessionStore {
	return setContext<SessionStore>(
		CONTEXT_KEY,
		new SessionStore(readDateParam, status, readDemoTitles),
	);
}

export function getSessionStore(): SessionStore {
	return getContext<SessionStore>(CONTEXT_KEY);
}
