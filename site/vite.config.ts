import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// base "./": the build also opens from a sub-folder. Port 5174: it runs beside the portal (5173).
export default defineConfig({ base: "./", plugins: [react()], server: { host: "127.0.0.1", port: 5174, strictPort: true, fs: { allow: [".."] } }, build: { chunkSizeWarningLimit: 900 } });
