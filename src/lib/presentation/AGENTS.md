# Presentation layer — rules

UI only (this directory and `src/routes`). **Never** imports `#lib/data/*`.
Persisted types come from `#lib/business/type` — the one place; never re-export
an entity type from a model as a convenience (`Task` was reachable from
`metric/calculation.ts` too, and a route used that path). Read with the root
[AGENTS.md](../../../AGENTS.md).

All styling rules live in [STYLE.md](style/STYLE.md): tokens-only classes, the
`dark:` ban, the three colour roles and the ink contrast budget, the two hover
families, backdrop-blur, sonner's four registry deviations, the Tailwind
scanner gotchas, the CSS namespace split, the adding-a-theme checklist. **Read
it before touching markup, classes, or anything under `style/`.**

**Imports**: the order is [AGENTS.md](../../../AGENTS.md) §2's, not restated here.

## R2 — Routes and components hold no logic

Direction is cheap to enforce and placement is not: a route importing business
code is legal, so logic drifts into `+page.svelte` where nothing can unit-test
it. Happened twice (a 518-line main page, a 1349-line Energy Lab); both had to
be pulled back out.

The commonest form of that drift is now an error rather than a judgement call:
an `await` or a `.then()` inside a `$effect` in a `.svelte` file under
`src/routes/**` or `presentation/**` fails `no-restricted-syntax`, because a
file that sequences reads and holds their results is orchestrating. Read in a
store and take the value. What the selector cannot see is a synchronous pile — a page of
`$derived` chains computing policy is still legal and still wrong, which is
what the rule of thumb below is for. The tree carries no `eslint-disable` for
it: `calendar/+page.svelte` was the one hit, and its read went to
`CalendarStore`.

Reads end at a store: `presentation-not-to-business-model` in
`.dependency-cruiser.cjs` is an **error** when a route or component
value-imports `#lib/business/model/*` (stores, state, `utils`, and
`import type` are fine). Not a judgement call: put the orchestration in a store
and give the page the result. Four kinds of file are outside the rule and may
import a model directly: `.server.ts` and `+server.ts` are the composition
root, and specs and `.stories.svelte` build their own fixtures.

A `+page.svelte` may contain: markup, local UI-only state (a draft's values,
open/closed toggles, view preferences), formatters, and thin `$derived` aliases
of a store. Anything else — model orchestration, fits, persistence, threshold
policy, a save that picks which write to make — goes in a module:

| Kind of code                        | Where it goes                                        |
| ----------------------------------- | ---------------------------------------------------- |
| Pure math                           | `business/model/*.ts`                                |
| Composed model results for a screen | `business/model/metric/daily-metrics.ts` (or a peer) |
| Reactive state + persistence        | `business/store/*.svelte.ts`                         |
| Labels, thresholds, colors, i18n    | `presentation/utils/*.ts`, `presentation/component/` |
| Drafts and the saves they pick      | `presentation/utils/*.svelte.ts`                     |

Rule of thumb: if you cannot test it at **any** level in R6's table, it is in
the wrong file. Not "has no `.test.ts`" — a component is tested by a story
`play` and a store by a `.svelte.spec.ts`, and both are in the right place.
Untestable at every level is the signal.

## Components

- Components take snippets/props from the layout; they do not reach into stores
  themselves.
- **A component takes `class` and merges it with `cn`** — `class?: string` on
  its `Props`, `class: className` last in the destructure, and `cn` wrapping the
  root's own literal on the one element that owns the box. That is
  `must-do-toggle`'s and `segmented-toggle`'s shape, not the vendored `ui/` one:
  no `...restProps` (a domain `onsubmit` and `HTMLFormAttributes`' own intersect
  into a member no caller can satisfy), no `ref`, no `data-slot`. One that
  renders no element of its own forwards `class` to its child; `seo-head` and
  `metric-band-text` take none, having nowhere to land it. **The prop overrides
  because `cn` is extended, not bare** — `utils/index.ts` registers this repo's
  `--spacing-*`, `--text-*`, `--shadow-*` and `--container-*` names with
  `twMerge`, which otherwise treats `px-box-lg` as a class it has never heard of
  and lets it survive a caller's `px-4`. An `@utility` composite is the one
  thing still not merged, and deliberately: a single-property utility beside it
  already wins on Tailwind's sort order.
- **A shell renders tooltips but never owns the `Tooltip.Provider`.** The
  callers' `lead` / `badges` / `meta` / `planned` snippets are full of them
  too, so the provider sits above the shell, in the page (`/energy` sets one for
  its whole region). A component that owns every tooltip it renders —
  `calibration-card`, `drain-log-form`, `rest-log-form` — does carry its own: one that cannot
  mount without an ancestor's costs every caller a wrapper, and nesting is
  harmless, since the inner provider wins at the same delay.
- **The add-task form lives in a dialog the CARD owns, and no page decides when a
  form is on screen.** `task-list-card.svelte` holds the `Dialog.Root`, both triggers
  — the `+ Add task` opener BESIDE the `<h3>` and never inside it, since a button in the
  heading joins its accessible name and the card would stop being "Plan", plus the empty
  state's own button, because an opener in the corner is not the call to action an empty
  day is; the heading opener's `+` is `aria-hidden`, so its name stays the plain
  "Add task" — and renders the caller's `form` snippet inside `Dialog.Content`. Three
  things fall out and none of them may come back: the form has no open/closed state and no collapse control; neither page
  reads the day to decide whether to open it, so the `{#key session.loadedDate}` that
  used to wrap it is gone (the constraints bar still needs its own — that one asks a
  question about the day, this one only needed a fresh draft, and Content already
  remounts on every open); and the list keeps the height the form used to take.
  **Deploying does NOT close the dialog** — a day gets typed in one sitting — so the
  form puts the caret back in the title field itself, which is the one focus move
  `{@attach}` cannot make, since that field never unmounts between deploys.
