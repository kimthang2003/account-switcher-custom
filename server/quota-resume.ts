import { randomUUID } from "node:crypto";
import type { Provider, QuotaWait, UsageSnapshot } from "../shared/contracts";
import { idleForSwitch } from "../shared/switch-readiness";
import type { AccountController } from "./controller";
import type { PaseoApi } from "./paseo-api";
import { accountWindows, blocker, fullUntilReset } from "./selection";
import { boundAccount, type Registry } from "./store";
import { appendFailoverRow } from "./timeline";

type Controller = Pick<AccountController, "ready" | "store" | "usage">;
type LiveAgent = NonNullable<Awaited<ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["refresh"]>>>["agent"];

export class QuotaResume {
  private paseo: PaseoApi | undefined;
  private running = false;
  private closed = false;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly initialized: Promise<void>;

  constructor(private readonly controller: Controller, private readonly now = Date.now) {
    this.initialized = controller.ready.then(async () => {
      // A send interrupted by a crash has an unknown delivery outcome. Keep it visible for manual recovery.
      await controller.store.change(state => {
        for (const wait of state.quotaWaits) if (wait.status === "sending") {
          wait.status = "error";
          wait.error = "Delivery was interrupted. Check the chat and send Continue manually.";
        }
      });
    });
    void this.initialized.catch(error => console.error("Could not restore quota waits:", error));
    this.timer = setInterval(() => { void this.check().catch(error => console.error("Could not check quota waits:", error)); }, 30_000);
    this.timer.unref();
  }

  connect(paseo: PaseoApi): void { this.paseo = paseo; }
  async wakeAccount(accountId: string): Promise<void> {
    await this.initialized;
    await this.controller.store.change(state => {
      for (const wait of state.quotaWaits) if (wait.accountId === accountId && wait.status === "waiting") wait.nextCheckAt = this.now();
    });
    await this.check();
  }
  close(): void { this.closed = true; clearInterval(this.timer); this.paseo = undefined; }

  async record(paseo: PaseoApi, input: {
    agentId: string; accountId: string; provider: Provider; turnId: string | null;
    resetsAt: string | null; live: LiveAgent;
  }): Promise<void> {
    this.connect(paseo);
    await this.initialized;
    if (this.closed) return;
    const wait = await this.controller.store.change(state => {
      const account = state.accounts.find(account => account.id === input.accountId);
      if (!state.quotaResume[input.provider] || !account ||
          boundAccount(state, input.agentId, input.provider) !== input.accountId || !idleForSwitch(input.live)) return null;
      const previous = state.quotaWaits.find(wait => wait.agentId === input.agentId);
      if (previous && previous.turnId === input.turnId && previous.accountId === input.accountId) return null;
      const reset = Date.parse(input.resetsAt ?? "");
      const entry: QuotaWait = {
        id: randomUUID(), agentId: input.agentId, accountId: input.accountId, provider: input.provider,
        turnId: input.turnId, title: input.live.title ?? null, createdAt: new Date(this.now()).toISOString(),
        resetsAt: input.resetsAt, nextCheckAt: Number.isFinite(reset) ? Math.max(this.now(), reset + 1_000) : this.now() + 60_000,
        lastUserMessageAt: input.live.lastUserMessageAt ?? null, accountEmail: account.email, accountGeneration: account.generation,
        status: "waiting", error: null,
      };
      state.quotaWaits = state.quotaWaits.filter(wait => wait.agentId !== input.agentId);
      state.quotaWaits.push(entry);
      return entry;
    });
    if (wait) await this.note(paseo, wait, "waiting");
  }

  async cancel(agentId: string): Promise<void> {
    await this.initialized;
    await this.controller.store.change(state => {
      state.quotaWaits = state.quotaWaits.filter(wait => wait.agentId !== agentId || wait.status === "sending");
    });
  }

  private valid(state: Registry, wait: QuotaWait, live: LiveAgent): boolean {
    const binding = state.bindings.find(binding => binding.agentId === wait.agentId);
    const account = state.accounts.find(account => account.id === wait.accountId);
    return state.quotaResume[wait.provider] && state.integration.enabled &&
      state.integration.providers.includes(wait.provider) &&
      live.provider === wait.provider && !live.archivedAt && live.status !== "closed" &&
      (live.lastUserMessageAt ?? null) === wait.lastUserMessageAt &&
      account?.generation === wait.accountGeneration && !account.paused && account.email === wait.accountEmail &&
      boundAccount(state, wait.agentId, wait.provider) === wait.accountId &&
      !binding?.pendingAccountId && binding?.status !== "switching";
  }

  private async remove(wait: QuotaWait): Promise<void> {
    await this.controller.store.change(state => { state.quotaWaits = state.quotaWaits.filter(row => row.id !== wait.id); });
  }

