import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "react-vendor",
              test: (id) => {
                const normalized = id.replace(/\\/g, "/");
                return (
                  normalized.includes("node_modules") &&
                  (normalized.includes("/react/") || normalized.includes("/react-dom/") || normalized.includes("/scheduler/"))
                );
              },
              priority: 20,
            },
            {
              name: "codemirror-merge",
              test: (id) => {
                const normalized = id.replace(/\\/g, "/");
                return normalized.includes("node_modules") && normalized.includes("/@codemirror/merge/");
              },
              priority: 20,
              includeDependenciesRecursively: false,
            },
            {
              name: "codemirror-core",
              tags: ["$initial"],
              test: (id) => {
                const normalized = id.replace(/\\/g, "/");
                return (
                  normalized.includes("node_modules") &&
                  !normalized.includes("/@codemirror/merge/") &&
                  (normalized.includes("/@codemirror/") || normalized.includes("/@lezer/"))
                );
              },
              priority: 10,
            },
            {
              name: "icons",
              test: (id) => {
                const normalized = id.replace(/\\/g, "/");
                return normalized.includes("node_modules") && normalized.includes("/lucide-react/");
              },
              priority: 10,
            },
          ],
        },
      },
    },
  },
});
