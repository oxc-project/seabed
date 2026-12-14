import { voidReact } from "@void/react/plugin";
import { voidPlugin } from "void";
import { defineConfig } from "vite-plus";

export default defineConfig({
  lint: {
    plugins: ["typescript", "unicorn", "oxc", "import", "react", "promise"],
    ignorePatterns: ["**/dist/**", "**/.void/**", "**/.wrangler/**", "**/.cloudflare/**"],
  },
  fmt: {
    printWidth: 120,
    ignorePatterns: ["db/migrations/**", "pnpm-lock.yaml"],
  },
  plugins: [voidPlugin(), voidReact({ react: { compiler: true } })],
});
