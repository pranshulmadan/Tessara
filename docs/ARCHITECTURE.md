# Tessara architecture

Tessara is a collaborative block editor. A document is a flat, ordered list
of blocks (paragraph, heading, to-do, bulleted list). Document state lives in
a Yjs `Y.Doc`. It is saved to IndexedDB and synced live between open tabs.
A WebSocket provider can be added later without changing editor or UI code.

Next.js builds and serves the app (D-010), but the editor runs only in the
browser. The server has accounts and sessions (D-012). The editor doesn't use
them yet, and documents stay in the browser.

Stack: React, TypeScript, Next.js, Tailwind CSS, Yjs, y-indexeddb, Postgres,
Drizzle, Better Auth, Vitest, pnpm.

## Folder layout

```
src/
  app/                  Next.js App Router, the one page
    layout.tsx          title, icon, theme script, styles
    page.tsx            the page, prerendered without the editor
    EditorLoader.tsx    loads the editor in the browser only
    Editor.tsx          renders App with the page's session
    session.ts          creates the page's editor session
    api/auth/[...all]/  the route for accounts, calls server/auth
  App.tsx               top-level composition
  model/                document data model (logic)
    types.ts            CONTRACT: block types
    schema.ts, ops.ts   Y.Doc layout and pure operations
    chain.ts            offsets in the text of joined blocks
  editor/               editor state and behavior (logic)
    contracts.ts        CONTRACT: hooks and types the UI consumes
    hooks.ts            the ONLY module components import hooks from
    real/               the implementation hooks.ts re-exports
    mock/               in-memory implementation, used by component tests
    session.ts          creates the doc, its sync connection and the store
    ...                 store, keyboard, slash commands, undo, drag
  sync/                 persistence and tab sync (logic)
    types.ts            CONTRACT: provider interface and SyncStatus
    ...                 IndexedDB and BroadcastChannel providers
  components/           UI components
    app/                AppShell, Header, ThemeToggle
    brand/              Logo
    document/           DocumentView, BlockRow
    blocks/             EditableText, BlockRenderer
    slash/              SlashMenu
    drag/               DragHandle, DropIndicator
    sync/               SyncStatusBadge
  styles/               Tailwind entry, theme tokens
  server/               runs only on the server
    settings.ts         reads the settings, clear errors when one is missing
    log.ts              describes errors without the values of a query
    db/                 schema, migrations, getDatabase()
    auth/               sign up, log in, log out, limits, requireUser()
scripts/migrate.js      runs the migrations against DATABASE_URL
docs/
  ARCHITECTURE.md       this file
  DECISIONS.md          log of contract and design decisions
.github/workflows/ci.yml  lint, typecheck, test, build on every PR
```

Logic (`model`, `editor`, `sync`) is tested with unit tests and has no
styling. UI (`components`, `styles`) only renders state and reports events,
so the two sides can be built and changed independently.

## The contracts

Three files are the contracts between logic and UI. Any change to them comes
with an entry in `docs/DECISIONS.md` in the same PR.

- `src/model/types.ts`: `Block`, `BlockId`, `BlockType`, `HeadingLevel`, `BlockKind`.
- `src/editor/contracts.ts`: `EditorHooks` and everything the UI consumes.
- `src/sync/types.ts`: `DocProvider`, `ProviderFactory`, `SyncStatus`.

### What components consume

Components import hooks only from `src/editor/hooks.ts`, and types only from
`src/editor/contracts.ts` and `src/model/types.ts`. They never import `yjs`,
`src/model/*` (except types), `src/sync/*`, or editor internals.

| Hook | Returns | Used by |
|---|---|---|
| `EditorProvider` | wraps the app | `App.tsx` |
| `useEditor()` | `EditorApi`: block ids in order, sync status, undo/redo, `focusEnd()` | DocumentView, SyncStatusBadge |
| `useBlock(id)` | `BlockController`: block snapshot, caret request, input/key/focus handlers, `toggleChecked()` | each block row |
| `useSlashMenu()` | `SlashMenuState`: open, anchor block, query, items, active index, select/close | SlashMenu |
| `useBlockDrag()` | `DragController`: dragging id, drop target, start/over/drop/cancel | BlockRow |

`hooks.ts` re-exports the real implementation (`src/editor/real/`).
`src/app/session.ts` creates one editor session per page
(`createEditorSession()` in `src/editor/session.ts`), and `src/app/Editor.tsx`
passes its store to `App`. Both load only in the browser, so nothing they import
needs to work on a server. During development, a change to code the session uses
(editor, model, sync) reloads the page, because hot reload would open a second
session. An in-memory mock (`src/editor/mock/`) with the same contract stays for
component tests.

### Rules for components

1. **The block element carries `data-block-id={id}`.** The slash menu and drag
   code use it to find a block's position on screen.
2. **Text is edited as plain text.** Each block's text is one
   `contentEditable` element (`EditableText`). On every `input` event, call
   `onTextChange(text, caret)` with the element's full plain text. Do not
   insert HTML.
