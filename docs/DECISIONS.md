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
**Update (2026-12-23):** `hooks.ts` now re-exports the real editor
(`src/editor/real/`). The mock is only used by component tests.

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

## D-006: Text composed by an input method is merged in the component (2026-12-23)

**Context:** Rewriting a block's DOM aborts an input method's composition, so
an edit from another tab has to wait. Until then the DOM lacks that edit, and
reporting the DOM's full text through `onTextChange` would delete it from the
document.
**Decision:** While composing, `EditableText` tracks which characters are in
the DOM and which are in the document (`composition.ts`). It reports the
document's text with the local edit applied, and shows that text once the
composition is over. The contract stays the same.
**Consequences:** Other tabs still see text as it is composed. Edits from
other tabs appear in that block only after the composition. Each document
change is seen as one replaced range, so two edits around the composed text
that arrive as one change can leave a duplicate of the text composed so far.
No text is lost.

## D-007: Components report whether text was typed or pasted (2026-12-23)

**Context:** The editor groups fast typing into one undo step. It only got the
block's new text, so a paste right after typing joined that step.
**Decision:** `BlockController.onTextChange` takes an optional `source`,
`'typing'` (the default) or `'paste'`. A paste is always a step of its own.
**Consequences:** Existing callers keep working. Other ways to enter text, such
as dropping a file, can get their own source later.

## D-008: Components report a forward delete (2026-12-24)

**Context:** The editor works out the caret from before an edit, for undo. It
can't tell Delete from Backspace by the text alone, so undoing Delete put the
caret behind the restored text.
**Decision:** `source` in `onTextChange` can also be `'deleteForward'`. It is
grouped like typing, and undoing it puts the caret back where it was.
**Consequences:** Existing callers keep working.

## D-009: Every document starts with the same first block (2026-12-28)

**Context:** Each new document created its own block map for `root`. When two
documents that had never met synced, Yjs kept one map, and the text typed in
the other was lost.
**Decision:** The first block comes from one Yjs update with fixed client ids,
so it is the same block everywhere and applying it twice does nothing. Yjs
never brings a deleted block back, so an empty document whose `root` was
deleted gets `root-2`, then `root-3`, each made the same way. The block map
uses the lowest client id and the order entry one above those Yjs gives out, so
a document stored before this change keeps its own `root`, and its place, when it
syncs with a new one.
**Consequences:** What the update writes must never change; a test checks the
exact bytes. Text typed in two new documents ends up in one paragraph, one text
after the other. Two cases still lose text typed in a new document before its
first sync: when the other document is from before this change and has its own
`root`, or when the other document has deleted `root`.

## D-010: Next.js builds and serves the app (2026-12-28)

**Context:** The app was built with Vite as static files. It will get accounts
and documents saved on a server, which need server code next to the UI.
**Decision:** Use the Next.js App Router, with one page. The server renders only
the page around the editor. The editor loads in the browser with
`ssr: false`, as it needs IndexedDB and other browser features. Vite stays only
because Vitest runs on it. `pnpm dev` keeps port 5173, because the browser
stores documents per address and port.
**Consequences:** Server code can be added later in the same project. There is
none yet, and the page still works offline once it has loaded. The browser
downloads more JavaScript than before, because Next.js brings its own. Unknown
addresses now show a "not found" page instead of the editor.
**Update (2026-12-30):** There is server code now, for accounts (D-012).

## D-011: Joining blocks links them instead of copying text (2026-12-30)

**Context:** Joining two blocks copied the second one's text into the first and
deleted the second. Two documents that did this before they synced got the text
twice, and text typed into the second block meanwhile was lost. Opposite joins,
or deleting the first block meanwhile, left an empty document.
**Decision:** A join only sets `after` in the joined block's map: the id of the
last block of the chain it now continues. Every block keeps its own `Y.Text`.
Readers show a block and the blocks linked behind it as one, with the id and
kind of the first. Every document reaches the same result from its state alone:

