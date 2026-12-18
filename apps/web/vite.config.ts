import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Storage only accepts browser uploads from this exact address (WEB_ORIGIN), so
    // fail loudly instead of silently moving to 5174 when the port is taken.
    strictPort: true,
    // The page calls /api/..., and Vite forwards it to the API. To the browser it's
    // all one address, so the API needs no CORS settings.
    // Default: the API container. For `npm run dev:api`, set API_URL=http://localhost:3000
    proxy: {
      "/api": {
        target: process.env.API_URL ?? "http://localhost:3080",
        rewrite: (path) => path.replace(/^\/api/, ""),
      },
    },
  },
  test: { include: ["test/**/*.test.ts"] },
});
