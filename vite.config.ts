import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// @ts-expect-error type error without @types/node package
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react()],
  build: {
    target: "es2022",
    reportCompressedSize: false,
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      input: { desktop: "index.html", remote: "remote.html" },
      output: {
        manualChunks(id: string) {
          if (!id.includes("node_modules")) return undefined;
          const nid = id.replace(/\\/g, "/");
          if (nid.includes("/react/") || nid.includes("/react-dom/") || nid.includes("/scheduler/")) return "react";
          if (nid.includes("/@xterm/")) return "xterm";
          // react-markdown & friends are only reachable via dynamic import:
          // leave them unpinned so the bundler emits a lazy chunk that is
          // not preloaded at startup (pinning them merged them into the
          // static vendor chunk in testing).
          if (/react-markdown|remark|micromark|mdast|hast|unist|devlop|property-information|space-separated|comma-separated|vfile|bail|decode-named|character-entities|ccount|escape-string|html-void|zwitch|longest-streak|markdown-table|trim-lines|trough|unified|is-plain-obj|extend/.test(nid)) return undefined;
          return "vendor";
        },
      },
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**", "**/.qa/**", "**/test-results/**", "**/playwright-report/**"],
    },
  },
}));
