import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  // Keep the WebAssembly URL relative to its loader in development.
  optimizeDeps: { include: ["fflate"], exclude: ["brotli-wasm"] },
  worker: { format: "es" },
});