3. **Every keydown goes to `onKeyDown(event, caret)`** before anything else.
   If the editor handled the key, `event.defaultPrevented` is true and the
   component does nothing more.
4. **Follow caret requests.** When `caretRequest.seq` changes, focus the
   element and put the caret at `caretRequest.offset`. Apply a request only
   once, even if the element mounts again.
5. **Text can change from outside** (another tab, undo). When `block.text`
   differs from the DOM text, replace the DOM text and keep the caret and
   selection on the same characters (`mapSelection` in `caret.ts`). Text
   inserted exactly at the caret goes after it, and text inserted at either
   edge of a selection stays outside it. Only the old and new text are known, so
   with repeated text, or several edits at once, this is a best guess. Never
   overwrite the DOM while it already matches, or the caret jumps. While an
   input method composes in the block, don't touch the DOM: merge both texts
   and update it afterwards (`composition.ts`, D-006).
6. **CaretInfo** is computed from the DOM selection: `offset`,
   `selectionLength`, and whether the caret is on the first or last visual
   line, so ArrowUp/ArrowDown can move between blocks.
7. **Keep the focused element.** A block keeps one `EditableText` when its
   type changes, and `SelectionKeeper` restores the selection when its row
   moves, so another tab's edit never takes the caret away.
8. **No editing logic in components.** Components don't decide what Enter,
   Backspace or "/" do, and don't reorder blocks themselves.
9. **Screen readers learn about the slash menu from the block's textbox**,
   which keeps the focus. `SlashMenu` sets `aria-controls`,
   `aria-autocomplete` and `aria-activedescendant` on it, so blocks don't
   render with every change of the menu. A live region also names the
   highlighted command, as not every screen reader follows
   `aria-activedescendant` in a multi-line text field.

## Editor behavior (owned by src/editor)

- **Enter** splits the block at the caret, deleting any selection first. The
  new block keeps the type for to-do (unchecked) and bulleted, and becomes a
  paragraph after a heading. Enter in an empty to-do or bulleted block turns
  it into a paragraph instead. At the start of a block with text, Enter adds
  an empty block above and leaves the caret in the text.
- **Shift+Enter** inserts `\n` inside the block.
- **Backspace** at offset 0 with no selection turns a non-paragraph block into
  a paragraph. On a paragraph, it merges the block into the previous one, with
  the caret at the join.
- **Delete** at the end of a block merges the next block into it.
- **ArrowUp** on the first line or **ArrowDown** on the last line moves to the
  previous or next block. **ArrowLeft** at offset 0 and **ArrowRight** at the
  end move to the previous or next block too.
- **"/"** typed (not pasted) at the start of a block or after whitespace opens the slash
  menu. The text after "/" filters the commands. Selecting one removes the
  "/query" text and converts the block. **Enter** or **Tab** selects the
  highlighted command, or closes the menu when nothing matches. Escape, a
  click outside, or deleting the "/" closes the menu.
- **Ctrl/Cmd+Z** undoes. **Ctrl/Cmd+Shift+Z** and **Ctrl+Y** redo. Undo covers
  only this tab's edits and restores the caret. The keys also work when focus
  is outside the text, such as on a checkbox. A paste is a step of its own.
- **Alt+Shift+ArrowUp/ArrowDown** moves the current block up or down
  (keyboard-accessible reordering).
- **While a block is dragged**, typing, pasting, clicking the empty space below
  and the keys above do nothing. Escape cancels the drag.

## Document model (Yjs)

```
Y.Doc
  "blocks": Y.Map<Y.Map>     keyed by BlockId
      each block map: type, text (Y.Text), level (headings), checked (to-dos),
                      after (joined blocks: the id of the block it continues)
  "order":  Y.Array<string>  BlockIds in document order
```

- Moving a block deletes its id from `order` and inserts it at the new index.
  The block map itself never moves.
- Readers skip ids in `order` that are missing from `blocks`, and keep only the
  first copy of a duplicated id (concurrent moves can leave a duplicate).
- Joining a block to the previous one only sets its `after`. Its map, text and
  order entry stay. Readers show a block and the blocks linked behind it (its
  chain) as one block, with the id and kind of the first and the texts one after
  the other. Links that lead nowhere or in a circle are ignored in the same way
  in every document, so no text is hidden (`readChains` in `schema.ts`, D-011).
- Everything outside `src/model` sees only shown blocks. An offset in a shown
  block's text is mapped to a `Y.Text` of its chain in `chain.ts`. Undo stores
  carets in those texts, so they stay right when blocks are joined or split.
- Moving or deleting a shown block covers its whole chain. A split copies only
  the end of the text it is in, and links the blocks behind it to the new block.
