import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      // Dev: forward API calls (and live note editing's WebSockets) to the Fastify server.
      "/api": { target: "http://localhost:3000", ws: true },
    },
  },
  build: {
    outDir: "dist",
  },
});
