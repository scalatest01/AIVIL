import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The site is served from build/, as before.
export default defineConfig({
  plugins: [react()],
  build: { outDir: "build" },
  server: { port: 3000 },
});
