import { defineConfig } from "vite";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export default defineConfig({
  base: "./",
  // Parallel browser fixtures must not replace the live dev server's optimized dependencies.
  cacheDir: process.env.BOOST_VITE_CACHE_DIR ?? "node_modules/.vite",
  resolve: { alias: { buffer: require.resolve("buffer/") } },
  optimizeDeps: { exclude: ["maplibre-gl"] },
  worker: { format: "es" },
  build: {
    outDir: "assets/built",
    emptyOutDir: true,
    lib: {
      entry: "src/app.ts",
      formats: ["es"],
      fileName: () => "app.js",
      cssFileName: "app",
    },
    rollupOptions: { output: { assetFileNames: "[name][extname]" } },
  },
});
