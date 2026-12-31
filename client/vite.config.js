import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

function buildCspPlugin() {
  return {
    name: "inject-production-csp",
    apply: "build",
    transformIndexHtml() {
      const connectSources = ["'self'"];
      const apiBase = String(process.env.VITE_API_BASE_URL || "").trim();
      if (apiBase) {
        try {
          const origin = new URL(apiBase).origin;
          if (!connectSources.includes(origin)) connectSources.push(origin);
        } catch {
          // Ignore invalid VITE_API_BASE_URL
        }
      }
      const policy = [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "font-src 'self' data:",
        `connect-src ${connectSources.join(" ")}`,
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
      ].join("; ");
      return [
        {
          tag: "meta",
          attrs: {
            "http-equiv": "Content-Security-Policy",
            content: policy,
          },
          injectTo: "head-prepend",
        },
      ];
    },
  };
}

export default defineConfig({
  plugins: [react(), buildCspPlugin()],
  base: process.env.VITE_BASE_PATH || "/",
  server: {
    host: "0.0.0.0",
    port: 5173,
    proxy: { "/api": { target: "http://localhost:3001", changeOrigin: true } },
  },
});
