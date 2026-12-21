import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

const WAWOFF2_VIRTUAL_ID = "virtual:wawoff2-compress";
const WAWOFF2_RESOLVED_ID = "\0virtual:wawoff2-compress";

function wawoff2EsmPlugin(): Plugin {
  return {
    name: "wawoff2-esm",
    resolveId(id) {
      if (id === WAWOFF2_VIRTUAL_ID) {
        return WAWOFF2_RESOLVED_ID;
      }
      return null;
    },
    load(id) {
      if (id !== WAWOFF2_RESOLVED_ID) {
        return null;
      }
      const require = createRequire(import.meta.url);
      const bindingPath = require.resolve("wawoff2/build/compress_binding.js");
      // The WASM binary is embedded as a data URI inside compress_binding.js, so
      // Node's fs/path fallbacks are never invoked. Stubbing them prevents bundlers
      // from resolving Node built-ins in browser and Web Worker bundles.
      const source = readFileSync(bindingPath, "utf8")
        .replace(/require\("fs"\)/g, "null")
        .replace(/require\("path"\)/g, "null");

      return [
        "export function createCompressModule(Module) {",
        '  var __dirname = "";',
        "  var module = undefined;",
        source,
        "  return Module;",
        "}",
      ].join("\n");
    },
  };
}

export default defineConfig({
  plugins: [react(), wawoff2EsmPlugin()],
  worker: {
    format: "es",
    plugins: () => [wawoff2EsmPlugin()],
  },
  test: {
    environment: "node",
  },
});
