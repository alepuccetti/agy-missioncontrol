import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

export default defineConfig({
  plugins: [viteSingleFile()],
  build: {
    outDir: "../static/mcp",
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      input: "mcp-app.html",
    },
  },
});
