# Webfont Converter

Converts OTF and TTF fonts to WOFF and WOFF2. Everything runs in the browser: there is no server, no upload and no configuration.

```bash
bun install
bun run dev      # local server
bun test         # conversion tests
bun run build    # typecheck, then static site in dist/
```

Deploy `dist/` to any static host.

- `src/woff.ts` wraps the original font tables in a WOFF container without parsing or changing them.
- WOFF2 comes from [woff2-encoder](https://github.com/itskyedo/woff2-encoder), Google's encoder compiled to WebAssembly.
- `src/worker.ts` runs both off the main thread. `src/main.ts` loads each result as a `FontFace` before offering it for download.