- A new, empty document gets one empty paragraph with the fixed id `root`.
  This happens only after local storage has loaded. The block comes from a Yjs
  update that is the same in every document, so when two documents each create
  it before they sync, they have the same block and the text typed in both is
  kept. If that block was deleted and the document is empty again, it gets
  `root-2`, then `root-3`, made the same way (D-009).
- Local edits run in `doc.transact(fn, LOCAL_ORIGIN)`. The undo manager
  tracks only `LOCAL_ORIGIN`, so undo never reverts another tab's edits.
- Block text is `Y.Text`. Changes are applied as a minimal diff (common
  prefix and suffix), so concurrent typing in one block merges instead of
  overwriting.

## Sync

`src/sync` attaches providers to the doc for room `tessara:default` (one
document in the MVP):

- **IndexedDB** (y-indexeddb): persistence. `whenSynced` means the stored doc
  has loaded. After a failed read or write, or when the browser closes the
  database, `syncStatus.persistence` stays `'error'` until the page is loaded
  again. Every update is committed right away, so closing the page doesn't lose
  the last edit. A page restored from the back/forward cache reads what other
  tabs stored meanwhile.
- **BroadcastChannel**: syncs open tabs with the y-protocols sync and
  awareness messages. Peer count comes from awareness.
- **WebSocket** (later): another `ProviderFactory` added to the provider list
  in the composition root. No editor or UI change.

## Server

Only routes in `src/app/api` can import `src/server`. ESLint refuses it elsewhere,
and `server-only` fails the build for every file there that uses the database, a
setting or a secret. Nothing in it connects or needs a setting until the first
request, so the app builds without any.

### Database

`getDatabase()` in `db/client.ts` is the only way to the database.

- With `DATABASE_URL`: a connection pool to Neon.
- Without it, in development: PGlite, a Postgres inside the server process, in
  the folder `.pglite`. In tests: PGlite in memory, a new one for each test file.
  Both run the migrations when they open.
- Without it, in production: an error. PGlite isn't part of that build.

| Table | Holds |
|---|---|
| `users` | username in lower case, `name` (the username as written), email in lower case |
| `accounts` | how a user logs in: one row per user with the password hash |
| `sessions` | token, end, client address and browser of each session |
| `verifications` | required by Better Auth, empty |
| `rate_limits` | attempts per client address or account name, hashed with the secret. Rows that are over are deleted about once an hour, like those of `sessions` |

Usernames and emails are unique without regard to case: the columns are unique,
and a check allows only lower case.

### Accounts

One route, `/api/auth/[...all]`, passes requests to Better Auth. Only these
endpoints are open (`auth/handler.ts`), everything else answers 404:

| Request | Body | Answer |
|---|---|---|
| `POST /api/auth/sign-up/email` | `username`, `email`, `password` | `{ user }` and the session cookie |
| `POST /api/auth/sign-in/email` | `email`, `password` | `{ user }` and the session cookie |
| `POST /api/auth/sign-in/username` | `username`, `password` | `{ user }` and the session cookie |
| `POST /api/auth/sign-out` | none | deletes the session and the cookie; if it can't, an error, and both stay |
| `GET /api/auth/get-session` | none | `{ user }`, or `null` |

`user` is always `{ id, username, email }` of the person who asks. An email
address contains `@` and a username never does, so one field can take both.
Errors are `{ code, message }`.

What happens to a request:

1. An endpoint that isn't open gets 404.
2. A POST from another site gets 403.
3. The input is reduced to the fields above. A sign-up is checked against our rules
   (`auth/rules.ts`). Better Auth checks the form of the email, the length of the
   password, and log-ins.
4. Attempts to log in or sign up are counted (`auth/limits.ts`), except a log-in
   without a name or a password. Too many get 429 with `Retry-After`: 20 an hour for
   one address, and 50 an hour for one account name.
5. Better Auth does the work. The answer is reduced to `user`.

A wrong password and an unknown user get the same answer, and both take the work of
hashing a password. A user who exists costs one more query, so the time can still
tell them apart. Signing up shows that anyway, because it says what is taken.

A session lasts 30 days and is renewed by `get-session` when it is more than a day
old. The cookie is `HttpOnly`, `SameSite=Lax` and, in production, `Secure`.

### Rules for server routes

1. A route that needs a user starts with `requireUser(request)`. It returns the
   user, or the 401 response to send.
2. Change data only in answer to POST, PUT, PATCH or DELETE. The session cookie
   is also sent when a link on another site opens a page here.
3. Log errors only through `describeError`. The message of a failed query contains
   its values.
4. Never send a user's email address to anyone else.

## Contributing

1. Work on a branch, never directly on `main`. Every change lands through a
   pull request.
2. Name branches by the kind of change:
   - `feature/<name>`: new functionality (e.g. `feature/slash-menu`)
   - `fix/<name>`: bug fixes
   - `chore/<name>`: tooling, CI, dependencies, config
   - `docs/<name>`: documentation only
3. Keep each PR small and focused on one change.
4. Run `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` before
  opening a PR. CI runs the same checks.
