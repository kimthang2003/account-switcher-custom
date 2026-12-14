import type { PaseoApi } from "./paseo-api";

export const QUOTA_CHECK_INTERVAL = 30 * 60_000;

/** Keep periodic checks independent of turn frequency and prevent overlapping sweeps. */
export class QuotaScheduler {
  private paseo: PaseoApi | undefined;
  private running = false;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(private readonly sweep: (paseo: PaseoApi) => Promise<void>) {
    this.timer = setInterval(() => { void this.check(); }, QUOTA_CHECK_INTERVAL);
    this.timer.unref();
  }

  connect(paseo: PaseoApi): void { this.paseo = paseo; }

  close(): void {
    clearInterval(this.timer);
    this.paseo = undefined;
  }

  private async check(): Promise<void> {
    if (!this.paseo || this.running) return;
    this.running = true;
    try { await this.sweep(this.paseo); }
    catch (error) { console.error("Could not complete the scheduled quota check:", error); }
    finally { this.running = false; }
  }
}
