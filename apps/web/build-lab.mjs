import { mkdir, readFile, writeFile } from "node:fs/promises";
import { build } from "vite";
import react from "@vitejs/plugin-react";

const { output } = await build({
  configFile: false,
  plugins: [react()],
  publicDir: false,
  build: {
    write: false,
    cssCodeSplit: false,
    rollupOptions: {
      input: "src/lab/main.tsx",
      output: { format: "iife", inlineDynamicImports: true },
    },
  },
});

const js = output.find((file) => file.type === "chunk").code;
const css = output.find((file) => file.fileName.endsWith(".css")).source;
const html = (await readFile("lab.html", "utf8"))
  .replace("</head>", () => `<style>${css}</style></head>`)
  .replace(
    /<script type="module"[^>]+><\/script>/,
    () => `<script>${js.replace(/<\/script/gi, "<\\/script")}</script>`,
  );
await mkdir("dist-lab", { recursive: true });
await writeFile("dist-lab/index.html", html);
console.log("Offline simulation: dist-lab/index.html");
