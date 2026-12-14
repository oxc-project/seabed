import { defineConfig } from "void/config";

export default defineConfig({
  head: {
    htmlAttrs: { lang: "en" },
    meta: [
      { charset: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "description", content: "Instruction counts for Oxc benchmarks, compared across commits." },
    ],
    link: [{ rel: "icon", href: "/favicon.svg", type: "image/svg+xml" }],
  },
  routing: {
    typedRoutes: true,
  },
  worker: {
    compatibility_date: "2026-03-24",
  },
});
