import fetchHandler from "vinext/server/fetch-handler";
import { syncMetaWhatsAppPricing } from "./src/lib/whatsapp/meta-pricing-sync";

interface WorkerEnv {
  [key: string]: unknown;
}

interface WorkerExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException?(): void;
}

interface WorkerScheduledController {
  scheduledTime: number;
  cron: string;
  noRetry(): void;
}

const workerEntry = {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx: WorkerExecutionContext
  ): Promise<Response> {
    return (
      fetchHandler as unknown as {
        fetch: (req: Request, env: WorkerEnv, ctx: WorkerExecutionContext) => Promise<Response>;
      }
    ).fetch(request, env, ctx);
  },

  async scheduled(
    _controller: WorkerScheduledController,
    env: WorkerEnv,
    ctx: WorkerExecutionContext
  ): Promise<void> {
    // Ensure Cloudflare Worker bindings are readable via process.env inside shared Node/Worker modules.
    for (const [k, v] of Object.entries(env ?? {})) {
      if (typeof v === "string" && !(k in process.env)) {
        process.env[k] = v;
      }
    }
    ctx.waitUntil(
      syncMetaWhatsAppPricing({ triggerSource: "scheduled" }).catch((err) => {
        console.error("[meta-pricing-cron] scheduled sync failed:", err);
      })
    );
  },
};

export default workerEntry;
