# Decisions

A log of contract and design decisions. Add an entry, in the same PR, for any
change to `src/model/types.ts`, `src/editor/contracts.ts` or
`src/sync/types.ts`, or any change to a decision below.

Format: `## D-NNN: Title (YYYY-MM-DD)`, then Context, Decision, Consequences.

## D-001: Flat block list for the MVP (2026-12-14)

**Context:** Nested blocks (indented lists, toggles) complicate split, merge,
drag and undo.
**Decision:** A document is a flat ordered list. Bulleted items have no
indent level.
**Consequences:** Indentation would mean adding a `depth` field later, plus a
new decision entry.

## D-002: Yjs layout is a block map plus an order array (2026-12-14)

**Context:** A `Y.Map` can't be moved within a `Y.Array`. It would have to be
deleted and recreated, which drops concurrent text edits to that block.
**Decision:** Blocks live in `blocks: Y.Map<Y.Map>` keyed by id. Order lives
in `order: Y.Array<string>`. A move only touches `order`. Readers dedupe ids.
**Consequences:** Concurrent moves of the same block can briefly produce a
duplicate id, which readers drop. Orphaned block maps are ignored.

## D-003: Components consume hooks through one module, backed by a mock (2026-12-14)

**Context:** UI and editor logic are built in parallel.
**Decision:** Components import hooks only from `src/editor/hooks.ts`. It
re-exports an in-memory mock until the real implementation is complete.
**Consequences:** The mock must follow the contract closely enough for UI
work to be meaningful. It doesn't need Yjs or full keyboard behavior.

## D-004: All keyboard behavior is decided by the editor (2026-12-14)

**Context:** Split, merge, slash-menu navigation and undo are logic that
must be tested, not styled.
**Decision:** Components forward every keydown, with `CaretInfo`, to
`BlockController.onKeyDown`. The editor calls `preventDefault()` on keys it
handles.
**Consequences:** Components still compute caret info from the DOM, the only
DOM-dependent part of keyboard handling.

## D-005: One document per browser for the MVP (2026-12-14)

**Decision:** Every tab opens the room `tessara:default`. Multiple documents
and routing come after the MVP.
