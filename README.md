# Tessara

A collaborative block editor. The editor runs entirely in the browser.

## The name

Tessara is a twist on *tessera*, the small tile used to build a mosaic. In
Tessara each block is a tile, and the document is the mosaic.

## Status

Early development. Documents persist locally and sync live between open browser
tabs. The server can create accounts, confirm email addresses, log users in and
reset passwords, but there are no screens for that yet, and the editor doesn't use
accounts.

## Development

Requires Node 22 or newer and pnpm.

```
pnpm install      # install dependencies
pnpm dev          # start the dev server at http://localhost:5173
pnpm test         # run the tests
pnpm lint         # lint the code
pnpm typecheck    # type-check the project
pnpm build        # type-check and build for production
pnpm start        # serve that build at http://localhost:4173
pnpm db:generate  # write a migration after a change to the tables
pnpm db:migrate   # bring the database in DATABASE_URL up to date
pnpm gmail:connect # allow the server to send from a Gmail account
```

The browser stores documents for each address and port separately, so a
document made on one port does not show up on another.

### Database

Development needs no database server and no settings. The first request that
needs the database creates a small Postgres (PGlite) in the folder `.pglite` and
runs the migrations. To start again with an empty database, stop the dev server
and delete that folder. Restart the dev server after adding a migration.

The tables are defined in `src/server/db/schema.ts`. After changing them, run
`pnpm db:generate` and commit the new files in `src/server/db/migrations`.

### Emails

Without the Gmail settings in `.env.example`, development sends no email. It is
printed in the terminal of the dev server, with its code. With them, emails are
really sent. `.env.example` also has the steps to get them.

## License

Copyright (c) 2026 Pranshul Madan. All rights reserved. The source is public to view, but it may not be used, copied, modified or distributed without permission. See [LICENSE](LICENSE).
