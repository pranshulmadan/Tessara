# Tessara

A collaborative block editor that runs entirely in the browser.

## The name

Tessara is a twist on *tessera*, the small tile used to build a mosaic. In
Tessara each block is a tile, and the document is the mosaic.

## Status

Early development: frontend only, no backend. Documents persist locally and
sync live between open browser tabs.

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
```

The browser stores documents for each address and port separately, so a
document made on one port does not show up on another.

## License

Copyright (c) 2026 Pranshul Madan. All rights reserved. The source is public to view, but it may not be used, copied, modified or distributed without permission. See [LICENSE](LICENSE).
