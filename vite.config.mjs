import { defineConfig } from "vite";

// QuickEdit Lite: everything runs in the browser, built as static files (Render static site, Hugging Face static
// Space, Netlify, GitHub Pages...). `npm run dev` to work on it, `npm run build` to build into lite/dist/.
export default defineConfig({
  base: "./",
  server: { port: 5174, strictPort: true },
  preview: { port: 4174 },
  build: { outDir: "dist", emptyOutDir: true },
});