- A link to a missing block or to itself is ignored, so the block shows again.
- In a circle, the link of the block with the lowest id is ignored.
- Blocks linked to the same block follow it in the order of `order`, depth
  first. A linked block without an order entry comes last, by id.

Text typed where two blocks meet goes to the end of the first one. Text that
replaces other text goes where that began. A split copies only the end of the
text of the block it is in. The blocks behind it are linked to the new block.
Moving or deleting a shown block covers its whole chain.
**Consequences:** The contracts stay the same, and documents stored before have
no links and open unchanged. A tab that still runs the earlier version shows
joined blocks apart. Joined blocks stay in the document, also empty ones, so it
grows a little with every join. When another document deletes a block that was
just joined, its text goes with it. When both documents joined the same blocks,
undo may do nothing in one of them.
Splits still copy text. Two documents that split the same block before they sync
get the end of its text twice, and text typed into the part another document
splits off can end up in the other block. Avoiding that needs one text for the
whole document, and then moving blocks would lose text instead. Look at this
again before documents are shared.

## D-012: Accounts in our own Postgres, with Better Auth (2026-12-30)

**Context:** Users need accounts before documents can be saved on a server and
shared. Hosting has to be free and need no care, and a developer should be able to
start without an account anywhere.
**Decision:**

- Postgres on Neon, with Drizzle for typed queries and for migrations as SQL files.
  The driver is `pg` with a pool, as Neon recommends for Vercel, where a
  function stays warm and reuses its connections. Neon's own driver is meant for
  platforms without that.
- PGlite stands in for Neon in development and tests. It is Postgres itself,
  compiled to WebAssembly, so the same SQL and the same migrations run in both.
- Better Auth runs inside our own server code and keeps users, password hashes
  and sessions in our database. Its hashing is unchanged. A session can be ended
  at once, because every request looks it up.
- Only the endpoints we use are open. The list names what is allowed, so an
  update of the library can't open a new one.
- We count attempts ourselves instead of using Better Auth's limits. Those count
  per address and endpoint only, and an attempt starts the time again, so somebody
  who logs in now and then would be locked out after a while. Ours has fixed
  hours and also counts per account name: 20 attempts to log in for an address, 50
  for an account name, 20 sign-ups for an address. An hour of an account can
  overlap two hours of an address, so one address uses at most 40 of the 50 and
  can't lock an account.
- The client's address comes from `x-forwarded-for`, and only on Vercel, which
  overwrites that header. Elsewhere a client could forge it, so there everybody
  shares one limit. IPv6 addresses count per /64 network.

**Consequences:** PGlite has a newer Postgres version than Neon's default and a
single connection, so a new feature of Postgres has to be checked against Neon.
Several addresses together can still use up the attempts of an account for an
hour. Sessions that exist go on. The username and the email of one account count
apart, because counting them together would show that they belong together.
Signing up shows whether a username is taken, but not whether an email address is
in use. Codes sent by email confirm addresses and reset passwords (D-013).

## D-013: Codes by email to confirm an address and reset a password (2026-12-30)

**Context:** An account needs an email address that really belongs to its owner, and
a way back in when the password is forgotten. Sign-up must not tell strangers who has
an account, and nobody may take somebody else's address or keep a username without
using it. Sending has to be free, and we have no domain of our own.
**Decision:**

- *Gmail, through its API with OAuth.* Services made for sending email mostly want a
  domain of our own to send to everybody. Gmail doesn't. An account made only for
  Tessara has allowed it to send (the scope `gmail.send`), and nothing else. An app
  password over SMTP takes less setup, but whoever has it can also read and delete the
  emails of the account. The project at Google is for personal use, so Google doesn't
  have to review it, and the permission doesn't end after 7 days as in a test.
- *A code of 6 digits, not a link.* It can be typed in on the device where the sign-up
  began, wherever the email is read. A mail scanner that opens links can't use it up,
  and no secret ends up in an address bar.
