# Webfont Converter

Convert OTF and TTF fonts to WOFF and WOFF2 locally in your browser. Files never leave your device — there is no backend server, no cloud storage, and no environment variables required.

## How It Works

- **SFNT validation** (`src/lib/sfnt.ts`): Parses and validates OpenType/TrueType headers, table offsets, bounds, overlaps, and required tables before conversion.
- **WOFF 1.0** (`src/lib/woff.ts`): Losslessly wraps every source SFNT table byte-for-byte with per-table zlib compression (`fflate`), preserving `GSUB`, `GPOS`, `fvar`, and all other OpenType tables.
- **WOFF2** (`src/lib/woff2.ts`): Compresses fonts with Google's reference `woff2` encoder compiled to WebAssembly (`wawoff2`).
- **Web Worker** (`src/worker/converter.worker.ts`): Runs conversion off the main thread with live per-file, per-stage progress so multi-MB fonts keep the UI responsive.
- **ZIP export** (`src/lib/zip.ts`): Packages valid outputs in-browser with `fflate`, disambiguating colliding base names (such as `Foo.otf` + `Foo.ttf`).

## Development

```bash
bun install
bun run dev
```

## Verification

```bash
bun run typecheck
bun run test
bun run build
```

## Deployment

`bun run build` outputs a static site in `dist/` that can be served from any static host (Cloudflare Pages, Vercel, Netlify, GitHub Pages, S3, or `bun run preview`) with no environment variables.
