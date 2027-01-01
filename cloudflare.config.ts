import { bindings, defineConfig, defineWorker, triggers } from "cf/config";

export default defineConfig({
  worker: defineWorker({
    name: "bizvoxa",
    entrypoint: "./worker.ts",
    compatibilityDate: "2026-12-31",
    domains: ["bizvoxa.top"],
    triggers: [
      triggers.scheduled({ schedule: "0 3 * * *" }),
    ],
    observability: {
      enabled: true,
      logs: {
        enabled: true,
      },
      traces: {
        enabled: true,
      },
    },
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    env: {
      ASSETS: bindings.assets(),
      SITE_URL: bindings.text("https://bizvoxa.top"),
      NEXT_PUBLIC_SITE_URL: bindings.text("https://bizvoxa.top"),
      NEXT_PUBLIC_APP_LOCALE: bindings.text("en"),
      TRUSTED_CLIENT_IP_HEADER: bindings.text("cf-connecting-ip"),
      NEXT_PUBLIC_SUPABASE_URL: bindings.text("https://pdujqwuvabmgmgigzfnt.supabase.co"),
      NEXT_PUBLIC_SUPABASE_ANON_KEY: bindings.secret(),
      SUPABASE_SERVICE_ROLE_KEY: bindings.secret(),
      ENCRYPTION_KEY: bindings.secret(),
    },
  }),
});