- **The add-task form's second column is the screen's own `preview` snippet, and
  it offers no lever on the day.** `TaskForm` never learns which screen it is on:
  the column exists iff `preview` is passed, and it is rendered with `pick` so
  the panel can fill the title field — the shape `task-list-card` already uses
  for `form(close)`. `/` renders `TaskFormPreview` off
  `DailyPlanStore.draftImpact`, `/energy` renders `TaskFormEnergyPreview` off
  `EnergyPlanStore.draftImpact`; both pass `ondraftchange`, and the form publishes
  only what a solve reads — the three ratings and the importance — and `null`
  while the title is blank, since an unnamed task is not one the day can be
  priced with, and the panel then renders the prompt line rather than numbers
  (the solve-costing rule below). The panel's own controls only fill the field
  beside it: `/`'s next-task buttons live in the second column and put a title in
  the first. Everything that SUBMITS is in the field column's footer, the row
  editor's — the must-do flag and the `action` snippet (the Lab's **Price this
  day**) in ONE left slot, Cancel and the submit right, one row. One slot and not
  one `mr-auto` each: two siblings both carrying it split the free space between
  them, so the row holds whether a screen ever fills the slot with both. There is nothing to
  cancel: the ✕ closes the dialog and a draft is never written until it is
  deployed, so **Cancel is the ✕ spelled where the hand already is** — the card
  binds its dialog's `open` and hands the `form` snippet the closer, since only
  the card knows that dialog. Both columns take the same
  `surface-card`-plus-border recipe, so they read as a pair, and
  `task-list-card`'s dialog is widened for both. `/`'s panel bands its warm-up
  row off the draft's own ϕ (`DraftImpact.flowStateTime`) here, not in the model;
  the Lab's bands nothing, because `PlanSummary` prints end energy unbanded and
  `AXIS_BAND` has no axis for it. What the two panels DO share is the cost line —
  `utils/draft-cost-descriptor.ts`, one sentence over one `DraftDisplacement`,
  because the plans differ and the displacement does not. Each panel still owns
  WHEN to print it: the reading is a cost row about a task the plan funds, and
  each knows its own way of saying it funds none.
- **A combobox inside a dialog must `stopPropagation()` on the Escape that closes its
  own list.** bits-ui's escape layer listens on `document`, so an unstopped Escape
  closes the whole form while the user was only dismissing the suggestions. Stop it in
  the list-open branch ONLY: the Escape that arrives with no list open is the one that
  is supposed to close the dialog. Same family as the `DropdownMenu` key-ownership
  rule below, opposite conclusion: there the document listener was wanted.
