# Webfont Converter

Converts fonts in the browser. Fonts are never uploaded, and there is no server, account or history. A tool by [Design X Develop](https://designxdevelop.com/).

| You add | You get |
| --- | --- |
| OTF or TTF | WOFF and WOFF2 |
| WOFF | the original OTF or TTF, and WOFF2 |
| WOFF2 | OTF or TTF, and WOFF |
| SVG font | TTF, WOFF and WOFF2 |

Collections (TTC) are not supported. Each font can be up to 30 MB once unpacked.

## Run locally

Use Bun 1.4 and a current Node.js LTS for Vite. No environment variables are needed.

```sh
bun install --frozen-lockfile
bun run dev
```

Before committing, run `bun run typecheck`, `bun run lint`, `bun run test` and `bun run build`.

## Host it

Publish `dist/` on any static host. All asset paths are relative, so it also works in a directory such
as `/webfont-converter/`. Redirect the address without the final slash to the one with it, or the
assets won’t load. The header and footer link to designxdevelop.com.

## Analytics

On designxdevelop.com the page uses the main site’s PostHog project and shares its Accept or Decline
choice. Nothing loads before a visitor accepts, or on any other address. It sends page views, counts and
formats. Click recording and session replay are off here, because they would send font names and the
specimen text. See `src/analytics.ts`.

## How it works

- `src/queue.ts` starts a new worker for each font, up to four at a time. That frees the encoder’s
  memory and keeps one bad font from affecting others. The encoder needs about 20 times the size of the
  font in memory, so large fonts wait for each other.
- `src/font.ts` writes WOFF, which is the original tables, compressed. The font is never rebuilt, so
  no features are lost.
- `src/source.ts` turns every input into OTF or TTF bytes first.
  - Unpacking a WOFF gives back the font it was made from. Only a wrong checksum or header field is
    corrected. Extra WOFF metadata is dropped.
  - Unpacking a WOFF2 gives an equivalent font, not the same bytes. Digital signatures are dropped,
    because WOFF2 can’t keep them valid.
  - SVG fonts are redrawn with TrueType curves and have no hinting or kerning. The page says so when a
    font had kerning. Only the first font in a file is used.
- WOFF2 is made with Google’s encoder at its highest compression. It takes about 2 seconds per MB.
- The browser must load each result before it is offered as a download.
- Cancel keeps finished files. Names already in use get a suffix, such as `Foo-ttf.woff2`.

The tests use made-up fonts, so the repository contains no licensed ones.

This tool is for personal use. Follow the license of every font you convert.
