import { DurableObject } from "cloudflare:workers";

const INACTIVITY_TIMEOUT_MS = 10 * 60 * 1000;
const CONTAINER_PORT = 8080;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Container-enabled Durable Object hosting Media Licker's Node + yt-dlp + ffmpeg runtime.
 */
export class MediaContainer extends DurableObject<Env> {
  private starting?: Promise<void>;

  private buildContainerEnv(): Record<string, string> {
    const out: Record<string, string> = {
      PORT: String(CONTAINER_PORT),
      SERVE_STATIC_WEB: "false",
      CONCURRENCY: this.env.CONCURRENCY || "3",
      MAX_FILE_MB: this.env.MAX_FILE_MB || "49",
      MAX_WEB_FILE_MB: this.env.MAX_WEB_FILE_MB || "2048",
      MAX_DURATION_SEC: this.env.MAX_DURATION_SEC || "3600",
      RATE_LIMIT_MAX: this.env.RATE_LIMIT_MAX || "20",
      RATE_LIMIT_WINDOW_MS: this.env.RATE_LIMIT_WINDOW_MS || "60000",
    };

    const optionalKeys: Array<keyof Env> = [
      "BOT_TOKEN",
      "TELEGRAM_WEBHOOK_SECRET",
      "ALLOWED_USER_IDS",
      "COOKIES_B64",
      "BGUTIL_POT_URL",
      "INTERNAL_API_SECRET",
      "PUBLIC_BASE_URL",
      "R2_UPLOAD_ENDPOINT",
      "WEBHOOK_URL",
      "TELEGRAM_API_ROOT",
      "TG_API_ID",
      "TG_API_HASH",
      "TG_SESSION",
    ];

    for (const key of optionalKeys) {
      const val = this.env[key];
      if (typeof val === "string" && val.length > 0) {
        out[key as string] = val;
      }
    }

    return out;
  }

  private async ensureReady(): Promise<void> {
    const container = this.ctx.container;
    if (!container) {
      throw new Error("Container binding is not configured on MediaContainer.");
    }

    await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);

    if (!container.running) {
      this.starting ??= (async () => {
        container.start({
          enableInternet: true,
          env: this.buildContainerEnv(),
        });

        // Wait up to 15s for Node HTTP server inside container to accept connections
        const port = container.getTcpPort(CONTAINER_PORT);
        for (let attempt = 0; attempt < 30; attempt++) {
          try {
            const res = await port.fetch(new Request("http://container/health"));
            if (res.ok) return;
          } catch {
            // Container still booting
          }
          await sleep(500);
        }
        throw new Error("Container did not become healthy in time.");
      })().finally(() => {
        this.starting = undefined;
      });
      await this.starting;
    }
  }

  async fetch(request: Request): Promise<Response> {
    await this.ensureReady();
    const container = this.ctx.container!;
    await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);
    const port = container.getTcpPort(CONTAINER_PORT);
    return port.fetch(request);
  }
}
