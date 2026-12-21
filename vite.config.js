import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { sveltekit } from "@sveltejs/kit/vite";
import adapter from "@sveltejs/adapter-static";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import { paraglideVitePlugin } from "@inlang/paraglide-js";
import tailwindcss from "@tailwindcss/vite";

const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [
    paraglideVitePlugin({
      project: "./project.inlang",
      outdir: "./src/lib/paraglide",
      strategy: ["globalVariable", "baseLocale"],
    }),
    tailwindcss(),
    // SvelteKit's own settings live here since version 3 (there is no svelte.config.js).
    sveltekit({
      preprocess: vitePreprocess(),
      // Tauri has no Node.js server to do SSR, so adapter-static with a fallback to
      // index.html puts the site in SPA mode.
      // See: https://svelte.dev/docs/kit/single-page-apps
      // See: https://v2.tauri.app/start/frontend/sveltekit/ for more info
      adapter: adapter({
        fallback: "index.html",
      }),
      // The loot-picker, scratchpad, note and map routes are opened only via
      // `new WebviewWindow(...)`, not linked from any prerendered page, so
      // SvelteKit's crawler doesn't discover them. Listing them explicitly
      // forces the build to emit their index.html so the new Tauri windows
      // resolve. A window route that is not listed here 404s in production
      // only — dev serves it fine, which is how it gets missed.
      prerender: {
        entries: ["*", "/loot-picker", "/scratchpad", "/note", "/map"],
      },
      // The files ship inside the app and never change while it runs: no hourly check.
      version: {
        pollInterval: 0,
      },
    }),
  ],

  // SvelteKit 3 dropped its built-in $lib. Declared here, and for the type check in
  // tsconfig.json, every import stays as it is. SvelteKit's own `alias` option does the
  // same, but is deprecated and prints a false tsconfig warning on Windows.
  resolve: {
    alias: {
      $lib: fileURLToPath(new URL("./src/lib", import.meta.url)),
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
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
      ignored: ["**/src-tauri/**"],
    },
  },
}));
