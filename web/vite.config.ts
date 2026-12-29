import { defineConfig } from "vite";
import path from "node:path";

export default defineConfig({
  root: import.meta.dirname,
  envDir: path.resolve(import.meta.dirname, ".."),
  publicDir: "public",
  server: { host: "127.0.0.1", port: 5425, strictPort: true },
  build: { outDir: "dist", emptyOutDir: true },
});