- **An inline editor focuses with `{@attach (node) => node.focus()}`, never
  `autofocus`.** The attribute is inert on any node inserted after load (the
  document's autofocus-processed flag), so all three editors that used it — ⚡,
  🪫, ☕ — silently never focused. The attachment also makes the choice
  conditional, which matters where an editor opens itself: a draft opened by the
  completion prompt (`task-row-shell.svelte` reports it, the page opens it)
  leaves `focusMinutes` false, so ticking tasks off with the keyboard cannot
  yank the caret into a number field.
- **A `DropdownMenu.Item` never contains a focusable child, and an input inside
  menu content stops the keys it needs.** Two separate bits-ui facts, both of
  which shipped as mouse-only UI in `day-actions.svelte`'s routine rows. First:
  the menu's Tab handler `preventDefault`s and moves focus past the whole menu,
  so a `<button>` nested in an item is unreachable, and Enter on the item
  dispatches the click at the _item_ — an item with no `onclick` silently does
  nothing. A row of two actions is therefore two sibling items inside a
  `DropdownMenu.Group` (`role="group"` keeps the menu → menuitem ownership
  valid), not one item with buttons in it. Second: the content's keydown handler
  claims arrows/Home/End for roving focus and every single character for
  typeahead **regardless of the event's target**, so an `<input>` in a menu must
  `stopPropagation()` on the keys it owns — but never on Escape, whose listener
  sits on `document`, nor on the arrow that is the only way out of the field
  (menu content hands focus to its first tabbable on open, which is that input).
- **`task-form.svelte`'s title combobox is the ARIA 1.2 pattern hand-rolled
  inline, not `bits-ui`'s combobox.** Three of that bit's habits fight a form:
  `Combobox.Input` double-owns `value` (R3 — the bit's own state and the draft
  are two answers to what the field holds), its `onkeydown` `preventDefault`s
  Enter and so takes the form's only keyboard submit, and its `oninput` never
  opens the menu, which is the whole of suggesting as the user types. What the
  hand-rolled one owes back is the highlight, which is three rules: an arrow key
  reopens a closed list (Enter and everything else must reach the form),
  Escape, a pick and a blur drop the highlight — a stale
  `aria-activedescendant` otherwise names an id that has unmounted — and an
  `$effect` on `active` scrolls the highlighted row into view, since a reopened
  list highlights an `<li>` that does not exist until the DOM is patched.
- **Emptying the title field resets the three sliders to 5/5/5 and drops the
  tags, only when a pick put them there.** `fromPick` in the same form: clearing
  the title and typing an unrelated task would otherwise deploy it under a
  rating nobody gave it. A pick REPLACES the draft's tags rather than merging —
  symmetric with the sliders. Editing short of empty keeps the pick; the flag
  clears on submit, or the next clear would reset a form no pick had touched.
- **A card whose reading costs a solve renders with a prompt line where the
  reading will go** — `plan-advice-card` and `budget-curve-card`: the heading,
  the description and the card's own run button from the first paint, and one
  line saying the reading has not been taken. That line is what stops the shell
  claiming a reading nobody has computed; a skeleton would claim its shape
  instead. One control, in one place, discoverable before the first click.
  **Count the unpriced states before writing that line.** The Lab's form panel
  has two — nothing typed, and a named draft whose reading a rating drag has just
  dropped — and the second is the commoner one, since every drag returns the
  panel to it. One line for both asked for a name the field above it already
  held, which reads as a form that is not listening, so the panel takes
  `hasDraft` and says which state it is in.
- **The same card, once stale, keeps its numbers and withdraws its levers.**
  Both cards above: the reading stays on screen, and every Apply button gates on
  `isBusy || isStale` — each option is priced as the ONE next move on the day
  that was solved, so on any other day they are wrong together, and a run in
  flight is about to replace the one being held. Only the recheck button stays
  live: it is the way out. The stale banner is also the only statement of WHY,
  since a disabled button is not focusable.
  **The one reading that is withdrawn instead of kept shows the rule's scope:**
  the destination tile (ROADMAP item 21) is about ANOTHER day, so a session write
  refutes it rather than merely dating it — it carries its own key,
  `DailyPlanStore`'s `#destinationKey`, and the card simply drops the tile.
- **Columns aligned down a card are one CSS grid with subgrid rows, never a
  `<table>` restyled at a breakpoint** — `plan-advice-card`'s lever table and
  `model-parameter-table`, whose rows fold to three lines below `sm`, no cell lost.
- **A seeded editor copies its seed at mount** — `flow-log-form`,
  `drain-log-form`, `rest-log-form`, `task-edit-form` all read `seed` (and
  `focusMinutes`) once and never again, so **every re-opening must be a fresh
  mount**, never a re-seed of a live one, which would leave the old numbers in
  the fields. The caller owns that, and two mechanisms give it:
  `task-row-shell.svelte` wraps each measurement editor in a `{#key}` on the
  page-owned draft, and `log-history-list.svelte`'s
  `{#if editingKey === row.key}` sits inside a keyed `{#each}`, so a row's
  editor cannot outlive the row. The forms carry no runtime guard;
  `e2e/drain-rating.e2e.ts` ("the ✎ re-seeds a drain editor the row already has
  open") is what holds the drain half.
- Storybook stories live **beside their component** (`*.stories.svelte`), one
  file per component or primitive group, rendered as smoke tests by the
  `storybook` vitest project — see [docs/testing.md](../../../docs/testing.md)
  for what runs them and the a11y gate.

## R3 in the UI — the two task screens are one definition

`/` and `/energy` render the same day's list, and everything they were free to
disagree about had drifted: the card around the list, where the add-task form
sat, the rule between rows, and the ✎ editor, which only `/` had, so the Lab
could not rename a task at all. The page ORDER is not part of that agreement,
and deliberately: on `/` the list is where the day gets typed, so it leads; on
the Lab it is a read-out you annotate and the plan is the screen's answer, so the
plan leads full width and the list heads the wide column under it. What both
screens do hold is that the list and the parameters that move it are adjacent —
the Lab buys that by stacking them in one column, not by ordering the page.
Six components hold what the two screens say the same way:

- **`task-list-card.svelte`** — the card, the heading, `strip` between the heading
  and the list (`/` puts its day axis there, the Lab the ☕ editor), `foot` after
  it (`/`'s rail legend; the Lab passes none), the ADD-TASK
  DIALOG the `form` snippet is mounted in and both ways into it, the empty state, and
  the `<ul>` the rows are `<li>`s of (so neither screen decides how its own rows are
  separated: the rule is the list's `divide-y`). `split` is
  how a caller reads its rows as two headed groups instead of one — `/`
  passes it, the Lab never does. `heading` is the caller's own half of the card's
  heading row, and both screens put the day's Load/Save there and nothing else —
  `/` through `task-list`'s `actions` snippet, the Lab straight into `heading`.
- **`task-row-shell.svelte`** — the row's `<li>` and hover surface, the completion
  checkbox, the title, the meta line under it (readings and both
  instruments' logged chips), the ⚡ 🪫 ✎ ✕ group holding the row's right edge, and every
  editor it opens beneath, including the completion prompt that opens both measurements
  at once. Each screen adds only its readings, through `lead` / `badges` / `meta` /
  `planned` / `readings` — all inline, none a cell. **An action is present when its
  callback is**: a day ahead passes none of the **logging** ones, and no row carries a read-only flag.
- **`measurement-form-actions.svelte`** — the ✓/✕/🗑 that closes ⚡, 🪫 and ☕, on
  `row-action`. It exists because those three editors were written separately
  and drifted into two button sizes, one with a hover surface and one without;
  the instrument's hue on ✓ is the only real difference and is a prop. 🗑 is the
  caller's copy and absent unless it passes one, because what is dropped differs
  per editor and a first measurement has nothing to drop.
- **`task-edit-form.svelte`** — the editor, on both screens. Its frame is the
  `bg-surface-wash` wash the two measurement forms in the same spanning row
  use, under a plain `border-line-soft` — this form logs no instrument, so it
  takes none of their hues. Neither of the other two rungs works: `surface-card`
  is the card it is already inside, and `surface-inset` is what the slider
  tracks and the tag chips inside it are made of. Both were tried; both read as
  one flat plane.
- **`task-form-fields.svelte`** — what both task forms set about the task
  itself, two columns past `--container-task-fields`: the caller's title (a
  `title` snippet) over the three sliders — one loop over one table — then
  `task-importance-select` and the tag field — one text input over a native `<datalist>`,
  committing a chip on Enter or a typed comma, whose vocabulary is a prop
  BOTH forms pass. It is threaded to the ✎ editor through `task-list` /
  `energy-task-row` → `task-row-shell`, because a row may not read the session
  store. The editor offers no titles but does offer tags: a picked TAG rewrites
  nothing, so withholding the list only invites a second spelling of one.
  `TaskEdit` — the seven fields a form can set — is this component's type,
  since adding a task and re-tuning one emit the same thing, and it is what a
  row is handed whole: `toTaskEdit`, above both rows, reads a stored task's
  absent flag, level and tags as their defaults once. Importance
  belongs here and `mustDoToday` does not, for the reason the model file gives:
  the level is a property of the task, the flag is a statement about today. Each
  form still owns its own action row AND its own flag: both are the same one
  line — one left slot pushed out by `mr-auto`, then the two verbs in the corner
  — but a footer belongs to the stack it closes, and these are two stacks.
- **`must-do-toggle.svelte`** — the flag itself, a `<label>` carrying
  `buttonVariants` over a transparent full-size `<input type="checkbox">`. It
  reads as a button with a set state (`secondary`) and an unset one (`outline`),
  and stays a real checkbox, which is what keeps its role, its space key and
  `.check()` in a test. STYLE.md names it and `task-importance-select.svelte`
  as the two carve-outs from `appearance-auto accent-brand`. The forms
  are otherwise not each other: `task-form.svelte` is a title combobox over
  rated history with a pick-reset, `task-edit-form.svelte` is a plain
  title input, which is ~150 lines of script the editor has no counterpart for.
  **The editor offers no TITLE suggestions on purpose** — a pick rewrites the
  three ratings, and renaming a task the user has already rated must not; only
  the add form reads title memory. Its tag list is not that (above).
  Do not push the title or the frame in here to make them look like one
  component; the callers keep both (the title is only placed here), so each is
  defined once, whole, and the caller's own spacing sets the form's density.

What is left in `task-item.svelte` and `energy-task-row.svelte` is one screen's
reading of the task and nothing else: priority, allocation, run order and T* on
`/`, the schedule's hue, effort and hours in the Lab — five snippets and the
prop mapping around them. That is two readings of one task, not one thing
duplicated — and it is the only reason there are two components. If the
readings ever converge, merge the two callers; do not give the shell a mode
flag.

**The shell is an `<li>`**, holding both of the row's lines and — while any of the
three editors is open — that editor beneath them. That is what makes the row the
unit: the two measurement editors and ✎'s stack inside the task they belong to,
so nothing has to span anything to sit under it. Each caller's own readings arrive
inline through `lead` (the leading mark), `badges` (beside the title), `meta`
(after `readings`) and `planned` (the right edge of the title's line). `readings`
is the one that is required — a row that derives nothing from the three sliders
is not a row either screen has.

**One prop is the carve-out, and it is not a mode flag.** `withMustDoToday` says
whether the ✎ editor offers one field, and the Lab passes `false` for the reason
under "The Lab's row reads the three model inputs" below. Everything else that
differs between the screens arrives as a snippet. A second prop of this shape is
the signal that the readings have converged and the two callers should merge, not
licence for a third.

### The row's layout

**The row is two columns from `sm`: what the task IS on the left, what TODAY gave
it on the right.** The left is the title line — leading mark, checkbox, title,
badges — over the meta line: `P 0 · M 8 · E 9 | effort 4.1 · flow @ 2h 14m · stop
by 3h 55m · prio 25.3`, then every ⚡ and 🪫 chip already logged, all on the ONE
line (the three sliders, which are the shell's on every screen; what that screen's
model made of them through `readings`; one more reading of the caller's through
`meta`; and the two instruments' own). The right is ONE block — the hours the plan
gave the task (`planned`) and the four controls ⚡ 🪫 ✎ ✕ — centred over the whole
height, so nothing ever sits above or below the hours. That is the whole reason the
table went on 2026-09-05: twelve headed columns became six, then a phone still had
to drag them sideways. `planned` is the ONE reading both screens put in the same
place, because two ledgers that read the same way is what `task-row-shell` exists
for.

**A phone keeps the plan and drops the readings.** The columns stack in DOM order
(title, meta, then the hours and controls, which take opposite ends of their line),
and the meta line's READINGS half is `hidden sm:flex`: seven figures at `text-2xs`
wrap to three lines on a 390px screen and bury the one thing the screen is for. The
logged chips stay — they are what the row recorded — and with none of them the whole
line goes rather than leave a gap (`hasLogged`). ✎ is where a phone re-reads the
three sliders. `e2e/task-list.e2e.ts` pins what stays AND that the document does not
scroll sideways, because hiding a line is only correct while nothing else widens
the page.

**A completed task drops its `planned` and `meta` readings entirely.** With no
column to keep aligned, an empty box in their place would be a gap the reader has
to interpret — so the `{#if !completed}` wraps the whole snippet body.

**The row's third line is its rail** — `task-row-shell`'s `rail` snippet, under
both columns, on the axis's hour scale (below); `/` passes it on a funded row, the
Lab never. The verdict is `meta`'s last reading and hides on a phone; the rail does not.

**A day with every task ticked renders its plan, struck through, on BOTH
screens.** The plan is a reading of what the day was for, not a queue that
empties as it is worked, so nothing replaces it
([the-planner-that-said-it-needed-an-open-task.md](../../../docs/features/the-planner-that-said-it-needed-an-open-task.md);
[the-strip-that-read-as-all-ahead.md](../../../docs/features/the-strip-that-read-as-all-ahead.md)).
**The allocator is blind to `completed`**, so a finished task is MARKED and
never moved or dropped: no width, offset, band or run slot may change when a box
is ticked, or the screen is a picture of a plan nothing computed. Every reading
below draws its own conclusion from that one fact, and which mark each screen
uses is "the bar marks, the list dims", below.

**A control is a lucide icon; a glyph or an emoji is content** — `Pencil`/`X`
for a row's correct/drop pair, `Trash2` to destroy a stored record from its own
editor, `Check`/`X` to close one. ✎ ✕ 🗑 ✓ name them in prose, and no control of
ours renders one: the `✓` on a finished block is content, `component/ui/`'s ✕ is
vendored. Box and colour-only hover are `row-action`'s (STYLE.md). The pair
carries an `aria-label` and no tooltip — a pencil and a cross are the two icons
nobody needs told — and is always visible at the right edge of the title's line;
the strip it replaced was hover-revealed and reserved 114px per row to show nothing
([the-row-that-became-a-table.md](../../../docs/features/the-row-that-became-a-table.md)).
A story `play` pins that they read at rest and that neither is a tooltip's
trigger, the second on `data-slot` rather than by hovering and waiting for
nothing: a tooltip that never opens and one that opens after a delay look alike.

**Every reading on `/` keeps its tooltip, and the meta line carries three of
them** — one over `P · M · E`, because three bare letters say nothing for
themselves; ONE over everything the screen derived, because that is one sentence
and three triggers on one line read as three separate claims; and `meta`'s own,
since the priority is the run order's justification rather than another derived
figure. The flow verdict after it carries none: its words are the reading. The
Lab's `readings` is the exception and says so in place: it derives
`effort` alone, which `task_inputs_tooltip` beside it already covers.
They are `text-left`: a `Tooltip.Trigger` is a `<button>`, whose UA `text-align`
centres a wrapped last line. The one trigger that carries `text-right` is
`planned`'s, whose two stacked lines are block-level buttons at the row's edge.

### `/` reads the day as the two groups the plan makes

Settled 2026-08-17. Each group is its own `<ul>` NAMED by a styled `<p>` — not
headed by one, since every row title is an `<h3>` and an `<h4>` above the rows
would be closed by the first of them, leaving the second group read as part of
the last task. `aria-label` on the list carries the name instead, so a row is
never read under a label the plan disagrees with and neither list has to know
the other exists. The second group is ruled off with `border-t border-line-strong`:
the rows inside a group divide on `line-soft`, and the same hairline at the same
weight would read as one more row rather than as the break between planned and
not planned.

Funded rows sit under "Today's sequence" in their `#N` order, the tasks the plan
gave nothing under "No time today" in the priority order they arrive in, having
no position at all. What made the single list read as a
contradiction was not its order: a low-priority task collecting the last block is
normal (the objective is Σ P̄ and a cheap task's average peaks almost at once —
MATH.md §3), and with the two states unlabelled that looked like the plan funding
the wrong task. The split appears only when both groups have a row — a heading
over the only group there is says nothing about it.

**Ordering rows by `#N` is what rescoped `#N`.** The badge was interleaved over
ACTIVE tasks, so a sort on it sank a row to the foot of the group the moment it
was ticked — out from under the 🪫 editor that completing it had just opened.
Both properties (the sequence counting down the page, and a row that never moves
under the cursor) hold only if the order is completion-invariant, which is
the 2026-08-18 rescope: the map covers the funded PLAN, a completed task keeps
its slot, and `task-item` renders no badge on it — so the visible numbers can
carry gaps, and a gap means "done", not "moved". The row's rail prints no
position at all, so nothing beside the ledger can contradict its numbering
([the-strip-that-read-as-all-ahead.md](../../../docs/features/the-strip-that-read-as-all-ahead.md)).

**"Next" badges the row in its `lead`, beside `#N`** — both mark a plan position,
so the badges beside the title stay the task's own attributes. Different bases
(`isNext` is position 1 of the mid-day re-plan), so `#4 NEXT` is a normal afternoon
row and neither is moved to agree; the tooltip says so. `task-list` resolves
`task.id === nextTaskId` rather than the row taking a title, so "what now" rides
the thing to act on ([the-line-that-named-a-task-twice.md](../../../docs/features/the-line-that-named-a-task-twice.md)).

### Slide age is a `/` reading, computed above the row

`utils/slide-age.ts` — `getSlideDay(createdAt, viewedDate)` and
`CHRONIC_SLIDE_MIN_DAYS`. The gate is display policy, so R2 keeps it out of the
markup: `task-list.svelte` calls it once per row and `task-item` takes
`slideDay?: number | null`, the same shape as `runOrder`. Age is measured against
`viewedDate` — the day on screen, never the clock — so a browsed past day reads
what the badge said then, and a story `play` needs no fake time. It renders
through completion, unlike `#N`: the count is a fact about the task, not a
next-up reading. `/energy` does not carry it
([docs/features/chronic-slide-badge.md](../../../docs/features/chronic-slide-badge.md)).

### The mid-day re-plan reads beside the plan, not over it

Both readings stack in the one `planned` snippet, re-plan leading and plan beneath
— **never a strikethrough on the plan**, which the plan-family rows are still
computed from. The two sit on different bases: the re-plan is time to spend ON
TOP of the hours already worked, so neither line may be phrased as a comparison
("15m more"); each is labelled by the question it answers.

### The day's axis and rails read inside the Plan card, and carry no clock

`utils/day-timeline.ts` builds `{ totalHours, blocks }` from the funded plan,
`runOrder` and the switch cost; each `DayBlock` carries `startOffset`, `hours`,
and those hours split into `warmupHours` (below ϕ), `inFlowHours` (past it),
`ghostHours` (the flow time the plan left unfunded) and `switchHours` (the cost
after it, 0 on the last block). Three components draw it, all through slots:
`component/day-timeline.svelte` is the AXIS in `task-list-card`'s `strip` — one
`0h…Nh` tick per hour, an `sr-only` "The day" heading, `day_timeline_empty` when
nothing is funded; `component/day-rail.svelte` is one row's block on that scale,
in `task-row-shell`'s `rail`; `component/day-legend.svelte` is four swatches in
the card's `foot`, printing the day's real switch cost. The geometry is a tested
util, not `$derived` in markup (R2). Axis and rails share the `<li>`'s
horizontal padding, so `0h` sits over offset zero of every row.

**Pattern separates the segments** (WCAG 1.4.1) and the BAND inks them: `hatch`
(tokens.css) stripes in `currentColor`, so warm-up and the dashed ghost take
`BAND_HATCH_CLASS[band]` — amber short of flow, green once reached — beside the
success fill in flow and a grey switch (`ty-ghost`, not the task's time). One hue
per rail, or it contradicts its own verdict; the legend's warm-up key is grey,
since both bands warm up. The PATTERNS live in ONE record, `RAIL_SEGMENT_CLASS`,
so rail and legend cannot drift (R3), each naming itself `sr-only` with the
legend's message. `flow_short` says the verdict in words after the priority, on a
block short of flow alone — `readings` already prints ϕ. A block past the day's end is clipped by
the track's `overflow-hidden`, never scaled to: the axis is the budget. Nothing
on either screen scrolls sideways
([the-strip-that-moved-onto-its-rows.md](../../../docs/features/the-strip-that-moved-onto-its-rows.md)).

**A finished block's rail dims** (`opacity-60`) and nothing else marks it: the
checkbox announces the state, and the verdict goes with `planned` and `meta`.
`isCompleted` stays a field on `DayBlock`, not a prop (unlike `completedTaskIds`
below): [the-strip-that-read-as-all-ahead.md](../../../docs/features/the-strip-that-read-as-all-ahead.md).
Rail and axis stay on a phone: the one reading left once the readings hide.

The axis carries **no time of day at all**, and may not grow one:
`availableHours` is intended work, not a span of the clock, so start-plus-budget
is a finish time nobody computed. Every tick is an offset from the day's own zero
(`formatOffset`) ([the-anchor-that-held-only-itself.md](../../../docs/features/the-anchor-that-held-only-itself.md)).

### A finished task's blocks read as finished, and the plan does not move

`plan-timeline-bar.svelte` and `plan-schedule-list.svelte` both take
`completedTaskIds: number[]` — required and not defaulted, because `/energy`
derives it from `session.tasks` and is the only caller, and a plan that silently
marks nothing is the reading this exists to fix. The route derives the ids
because neither existing split of the same field is a view of completion to
reuse (R3): `session-store`'s `activeTasks` drops the completed tasks instead of
naming them, and `energy-lab-store`'s `openTaskIds` is the stop advisor's model
input. Completion stays a PROP and
never a field on `EvaluatedBlock`, which the optimizer owns: a block carrying
the flag would imply the plan read it
([business/model/AGENTS.md](../business/model/AGENTS.md), "the budget's shadow
price is a day-level reading"). Nothing here enters a number, and the mark is per
TASK — a task interleaved into two blocks marks both, since the plan carries no
time of day to tell the block already run from the one still ahead.

**The bar marks, the list dims**, and STYLE.md settles which is which rather than
taste. A bar label sits on a series fill, which is opaque so `series-ink` can be
fixed, so a finished block takes a `✓` prefix and `line-through` and keeps its
hue, its width and its opacity. The list's mark is a 10px dot with nothing
written on it — the half of the same rule that allows a wash — so its row takes
`opacity-60` and its title `text-ty-silent line-through`, the ledger row's own
vocabulary (`task-row-shell.svelte`). "Done" is ANNOUNCED in the list alone,
`sr-only`: the bar's blocks are non-semantic `<div>`s whose `title` is not a
reliable accessible name, so the bar says it in a message of its own
(`energy_block_tooltip_done`) rather than a "(done)" concatenated onto the
tooltip string, which is a word no translator could place — the `✓` concatenates
in markup precisely because a glyph is not one. Under `LABEL_MIN_SHARE` there is no label to mark at
all, and the list's row is the reading for that block
([the-block-that-was-already-done.md](../../../docs/features/the-block-that-was-already-done.md)).

### Each measurement is read, corrected and dropped on the row it belongs to

Both READINGS wrap on the meta line and both TRIGGERS sit in the row's right-hand
group: what the row has already recorded is a fact about the task, and the way to
record more is a control. The shapes differ because the quantities do: ⚡ is one
number per day and reads as one badge, 🪫 is one per session (§8.7) and reads as
one chip per rating — an unbounded list, which only a wrapping line
holds. Both readings are buttons into their own editor,
and both explain themselves through the row's shadcn tooltip, never a native
`title`.

**A reading is a recessed chip, a trigger is a bare glyph** — `READING_CHIP_CLASS`
in the shell, and what tells the row's four controls apart even out of line. All
four were bare, so a rated row read as one run of glyphs (`⚡ 🪫 2h M0 B0 🪫`)
in which the instrument that OPENS the editor and the instrument that IS the
reading were the same picture. For the same reason the 🪫 chip words its two
ratings (`Mind 6`, `Body 2`, the editor's own localized labels) instead of the
initials it carried: `M6 B4` beside a duration reads as a code, and two e2e
assertions plus a story `play` read that text.

Both models read both fits — ϕ (⚡) feeds the Lab's own curves, and the α, λ₀,
audit and carry-over readings all run off 🪫 hours — so neither instrument may
be withheld from a screen (ROADMAP, "Worked-hours instrument on `/`").

**One click rule covers both instruments: a control closes the editor it
owns, and otherwise opens its own.** A reading owns the editor seeded from it, so
clicking the reading the editor is open on closes it while clicking a different
chip switches to that session — the switch arm exists only for 🪫, since ⚡ has
one reading. The 🪫 button owns the APPEND editor (the one with no `recordId`)
and nothing else: over a correction it opens a blank one rather than closing a
rating the user is amending, and it is **not** hidden on a completed task:
finishing one is the commonest way a session ends. **Completion asks for 🪫 only
where the day holds no log for that task yet** (`measurement-prompt.ts`, on why)
— the button is the way back. Each editor drops what it opened on (🗑).

**Both editors are open only while the PAGE holds a draft for that task** — the
shell renders the two forms and owns neither. 🪫 has to be the page's, since a chip opens one
over a draft the row may already hold; ⚡ is the page's too, and that split is what lets the
two answer the row's own lifecycle: ✕ then Undo restores the task under its original id
(`removeTask`), so a surviving draft re-opens while a row-local one would not. Each page
keeps them in a `MeasurementEditors` it creates for itself (`measurement-editor.svelte.ts`),
which owns every transition — open, save, append or correct, spend the stopped reading, drop
— so neither screen spells one. Each row is handed its readings, drafts and id-bound verbs
as one `RowMeasurements` from `MeasurementEditors.buildRowMeasurements`. `measurement-prompt.ts` keeps
the records one shape, `completionPromptAction` is the one prompt policy both run, and
`EnergyObservationStore.drainLogsOn(date)` is the one answer to "what did this task measure
that day" that both screens read their chips from.

A draft whose row leaves the day is inert: it is keyed by a task nothing renders, and
only a draft on the day's rows holds the stopped reading. A deleted or moved task's is
not — undo restores it under its id — so ✕ and the advisor's move drop both (`dropDrafts`).

The session timer is the third opening of the 🪫 APPEND editor, and the only one that
arrives with a value: `newDrainDraft(source, minutes)` takes what a STOPPED timer COUNTED,
never its countdown's target (`getPendingMinutes` — a running clock offers nothing, or it
would fund a second log from the same minutes), and `drain-log-form.svelte` then focuses
the **first empty required field, falling back to the length when none is empty** — so a
seeded `45` cannot become `456`, and a correction, which seeds all three, keeps the caret
it always had. One stop funds one log and several rows hold an open editor at once, so the
reading is **claimed by the first editor opened** (`claimPendingMinutes`): every other row
opens empty while that claim stands, closing the claiming editor releases it, and only
that editor's append spends the reading (`spendsPendingMinutes`) — never a correction, and
never while the clock still runs. Both screens seed and spend by that rule.

### One screen lists logs: `/analytics`

It prints every ⚡, 🪫 and ☕ — the range it is viewed under, or all of them
(`log-history.ts` folds the three stores, `log-history-list.svelte` prints
them). The range can be dropped because this list is the only surface some
measurements have: nothing older than the widest range (a year) is reachable
from anywhere else, so a bound that always held would put an old typo
permanently beyond both correcting and dropping while it still fed a fit.

Three cards each listing their own kind was three partial answers to "what have
I logged" — none could show a neighbouring kind or a day outside its own fit —
so what stays with each card is the one thing a FIT has rather than a
measurement: what it was fitted from. ⚡ and 🪫 say it in a sentence and offer
no verb at all, because their cards now stand on this page: the link would point
at the card it is drawn in, and the reset would be this page's second. ☕, alone
behind the Lab's task gate, still carries both through `fit-log-summary.svelte`
(whose
two-step reset and focus handling are the safety of every bulk delete in the
app). The history card draws that same row once per kind, with
`withHistoryLink={false}`, for the same self-pointing reason.

**A fit card comes to this page when the list holds its rows and it has nothing
left to do.** ⚡ and 🪫 qualify on both counts. ☕'s pairs are listed here, but
its editor is typed on the ledger's heading row and its card is the app's only
remaining link INTO the list, so moving it would split the editor from the card
and leave the list reachable by the nav alone. That link is already conditional
— `count > 0`, on a card behind the Lab's task gate — so a user with ⚡ logs and
no ☕ pair has no link to it either; the nav is what the list is really reached
by, and the link is a shortcut from the one screen that has to explain a fit.
λ₀ fails the first count outright: it reads finished DAYS, not measurements, and
nothing it names appears in the list at all.

The history **drops, corrects and wipes**: ✕ and ✎ on every row, each addressed
by `(kind, id)` and not `id` alone — three kinds are three stores with three id
sequences — and, at the card's FOOT under the list, one reset per kind making the
same store call that kind's fit card makes. Under, because the one other reset
sits on a card read for something else — ☕'s, behind the Lab's task gate — and
these
would otherwise be the app's most prominent destructive control, on a card
opened to read the list. Their counts and their deletes are ALL-TIME while the
list above them is ranged, because the stores expose no ranged delete — a count
filtered to the viewed range would name less than the button removes. A row's
date is also a link to `/?date=<that day>` for ⚡ and 🪫, which is navigation and
not the correction path; ☕ belongs to no day's row and gets no link.

### The range readings are one card: four headline, three reference

Tasks completed, Avg completion rate, Current streak and Logged hours keep the
large reading, the note and a `MetricTrack` under it — volume, trend,
consistency, load, one per question the range asks. Two of the old folded rows
are the notes' numbers and those tracks' denominators: Longest streak in the
streak's, Planned hours in the logged hours'. Active days, Rest hours and Best
day read always-open under a rule in the same card as label, value and suffix.
Only the rate's delta is judged: every track is `neutral`, no row a `Band`.

**One card, not one per reading** — `/`'s shape. `stat-tile.svelte` therefore
draws no shell of its own: four shells side by side said the four readings were
four independent facts, when they are one answer to how the range went, and the
fold had nowhere to sit but the page background.

Plan adherence and Your model are full-width siblings under the other cards:
both read as what the model makes of the range. The one grid OF CARDS is below
them and outside the load gate — Flow Calibration and Drain Calibration, half
each, directly above the log history they were fitted from, and absent rather
than empty until their own two stores answer.

### Completion rate and Yield Index are one card, and both are lines

The page drew the same daily completion rate twice, on two cards. They answer
one question — did a day's yield track what was finished — and that reads
cheaply only when both series carry the SAME mark, so both are lines on one
0–100 axis, separated by hue and by the dash. Yield breaks on a day that
finished nothing while a completion rate of 0 is true, and a month's yield
average covers only the days that completed something.

### A correction rewrites the quantities the user rated and nothing else

This is the reason the ✎ can be there at all. Every measurement
freezes the covariates it was taken under (⚡ its `(E, β)`, 🪫 its reservoir
demands, ☕ none) so that editing a task later cannot rewrite what an earlier
session measured, and every correction path used to re-derive them from the
live task, which is that same rewrite by another route. **The rule is about the
correction, not the address it arrived by**, so it binds all three: `logFlow`
reads the day's task only when there is no record to read instead, and
`editDrainLog` and `editFlowLog` read no task at all. A correction is therefore
addressable **by record id alone** — off any screen, with no day in view, and
for a task since deleted. ☕ got a correction at all on that account: it has no
task, hence no row on either screen, so this list is its only editor.

### Both writers are offered on any day up to today, the timer only today

A ⚡ or 🪫 is logged and corrected on any day up to today — a day ahead has not
been worked. `logDrain` stamps the loaded day it is handed with the tasks, so
stamp and lookup agree, and refuses a day ahead itself — an editor opened on today outlives a navigation; `editDrainLog` passes no `date` at all — the data
layer's upsert rules have the type-level reason.

⚡ has two writers split by ADDRESS and not by verb: `logFlow` is the row's
(keyed `(taskId, date)`, since a row has no record id) and `editFlowLog` is the
analytics list's. `logFlow` stamps the **viewed** day and refuses a first
measurement only ahead of today. The two are not interchangeable: handing the
row's UPSERT a record that has since been deleted re-creates it under its own id with a fresh stamp, so
the by-id path is a real `$updateFlowObservation` and not
`$createOrUpdateFlowObservation` with the record spread back in.

**The observation is the only place a ⚡ lives** — `SessionStore.flowMinutesOn(date)`
is what the row reads, the field is gone from `Task`, and `sanitizeTask` reads a
stored one past rather than repairing it. It could not be corrected before, because
the badge was ALSO a `flowMinutes` field on the day's task and the autosave did not
then reach a past day, so an amended one came back on the next load. Hence two
callbacks on the row and not one: `RowMeasurements.openFlowLog` is the ⚡ BUTTON (a
first measurement, any day up to today) and `RowMeasurements.editFlowLog` the badge
(a correction, any day) — a day ahead passes the second and withholds the first,
exactly as it does for 🪫. `SessionStore.clearFlowLog(taskId)` is the row's delete —
the same delete as `deleteFlowLog(recordId)`, addressed the way a row can address it
— and drops the viewed day's reading, since that is the one on screen.

The timer that fills a 🪫 length is gated the same way — `day-actions.svelte` renders
`session-clock.svelte` on **today** alone, and a past day's 🪫 editor takes no stopped reading (`MeasurementEditors`). It is one bounded object whose outline holds
across the phases; ink weight and the track carry the phase, not which controls exist. The state is `SessionTimerStore`'s, bound in
by both screens that render it (`bind:timer`), and `localStorage`'s —
`business/utils/session-timer.ts` owns the shape, the transitions, `getPendingMinutes`
and the countdown (`targetMs`, `getRemainingMinutes`, `isAlarmDue`,
`suggestTargetMinutes`); `presentation/utils/session-timer.ts` is the storage call and
the key ([one screen](../../../docs/features/the-clock-that-only-one-screen-could-start.md),
[rings once](../../../docs/features/the-clock-that-rings-once.md)). The alarm rings from
the component's one-second tick and clears `targetMs` as it rings, so a length rings
once. A timer whose `startedOn` is not today is dropped both on read and by the store's
getter, which reads `liveToday.value` — so one left running overnight is disposed of
under a page left open too.

## Settled decisions — do not re-litigate

### A deleted task is undone from its toast; only routines get a confirm step

The ✕ deletes at once and `removeTaskWithUndo` (`presentation/utils`) offers the
task back for eight seconds. A second press would sit on the common path
forever to save the rare mistake — deleting a task is frequent, and the row is
gone either way when the user meant it. The routine rows in
`day-actions.svelte` arm-then-delete instead, for the opposite reason: nothing
there can be handed back.

The undo restores the task at its original index (`/energy` renders the day in
store order) with its original id — safe because `nextTaskId` never recycles
one, and necessary because the drain logs that outlive a task key on it. It
refuses once the viewed day has moved on: a toast outlives a click onto another
day, and autosave would keep the stray task there.

### A dropped measurement is undone the same way

Through `removeLogWithUndo` beside it: a ⚡/🪫/☕ is dropped at once and offered
back for the same eight seconds. The undo is a closure the STORE hands back,
because putting a measurement back is a second IndexedDB write and only the
store knows what it writes — the whole record under its own id and `createdAt`
(`$restore*Observation`), never a re-log, which would be a second session for
§8.7's α and a second recovery for §8.9's r.

The session clock's discard is the third address into this window: it destroys
the reading a 🪫 editor would have been seeded from, and only the toast stands
between a mis-click and a lost session.

No day guard, unlike the task's: a record carries the day it belongs to, so no
viewed day can misplace it. Nothing is offered back for a record the store does
not hold (a second click on a row already gone, which must not delete blind
either) or for a delete that failed — the record is still there and the banner
already says the write did not land.

**Every address the same drop arrives by opens the same window** — the
analytics list's ✕ and the 🗑 in a row's own editor, on both task screens. The
window is not a property of the screen the click landed on, and one of the two
being permanent is exactly what R3's two-screen argument is about. Hence two
exports, not one: `removeLogWithUndo(kind, recordId)` for the list,
`removeFlowLogWithUndo(taskId)` for a row's ⚡ — a row holds no record id, so
`SessionStore.clearFlowLog` is what turns (task, viewed day) into one and
forwards the undo. A single `id` parameter meaning a record on one screen and a
task on the other is how the wrong record gets deleted. 🪫 needs no counterpart:
its editor is opened BY a stored rating, so the row already has that id.

### Metric color-band thresholds live in the presentation layer

`utils/band.ts` — the whole banding policy in one module: the four band names,
the thresholds, the per-axis table, and the tokens and words each band renders
as. Banding a reading as good/bad is display policy, not domain math. It
exports `AXIS_BAND` + `isOutOfBand` because the plan-advice card decides which
findings to surface from the same call the metric rows are colored by — two
copies of the thresholds is exactly the R3 failure.

**A reading widens when whole percent would print an option as its own row.**
Adding the share to Energy Balance's word closed the coarse half of this — the
card no longer prints "Physical Heavy" over "Physical Heavy" — but `Math.round`
kept the other half, and an option that really moves the axis still read as a
no-op with a price on it. `digitsFor` (`utils/plan-advice-descriptor.ts`) gives
the whole row one digit when any two of its printed readings collide, so the
options stay comparable with each other; `energyBalanceReading` therefore takes
the rendered number rather than rounding one, and the dashboard row, which has
nothing to collide with, keeps the whole-percent default. **One
digit and no further**: it leaves 1 of 516 Energy Balance options printing its
row's reading, worth 0.0344 badness points, on a pair a second decimal would
separate and nothing else would use
(`scripts/adv3-advice-display-resolution.probe.ts`). Suppressing the collisions
instead stays settled against on the argument that carried when they were 111 of
593 — it emptied rows that still read badly. That cost is now nil in the same
probe precisely because widening took the collisions first, so it is a reason
not to reopen the question, not a live measurement.

`getBandFlowReached(hours, flowStateTime)` is this layer's one definition of
Flow Coverage's `hours ≥ ϕ` criterion narrowed to one task, read by the timeline
block, the Longest Warm-Up descriptor and the draft panel (R3 — it was inline in
three places and the panel would have been the fourth). `calculateFlowCoverage`
keeps its own copy, and it is a wider predicate — it also drops an unfunded task
— because the model may not import presentation (R1).

**A view model carries a `Band`, never a class string.** `Metric.band` and
`AdviceRow.beforeBand` name the band; the component looks up `BAND_TEXT_CLASS` /
`BAND_BAR_CLASS` / `BAND_BADGE_CLASS` and `bandLabel`. Keying anything off
`text-success` makes renaming a token a silent behaviour change. `bandLabel`
returns `null` for `neutral` on purpose — the default value colour makes no
claim, so silence is the honest equivalent.

**The plan-adherence verdict band is not one of them.**
`ADHERENCE_TIE_BAND` (`utils/plan-audit-descriptor.ts`) stays in this layer, but
its derivation is MATH.md §9's and its number is
`scripts/adherence-tie-band.probe.ts`'s — unlike `utils/band.ts`, whose
thresholds are display policy this layer owns outright.

### `/`'s readings are two cards: a verdict above the setup, four questions below

Settled 2026-09-05. `metric-headline-strip.svelte` draws Momentum and the four
headline tiles **above `DayConstraintsBar`**, so a returning user reads how today
stands without scrolling past the plan; `metrics-dashboard.svelte` draws every
reading under the plan, always open. The strip renders only when the day has
tasks and a budget (`hasPlan`, the two gates `buildMetrics` reads): four N/A
tiles above the card that would fix them is the worst first thing the app can
show.

Every reading carries a `MetricGroup` naming which of "Does the day fit? / Is the
time well spent? / What is it costing? / Can I keep doing this?" it answers, and
the lower card is one column per question rather than the `columns-4` flow it
was: column flow keeps a reading's descriptor neighbours beside it but has
nowhere to hang a heading, and the heading is what makes a reading findable by
the question that sent the reader looking. **Those headings are the hierarchy the
disclosure used to buy**, which is why there is no longer one to click.

**The four headline readings appear in their column as well as in a tile** — the
tiles are a screen away, and a column titled with a question that omits the
reading answering it best is worse than reading a number twice. A headline label
therefore matches twice, which is why `time-budget.e2e.ts` picks the tile by the
`<p>` only a tile draws its value in. A column with no readings is dropped: a
title over nothing is a question the card cannot answer. Momentum is one badge
that names itself (`momentum_badge`) — the state alone is a word with no subject.
`metric-label` and `metric-band-text` are what both cards draw (R3). A tile also
draws a `MetricTrack`, whose markup is `metric-track.svelte` for all three
drawers; where a reading's own count is the denominator, `buildMetricTrack`
decides it — pips or bar, and none at all on an N/A or a total of nothing.

### The Lab's task list reads in schedule order, snapshotted per visit

Settled 2026-08-05. Sorting it live is wrong: every parameter edit re-optimizes,
so the rows re-ranked mid-drag and moved the row being dragged out from under
the cursor. A visit is the life of the page's own `EnergyPlanStore` ("…re-sorts
on the next visit") or a day change under the open page (midnight: `/energy`
takes no date; "re-sorts to the new day's plan when the day changes under the
open page"). Only positions freeze: every number in a row stays live, so a stale
order never shows a stale reading.

The snapshot is the **whole** day's order — scheduled tasks first, then the
unfunded, in the store's own order — so "has no position" means exactly one
thing: added since the snapshot. Those go to the front, where the user looks for
the row they just deployed: `addTask` puts a new task first and the card's form
is above the list. A day with no window has no blocks to sort by, so the
snapshot stays unfilled and the list keeps the store's order until one is set.

### The Lab's row reads the three model inputs, it does not slide them

Settled 2026-08-06. They were live sliders — a second line on every row — on the
theory that the Lab is where you watch the schedule react. It is, but to the
params panel beside the list: `P`/`M`/`E` are a definition the user sets once
when deploying a task, and the form already suggests them from history (ROADMAP
item 24). So they read as text, exactly as `/` spells them, and ✎ re-tunes them.
The must-do toggle is hidden in both of the Lab's forms
(`withMustDoToday={false}` — the add form takes it directly, the row's ✎ through
the shell) because `isPinned` is read by the plan advisor and by nothing in this
mode. The seeded value still round-trips, so an edit here cannot clear a flag set
there. This is the carve-out named under "R3 in the UI" above.

### The calibration cards share a shell, not a body

`calibration-card.svelte` is the card and the explained heading, and nothing
else. The fitted numbers read on the parameter rows they fit
(`param-row.svelte`'s `fit`), so the Lab's two cards are read-outs and there is
no action slot: ☕ is typed on the ledger's heading row with the day's
other logs, which is also what makes it reachable on a day with no tasks. What
is left is still four different things — ⚡ has a headline count and a status
sentence, 🪫 the same headline, an α status and a pending line, r a pending
line and a fit summary, λ₀ a censored state and a day count and no log store.
⚡ and 🪫 stand side by side on `/analytics` and still do not share a body: they
look alike there, which is exactly when a mode flag is tempting. No flag and no
folding the bodies in — the same argument as the two task rows' shell: a
component covering all four would be a config blob, not a card.
