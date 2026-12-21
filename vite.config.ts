import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  worker: { format: "es" },
  // Vite only finds these once a worker starts, and would then reload the page and lose the fonts.
  optimizeDeps: { include: ["fflate", "svg2ttf", "woff2-encoder"] },
});
