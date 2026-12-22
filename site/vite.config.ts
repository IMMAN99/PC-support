import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { vazirmatnFiles } from "../portal/vazirmatn-files";

const here = dirname(fileURLToPath(import.meta.url));
// base "./": the build also opens from a sub-folder. Port 5174: it runs beside the portal (5173). 404 and 50x are pages of their own, for the web server.
export default defineConfig({ base: "./", plugins: [vazirmatnFiles(here), react()], server: { host: "127.0.0.1", port: 5174, strictPort: true, fs: { allow: [".."] } },
  build: { license: { fileName: "licenses.md" }, chunkSizeWarningLimit: 900, rolldownOptions: { input: ["index.html", "404.html", "50x.html"] } } });
