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
              test: (id) =>
                id.includes("node_modules") &&
                (id.includes("/react/") || id.includes("/react-dom/") || id.includes("/scheduler/")),
              priority: 20,
            },
            {
              name: "codemirror-merge",
              test: (id) => id.includes("node_modules") && id.includes("/@codemirror/merge/"),
              priority: 20,
              includeDependenciesRecursively: false,
            },
            {
              name: "codemirror-core",
              tags: ["$initial"],
              test: (id) =>
                id.includes("node_modules") &&
                !id.includes("/@codemirror/merge/") &&
                (id.includes("/@codemirror/") || id.includes("/@lezer/")),
              priority: 10,
            },
            {
              name: "icons",
              test: (id) => id.includes("node_modules") && id.includes("/lucide-react/"),
              priority: 10,
            },
          ],
        },
      },
    },
  },
});
