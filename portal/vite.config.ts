import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { vazirmatnFiles } from "./vazirmatn-files";

const here = dirname(fileURLToPath(import.meta.url));

// The portal calls the API on the same origin; Vite forwards /api to the backend (local only).
const proxy = { "/api": { target: "http://127.0.0.1:3000", changeOrigin: false } };

export default defineConfig({
  plugins: [vazirmatnFiles(here), react()],
  server: { host: "127.0.0.1", port: 5173, strictPort: true, proxy },
  preview: { host: "127.0.0.1", port: 5173, strictPort: true, proxy },
  build: { license: { fileName: "licenses.md" } },   // the notices Glisse and the other packages ask us to pass on
  test: { environment: "jsdom", globals: true, setupFiles: ["src/test/setup.ts"] },
});
