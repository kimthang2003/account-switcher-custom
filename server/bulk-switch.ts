import { randomUUID } from "node:crypto";
import { cliName, type BulkSwitchStatus, type Provider } from "../shared/contracts";
import { idleForSwitch } from "../shared/switch-readiness";
import type { AccountController } from "./controller";
import type { PaseoApi } from "./paseo-api";
import { SwitchRefusal } from "./switching";

type Controller = Pick<AccountController, "ensureRuntime" | "store" | "checkAccount" | "accountOf" | "switcher">;
type Chat = { id: string; title: string | null };
const MAX_ISSUES = 25;
// The public directory filters helpers. Newer hosts can also expose these flags on snapshots.
const isChat = (agent: object) => Reflect.get(agent, "internal") !== true && Reflect.get(agent, "background") !== true;

export class BulkSwitch {
  private readonly jobs = new Map<string, BulkSwitchStatus>();
  private active = false;
  private closed = false;

  constructor(private readonly controller: Controller) {}

  status(accountId: string): BulkSwitchStatus | null {
    return structuredClone(this.jobs.get(accountId) ?? null);
  }

  start(paseo: PaseoApi, accountId: string): BulkSwitchStatus {
    if (this.closed) throw new SwitchRefusal("Account Switcher is stopping.");
    if (this.active) throw new SwitchRefusal("A bulk switch is already running on this host.");
    const job: BulkSwitchStatus = {
      id: randomUUID(), accountId, running: true, total: null,
      switched: 0, alreadyOnTarget: 0, skipped: 0, failed: 0, error: null, issues: [],
    };
    this.active = true;
    this.jobs.set(accountId, job);
    void this.run(paseo, job);
    return structuredClone(job);
  }

  close(): void {
    this.closed = true;
  }

  private async listChats(paseo: PaseoApi, provider: Provider): Promise<Chat[]> {
    const chats = new Map<string, Chat>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    // Finish enumerating before any switch so a directory error cannot move a partial list.
    while (!this.closed) {
      const { entries, pageInfo } = await paseo.agents.list({
        filter: { includeArchived: false }, sort: [{ key: "created_at", direction: "asc" }],
        page: { limit: 200, ...(cursor ? { cursor } : {}) },
      });
      for (const { agent } of entries) {
        if (agent.provider === provider && !agent.archivedAt && isChat(agent)) {
          chats.set(agent.id, { id: agent.id, title: agent.title });
        }
      }
      if (!pageInfo.hasMore) break;
      if (!pageInfo.nextCursor || cursors.has(pageInfo.nextCursor)) throw new Error("Invalid chat directory cursor");
      cursor = pageInfo.nextCursor;
      cursors.add(cursor);
    }
    return [...chats.values()];
  }

  private async run(paseo: PaseoApi, job: BulkSwitchStatus): Promise<void> {
    const { controller } = this;
    try {
      await controller.ensureRuntime(paseo);
      const state = await controller.store.read();
      const target = state.accounts.find(account => account.id === job.accountId);
      if (!target) throw new SwitchRefusal("The destination account no longer exists.");
      if (target.paused) throw new SwitchRefusal("The destination account is paused. Enable it in Accounts first.");
      if (!state.integration.enabled || !state.integration.providers.includes(target.provider)) {
        throw new SwitchRefusal(`Enable account switching for ${cliName[target.provider]} first.`);
      }
      if (target.loginToken) throw new SwitchRefusal("Finish signing in to the destination account first.");
      const verified = await controller.checkAccount(target.id);
      if (verified.authStatus !== "ready") throw new SwitchRefusal("Sign in to the destination account first.");

      const chats = await this.listChats(paseo, target.provider);
      job.total = chats.length;
      const switcher = controller.switcher(paseo);
      for (const chat of chats) {
        if (this.closed) return;
        try {
          const live = (await paseo.agents.ref(chat.id).refresh())?.agent;
          if (!live || live.provider !== target.provider || live.archivedAt || !isChat(live)) {
            this.issue(job, chat, "skipped", "Chat is no longer available for this provider.");
            continue;
          }
          const latest = await controller.store.read();
          const destination = latest.accounts.find(account => account.id === target.id);
          if(destination?.paused){job.error="The destination account was paused during this batch.";return;}
          if (!latest.integration.enabled || !latest.integration.providers.includes(target.provider)) {
            job.error = "Account switching was disabled during this batch.";
            return;
          }
          if (!destination || destination.generation !== verified.generation || destination.loginToken) {
            job.error = "The destination sign-in changed during this batch. Check sign-in and try again.";
            return;
          }
          const binding = latest.bindings.find(row => row.agentId === chat.id);
          const current = await controller.accountOf(paseo, chat.id, target.provider, latest);
          if (current === target.id) {
            job.alreadyOnTarget++;
          } else if (!idleForSwitch(live) || binding?.pendingAccountId || binding?.status === "switching" || !current) {
            const message = live.status === "closed" ? "Open the chat before switching it."
              : !idleForSwitch(live) ? "Wait for the chat and any permission requests to finish."
              : !current ? "The current account could not be confirmed."
              : "Finish or cancel the existing account selection first.";
            this.issue(job, chat, "skipped", message);
          } else if (!this.closed) {
            await switcher.switchTo(chat.id, target.id, current);
            job.switched++;
          }
        } catch (error) {
          const message = error instanceof SwitchRefusal ? error.message : "Switch failed. See the plugin log for details.";
          if (!(error instanceof SwitchRefusal)) console.error(`Bulk switch failed for chat ${chat.id}:`, error);
          this.issue(job, chat, "failed", message);
        }
      }
    } catch (error) {
      job.error = error instanceof SwitchRefusal ? error.message : "Could not prepare the bulk switch. See the plugin log for details.";
      if (!(error instanceof SwitchRefusal)) console.error("Could not prepare the bulk account switch:", error);
    } finally {
      job.running = false;
      this.active = false;
    }
  }

  private issue(job: BulkSwitchStatus, chat: Chat, result: "skipped" | "failed", message: string): void {
    job[result]++;
    if (job.issues.length < MAX_ISSUES) job.issues.push({ agentId: chat.id, title: chat.title, message });
  }
}