  private async defer(wait: QuotaWait, snapshot?: UsageSnapshot): Promise<void> {
    const resets = accountWindows(snapshot).filter(window => fullUntilReset(window, this.now())).map(window => Date.parse(window.resetsAt!));
    const reset = resets.length ? Math.max(...resets) : NaN;
    const retry = Date.parse(snapshot?.nextRetryAt ?? "");
    await this.controller.store.change(state => {
      const row = state.quotaWaits.find(row => row.id === wait.id);
      if (!row || row.status !== "waiting") return;
      if (Number.isFinite(reset)) row.resetsAt = new Date(reset).toISOString();
      row.nextCheckAt = Math.max(this.now() + 60_000, Number.isFinite(reset) ? reset + 1_000 : 0, Number.isFinite(retry) ? retry : 0);
    });
  }

  private canResume(snapshot: UsageSnapshot | undefined, model: string | null): boolean {
    if (!snapshot || snapshot.status !== "ok") return false;
    const fetched = Date.parse(snapshot.fetchedAt ?? "");
    if (!Number.isFinite(fetched) || fetched > this.now() || this.now() - fetched > 120_000 || blocker(snapshot, model, this.now())) return false;
    if (snapshot.provider === "codex" && snapshot.usageAllowed === true) return true;
    // An old reset timestamp alone cannot prove that the allowance has recovered.
    const measured = accountWindows(snapshot).filter(window => window.usedPercent !== null);
    return measured.length > 0 && measured.every(window => window.usedPercent! < 100);
  }

  async check(): Promise<void> {
    const paseo = this.paseo;
    if (this.closed || this.running || !paseo) return;
    this.running = true;
    try {
      await this.initialized;
      if (!await this.controller.usage.checksEnabled()) return;
      const state = await this.controller.store.read();
      const readings = new Map<string, UsageSnapshot[]>();
      for (const wait of state.quotaWaits) {
        if (this.closed) break;
        try {
          const live = (await paseo.agents.ref(wait.agentId).refresh())?.agent;
          const current = await this.controller.store.read();
          // Keep the wait intact while its account is reserved; unpausing permits later checks again.
          if(current.accounts.find(account=>account.id===wait.accountId)?.paused)continue;
          if (!live || !this.valid(current, wait, live)) { await this.remove(wait); continue; }
          if (wait.status !== "waiting" || wait.nextCheckAt > this.now()) continue;
          if (!idleForSwitch(live)) { await this.defer(wait); continue; }
          if (!readings.has(wait.accountId)) readings.set(wait.accountId, await this.controller.usage.refresh(wait.accountId));
          const snapshot = readings.get(wait.accountId)!.find(snapshot => snapshot.accountId === wait.accountId);
          if (!this.canResume(snapshot, live.runtimeInfo?.model || live.model || null)) { await this.defer(wait, snapshot); continue; }
          const latest = (await paseo.agents.ref(wait.agentId).refresh())?.agent;
          if (!latest || this.closed) continue;
          const claimed = await this.controller.store.change(state => {
            const row = state.quotaWaits.find(row => row.id === wait.id);
            if (!row || row.status !== "waiting" || !this.valid(state, wait, latest) || !idleForSwitch(latest) || this.closed) return false;
            row.status = "sending";
            return true;
          });
          if (!claimed) continue;
          try {
            await paseo.agents.ref(wait.agentId).send("Continue.", { messageId: `quota-resume-${wait.id}`, activeTurnBehavior: "steer" });
          } catch (error) {
            await this.controller.store.change(state => {
              const row = state.quotaWaits.find(row => row.id === wait.id);
              if (row) { row.status = "error"; row.error = "Could not confirm delivery. Check the chat and send Continue manually."; }
            });
            console.error(`Could not deliver quota continuation for ${wait.agentId}:`, error);
            continue;
          }
          await this.remove(wait);
          await this.note(paseo, wait, "resumed");
        } catch (error) {
          console.error(`Could not check quota continuation for ${wait.agentId}:`, error);
          await this.defer(wait);
        }
      }
    } finally { this.running = false; }
  }

  private async note(paseo: PaseoApi, wait: QuotaWait, status: "waiting" | "resumed"): Promise<void> {
    const account = (await this.controller.store.read()).accounts.find(account => account.id === wait.accountId);
    await appendFailoverRow(paseo, wait.agentId, {
      rowId: `quota-resume-${wait.id}`, state: status, from: account?.label ?? wait.accountId, fromId: wait.accountId,
      to: account?.label ?? wait.accountId, toId: wait.accountId, resetsAt: wait.resetsAt, error: null,
    });
  }
}
