# Phase 3e — Board templates

Creating a board can start from a predefined template — columns,
labels and optional sample cards — instead of an empty board. The
**Blank board** choice is the default and behaves exactly as board
creation always did. Saving your own board as a template, and template
automations, are out of scope for this phase (automations are Phase
3f; see the seam below).

## Templates

Definitions are versioned data in code
(`packages/shared/src/domain/templates.ts`), validated by Zod at load:
unique columns/labels, sample cards referencing only real columns and
labels, and hard caps (8 columns, 12 labels, 12 sample cards) so a
template can never seed an unbounded board. There is no template
table: seeding writes ordinary columns, labels and cards.

| Id                | Name            | Columns                                                       |
| ----------------- | --------------- | ------------------------------------------------------------- |
| `software-sprint` | Software sprint | Backlog · Ready · In progress · In review · QA · Done         |
| `simple-kanban`   | Simple Kanban   | To do · Doing · Done                                          |
| `bug-triage`      | Bug triage      | New · Triaging · Confirmed · Fixing · Verifying · Closed      |
| `product-launch`  | Product launch  | Ideas · Planning · In production · Ready to launch · Launched |
| `personal`        | Personal        | Inbox · Today · This week · Waiting · Done                    |

Each template also carries its labels (with colours) and 4–6 sample
cards that teach the flow. Samples are unassigned and dateless: they
show how the board works without inventing owners or deadlines, and
they are ordinary cards — edit, move or archive them freely.

Every definition has a `version`. Editing a template later bumps its
version; boards created earlier keep the content they were seeded
with, and their creation history records the version they came from.

## API

`POST /boards` is the same route, with two optional fields
(`createBoardSchema` in `packages/shared`):

```json
{
  "name": "Sprint board",
  "templateId": "software-sprint",
  "includeSampleCards": true
}
```

- No `templateId` → blank board, unchanged. `includeSampleCards`
  without a template is ignored; with a template it defaults to
  `true`.
- Unknown `templateId` → one consistent `400 BAD_REQUEST`
  ("Unknown board template"), and nothing is created.
- The authenticated creator is the board's `owner`, as before.
- Board, membership, template seed and history commit in **one
  transaction**: a failure mid-seed leaves no half-made board.
  Seeded orders use the usual 1024 fractional steps, so moves,
  archiving and rebalancing treat seeded content like hand-made
  content.
- Anti-abuse: at most 60 boards per account per rolling hour
  (`429 RATE_LIMITED`), counted inside the creation transaction —
  generous for a person and for the shared demo account, small enough
  that scripted creation cannot flood the database with seeded rows.
  The definition caps above bound each single creation.
- Renaming (`PATCH /boards/:id`) only accepts the name; a template
  can never re-seed an existing board.

## Activity

Board creation now starts the board's history: one `board.created`
entry (migration `0008_phase3_templates.sql` only widens the activity
action check; there is no other schema change), written in the
creation transaction at seq 1 so the snapshot sequence and the log
agree from the first load. Metadata snapshots the board name and,
for template boards, `templateId`, `templateName`,
`templateVersion` and whether samples were included — rendered as
"Maya Chen created the board “Sprint board” from the Software sprint
template". No realtime event is published: nobody can be subscribed
to a board that did not exist a moment ago.

## Registration decision

A new account's first board is seeded as **Simple Kanban with its
sample cards**, still named "My first board". Rationale: the first
screen now shows how Flowboard flows — columns to drag between,
labels, cards to open — instead of an empty board that has to be
explained. Renaming it or archiving the samples takes seconds, and
blank boards remain one choice away in the gallery. The seed runs in
the registration transaction, so an account never ends up with a
half-made first board.

## Demo seed

Unchanged, deliberately not shared with the Software sprint template.
The demo sprint is canonical showcase content with stable ids,
assignees, due dates, comments, checklists and archived history that
the seed restores on every run; the template is a small generic
starter. Coupling them would let a template tweak rewrite the public
demo (or a demo tweak change what new users get), so they only share
the column names by coincidence of both describing a sprint. The
visible demo stays at 22 active cards with the Sprint 23 trash.

## Automations seam (Phase 3f)

Each template definition carries `automations: []`, capped at zero
entries by its Zod schema so nothing can run yet. Phase 3f will
define the rule shape and fill these lists; keeping the field in the
definition now means that work extends templates instead of
reshaping them. No automation rules exist in 3e.

## UI

**New board** opens a gallery dialog: Blank board first and selected
by default, then the five templates as radio cards (arrow keys,
Home/End, roving focus). Each card previews the exact board it will
seed — miniature column lanes with a bar per sample card, label dots
and exact counts — in light and dark themes, one column on small
screens. Selecting a template prefills its suggested board name;
a name typed by hand is never overwritten when switching templates.
The **Sample cards** switch (disabled for blank) updates every
preview and the summary line before anything is created. Errors are
shown inline in the dialog, focus is visible throughout, and
`prefers-reduced-motion` disables the transitions. On success the
app lands on the newly created board.

## Tests

- `tests/shared/unit/templates.test.ts`: the five definitions in
  order, schema validity, caps, uniqueness, sample references, empty
  automations, unknown-id lookup, malformed-definition rejection,
  create/rename schema rules, `board.created` rendering.
- `tests/api/integration/templates.integration.test.ts`: per-template
  exact columns/labels/sample order and label wiring, owner role,
  `board.created` metadata and seq, cross-user isolation,
  samples-off seeding, blank creation unchanged, unknown template
  400 with nothing created, malformed fields, unauthenticated 401,
  mid-seed failure rollback, rename never re-seeds, registration
  first board, and the creation rate limit.
- `tests/api/integration/migrate.integration.test.ts`: migration
  0008 applies and is idempotent.
- `tests/web/e2e/board.spec.ts`: fresh account lands on the Kanban
  first board; gallery keyboard navigation and suggested names;
  Bug triage created without samples; Personal created with samples;
  blank board still empty; landing on each created board.
