import type { PluginLifecycleEvents } from "@getpaseo/plugin/server";
import type { UsageSnapshot } from "../shared/contracts";
import type { PaseoApi } from "./paseo-api";
import { accountWindows, defaultBlocker, fullUntilReset, launchOrder, type SelectionAccount } from "./selection";

export type FailoverDecision =
  | { kind: "offer"; fromId: string; toId: string; resetsAt: string | null }
  | { kind: "none"; fromId: string; resetsAt: string | null };

/** What to do after an agent's turn failed on `currentId`. Paseo does not say why a turn failed, so the only evidence
 * is the plugin's own readings: null unless they show the account is used up (a full account-wide window until a future
 * reset, or the provider's own "not allowed"). A plan that lacks the model is not a limit and gives null as well.
 * Readings are taken as given; the caller refreshes them first. `resetsAt` is the latest end of the full windows:
 * the account stays blocked until the last of them resets; null when the evidence carries none.
 * The replacement is the first account a new agent would try instead. */
export function failoverDecision(input: { currentId: string; accounts: readonly SelectionAccount[]; usage: readonly UsageSnapshot[]; model: string | null; now: number; remainingSteps?: number }): FailoverDecision | null {
  const { currentId, usage, now } = input;
  const evidence = { ...input, defaultId: currentId };
  if (defaultBlocker(evidence) !== "exhausted") return null;
  const resets = accountWindows(usage.find(item => item.accountId === currentId))
    .filter(window => fullUntilReset(window, now))
    .map(window => window.resetsAt!)
    .sort((a, b) => Date.parse(b) - Date.parse(a));
  const resetsAt = resets[0] ?? null;
  const toId = launchOrder(evidence).find(id => id !== currentId);
  return toId ? { kind: "offer", fromId: currentId, toId, resetsAt } : { kind: "none", fromId: currentId, resetsAt };
}

type Turn = PluginLifecycleEvents["agent.turn_ended"];
type AgentHandle = ReturnType<PaseoApi["agents"]["ref"]>;

/** Recent versions of Paseo omit the timeline from the hook. Read one bounded page
 * and use only the latest checklist from this turn, so a previous task cannot inflate the reserve. */
export async function remainingCodexSteps(agent: AgentHandle, turnId: Turn["turnId"], timeline: Turn["timeline"] = []): Promise<number | undefined> {
  let plan = timeline.findLast(item => item.type === "todo");
  if (!plan && agent.timeline?.refetch) {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const page = await Promise.race([
        agent.timeline.refetch({ direction: "tail", limit: 100 }),
        new Promise<undefined>(resolve => { timeout = setTimeout(() => resolve(undefined), 1_000); }),
      ]);
      if (page && !page.error) {
        const lastTurn = turnId ?? page.entries.findLast(entry => entry.turnId)?.turnId;
        const latest = lastTurn ? page.entries.findLast(entry => entry.turnId === lastTurn && entry.item.type === "todo") : undefined;
        if (latest?.item.type === "todo") plan = latest.item;
      }
    } catch {
      // Missing plan data uses the standard reserve.
    } finally {
      clearTimeout(timeout);
    }
  }
  return plan?.items.filter(item => !item.completed && item.status !== "completed").length;
}

/** Whether the account's paid extra usage still has room: a spend window under 100%. Claude then keeps answering past
 * a full 5-hour window, so a completed turn on such an account did not run out. */
export function extraUsageLeft(snapshot: UsageSnapshot | undefined): boolean {
  return !!snapshot?.windows.some(window => window.scope === "spend" && window.usedPercent !== null && window.usedPercent < 100);
}

/** Whether the last reading of an account, read from the cache, gives reason to read it again after a turn that completed:
 * a full account-wide window until a later reset, or the provider's "not allowed" however old, unless paid extra usage
 * still has room. Claude reports a turn its limit stopped as completed, so this keeps every ordinary completed turn from
 * costing a provider request. */
export function mayBeUsedUp(cached: UsageSnapshot | undefined, now: number): boolean {
  return !!cached && !extraUsageLeft(cached) && (cached.usageAllowed === false || accountWindows(cached).some(window => fullUntilReset(window, now)));
}

const HOUR = 3_600_000, MAX_PER_HOUR = 3;
type Switch = { turnKey: string; fromId: string; toId: string; at: number };

/** Keeps automatic switching from looping, in memory: one switch per turn, three per agent in the last hour (rolling),
 * and never to an account the agent left in that hour. `allow` only asks; `record` registers a switch that happened. */
export class AutoFailoverGuard {
  private readonly switches = new Map<string, Switch[]>();

  private recent(agentId: string, now: number): Switch[] {
    return (this.switches.get(agentId) ?? []).filter(item => now - item.at < HOUR);
  }

  allow(agentId: string, turnKey: string, fromId: string, toId: string, now: number): boolean {
    if (fromId === toId) return false;
    const recent = this.recent(agentId, now);
    return recent.length < MAX_PER_HOUR && !recent.some(item => item.turnKey === turnKey || item.fromId === toId);
  }

  /** Whether this turn already had its automatic switch: a turn reported again must not be offered or switched twice. */
  hasTurn(agentId: string, turnKey: string, now: number): boolean {
    return this.recent(agentId, now).some(item => item.turnKey === turnKey);
  }

  record(agentId: string, turnKey: string, fromId: string, toId: string, now: number): void {
    this.switches.set(agentId, [...this.recent(agentId, now), { turnKey, fromId, toId, at: now }]);
  }
}
