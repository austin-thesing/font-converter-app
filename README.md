# Webfont Converter

Choose or drop OTF and TTF files to create WOFF and WOFF2 in the browser.
Download individual files or a ZIP. A new selection replaces the old results.
No uploads, storage credentials, analytics, or conversion history.

## Run locally

Use Bun 1.4 and a current Node.js LTS for Vite. No environment variables are required.

```sh
bun install --frozen-lockfile
bun run dev
```

Run `bun run typecheck`, `bun run lint`, `bun test` and `bun run build`.
Preview the build with `bun run start`. Publish only `dist/` on any static
HTTP host that serves `.wasm` as `application/wasm`.

## Conversion

- One worker per font, processed in sequence. Each file is limited to 32 MiB.
  A stalled worker is stopped after 30 seconds. Progress counts resolved
  formats, including failures. A failed file does not cancel the batch.
- [WOFF](https://www.w3.org/TR/WOFF/) stores the original tables individually,
  using zlib only when it makes a table smaller. [WOFF2](https://www.w3.org/TR/WOFF2/)
  uses null transforms and Brotli quality 5, trading some compression for speed.
  WOFF2 omits invalidated digital signatures (DSIG).
- Each output must load with the browser’s FontFace API before it becomes a
  download. ZIP assembly also runs in a worker. Only successful results enter
  the ZIP. Duplicate names get numeric suffixes. For more than 128 MiB of
  results, use individual downloads or smaller batches to limit ZIP memory use.
- Tests use synthetic data. To smoke-test the build, choose a licensed CFF OTF,
  a TTF with the same basename, a variable TTF, and a broken file together.
  Expect six downloads, six distinct ZIP entries and one visible file error.

For personal use only. Follow the licenses of all fonts you convert.
