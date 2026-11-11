import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));
const page = (path) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  root,
  publicDir: "public",
  server: { host: "127.0.0.1", port: 4173, strictPort: true },
  preview: { host: "127.0.0.1", port: 4173, strictPort: true },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: { home: page("./index.html"), help: page("./help/index.html"), feedback: page("./feedback/index.html"), terms: page("./terms/index.html"), privacy: page("./privacy/index.html") },
    },
  },
});
