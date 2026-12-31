import { defineConfig } from "vite";
import vinext from "vinext";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig(({ command }) => {
  // Never let a local `.env.local` value (`http://127.0.0.1:3000`) get baked into
  // the production Cloudflare Worker bundle. Explicit non-local origins (e.g. staging)
  // are preserved verbatim.
  if (command === "build") {
    const current = (process.env.NEXT_PUBLIC_SITE_URL ?? "").trim();
    if (!current || /127\.0\.0\.1|localhost/i.test(current)) {
      process.env.NEXT_PUBLIC_SITE_URL = process.env.SITE_URL?.trim() || "https://bizvoxa.top";
    }
  }
  return {
    plugins: [
      vinext(),
      cloudflare({
        viteEnvironment: {
          name: "rsc",
          childEnvironments: ["ssr"],
        },
      }),
    ],
  };
});
