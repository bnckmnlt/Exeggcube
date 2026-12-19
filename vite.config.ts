import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Tauri v2 embeds modern evergreen WebViews (Windows WebView2 Chromium 120+, Linux WebKitGTK 2.44+, macOS WKWebView 17.4+).
const TAURI_WEBVIEW_TARGETS = ["chrome120", "safari17.4"];

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  optimizeDeps: {
    include: [
      "react",
      "react-dom",
      "@ui-sdk/core",
      "@ui-sdk/react/agent",
      "@ui-sdk/react/button",
      "@ui-sdk/react/checkbox",
      "@ui-sdk/react/collapsible",
      "@ui-sdk/react/command",
      "@ui-sdk/react/dialog",
      "@ui-sdk/react/field",
      "@ui-sdk/react/input",
      "@ui-sdk/react/listbox",
      "@ui-sdk/react/menu",
      "@ui-sdk/react/meter",
      "@ui-sdk/react/progress",
      "@ui-sdk/react/radio",
      "@ui-sdk/react/resizable",
      "@ui-sdk/react/scroll-area",
      "@ui-sdk/react/segmented-control",
      "@ui-sdk/react/select",
      "@ui-sdk/react/separator",
      "@ui-sdk/react/shortcuts",
      "@ui-sdk/react/stepper",
      "@ui-sdk/react/switch",
      "@ui-sdk/react/tabs",
      "@ui-sdk/react/textarea",
      "@ui-sdk/react/toast",
      "@ui-sdk/react/toolbar",
      "@ui-sdk/react/tooltip",
    ],
  },
  server: {
    port: 1422,
    strictPort: true,
    host: "127.0.0.1",
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    target: TAURI_WEBVIEW_TARGETS,
    cssTarget: TAURI_WEBVIEW_TARGETS,
    cssMinify: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "react-vendor",
              test: /[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
              priority: 20,
            },
            {
              name: "icons",
              test: /[\\/]node_modules[\\/]lucide-react[\\/]/,
              priority: 15,
            },
          ],
        },
      },
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    css: false,
  },
});