- *No account before the code.* A sign-up waits in its own table, `sign_ups`, and
  becomes a user when its code is typed in. So every user is confirmed, and no other
  code has to think about users who aren't. A newer sign-up with the same address
  replaces the older one. After 24 hours a sign-up is over and its username free.
- *An address that has an account gets a code to log in to it.* Somebody who forgot
  that they have an account ends up in it instead of at an error. The account
  keeps its username, password and sessions, and what was typed at the sign-up is
  deleted. The email says so and warns not to pass the code on. Everybody else sees
  the same answers as for a new address: `isNewAccount` is only in the answer to the
  right code.
- *A code belongs to what it was made for:* the purpose, the address and, for a log-in,
  the account. If an account appears between sending and typing in, the code
  for a new account fails. It never changes an account that exists.
- *The password is asked together with the code of a sign-up.* A stranger can sign up
  with somebody's address and a password of their own. If the owner signs up at the same
  time and types in the newest code, the account would have the stranger's password.
  With the wrong password the code doesn't work, and the owner signs up again. The
  email also names the username. A cookie of the browser that began the sign-up would do
  the same, but it would stop people who change the device.
- *A reset ends every session* and every code of the user. It doesn't log in, so the new
  password is tried at once. A log-in that checked the old password or a code just
  before gets no session. For an address that isn't confirmed there is nothing to reset,
  and the answer is the same as for an unknown one.
- *The email is made and sent after the answer,* with Next's `after`. A slow mail server
  delays nobody, and the time doesn't show whether there is an account. An address
  without one gets a code in the database too, which is never sent, so that a wrong try
  takes the same work.
- *Our own small module instead of Better Auth's plugin for codes.* The plugin counts
  a wrong try by taking the code out and writing it back, so a right one fails at that
  moment. It hashes without a secret, and our own hash would not learn the address or the
  purpose. Its work differs for known and unknown addresses. It confirms an account
  without asking whose password it has.

The limits:

- 5 tries per code, and 5 codes a day for one address and purpose. That is 25 tries a
  day, or 50 for both purposes. The days are fixed, so 24 hours can touch two of them:
  at most 100 tries out of a million, 0.01 %. Somebody who guesses at new codes
  every day for a whole year, with every try there is, has a chance of about 1.8 % to be
  right once. The owner gets ten emails on each of those days and would notice.
- 10 requests for an email in 6 hours for one client address.
- 30 codes typed in within an hour from one client address. That is enough for people
  who share one, and a single address can use up the tries of only 6 codes an hour.
  Like the others, this limit counts the same for every email address.
- 50 emails for sign-ups and 30 for new passwords in 6 hours, for everybody together.
  Any 24 hours touch at most five of these times, so at most 400 emails. Gmail blocks
  an account for up to a day after about 500, and then nobody gets a code. With two
  numbers, many sign-ups can't stop people who forgot their password. One client address
  can use at most 20 of either. When such a limit stops an email, a code sent before it
  still works until its 10 minutes are over, unless a new sign-up with another password
  replaced the one it was for.

**Consequences:** Whoever reads the mailbox can get into the account, with a log-in code
as well as with a reset. Somebody who knows an address can use up its codes, and then
its owner can't confirm it or reset the password for up to a day. Logging in with the
password still works, and so do sessions. Somebody who guesses both the username and the
address of a waiting sign-up can tell that it waits, because only then is the username
not taken. That shows a sign-up, never an account. A code that is asked for in the very
moment of a reset can outlive it, but it only reaches the owner's mailbox. Many client
addresses together can use up the emails of everybody for up to 6 hours. The log then
says so. Different spellings of one mailbox, such as `ada+1@gmail.com`, count apart.
Nobody learns from the app that an email was not sent, except that none arrives.
Google ends the permission to send when the password of its account changes, when nothing
was sent for six months, or when the owner takes it back. The log then says to run
`pnpm gmail:connect` again.
Accounts from before this decision that never confirmed count as not there: they can't
log in, and a new sign-up replaces them.
**Update (2026-12-31):** Emails went through SMTP with an app password at first. Now they
go through the Gmail API with OAuth, as described above.
