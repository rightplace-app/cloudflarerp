// Test-only resolution: one React for the page and the linked packages it imports.
import path from "node:path";
import { defineConfig } from "vitest/config";

const modules = path.resolve(__dirname, "node_modules");

export default defineConfig({
  test: { server: { deps: { inline: [/@tanstack/, /@radix-ui/, /react-remove-scroll/, /react-style-singleton/, /use-callback-ref/, /use-sidecar/, /@floating-ui/] } } },
  resolve: {
    // The other build of some dropdown helpers loads a React of its own.
    mainFields: ["module", "main"],
    dedupe: ["react", "react-dom"],
    alias: {
      "@/lib/utils": path.resolve(__dirname, "../../rightplace-project/packages/smart-table/src/lib/utils.ts"),
      // Asked for by the linked packages too.
      "@rightplace/ui": path.join(modules, "@rightplace/ui"),
      react: path.join(modules, "react"),
      "react-dom": path.join(modules, "react-dom"),
    },
  },
});
