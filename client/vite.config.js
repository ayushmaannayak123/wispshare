import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  // Absolute site URL for link-preview tags. Vercel sets VERCEL_PROJECT_PRODUCTION_URL automatically.
  const siteUrl = (
    env.VITE_SITE_URL ||
    (env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : "")
  ).replace(/\/$/, "");

  return {
    plugins: [
      react(),
      {
        name: "site-url",
        transformIndexHtml: (html) => html.replaceAll("__SITE_URL__", siteUrl),
      },
    ],
    build: {
      rollupOptions: {
        output: {
          manualChunks: {
            editor: [
              "@codemirror/state",
              "@codemirror/view",
              "@codemirror/commands",
              "@codemirror/language",
              "@codemirror/autocomplete",
              "y-codemirror.next",
            ],
            yjs: ["yjs", "y-protocols/awareness"],
          },
        },
      },
    },
  };
});
