import type { UsageSnapshot, UsageWindow } from "../shared/contracts";

export type SelectionAccount = { id: string; authStatus: string; paused?: boolean; loginToken?: string | null; identityKey?: string | null; email?: string | null };
export type Blocker = "exhausted" | "model";
type SelectionInput = {
  defaultId: string;
  accounts: readonly SelectionAccount[];
  usage: readonly UsageSnapshot[];
  model: string | null;
  now: number;
  remainingSteps?: number;
  preferDefault?: boolean;
};

// Only limits that stop every request of the account count; a model's own week or extra paid usage do not.
export const binding = (window: UsageWindow) => window.scope === "account";
/** Older caches classified Codex's monthly credits as account-wide even alongside included
 * plan windows. Interpret those snapshots too, without changing reported quota values. */
export function accountWindows(snapshot: UsageSnapshot | undefined): UsageWindow[] {
  const windows = snapshot?.windows ?? [];
  const included = snapshot?.provider === "codex" && windows.some(window =>
    binding(window) && /:(primary|secondary)$/.test(window.id) && window.usedPercent !== null);
  return windows.filter(window => binding(window) && !(included && window.id.endsWith(":individual")));
}
export const inEffect = (window: UsageWindow, now: number) => !window.resetsAt || Date.parse(window.resetsAt) > now;
/** An account-wide window that is full until a known reset still ahead: within a window, use only grows until the reset. */
export const fullUntilReset = (window: UsageWindow, now: number) =>
  binding(window) && window.usedPercent !== null && window.usedPercent >= 100 && window.resetsAt !== null && inEffect(window, now);

/** Why an account would certainly fail a new agent, from provider-reported data only; null when nothing proves it.
 * A full window proves it only with a known future reset: within a window, use only grows until the reset.
 * The provider's verdict and the plan's model list count only from a fresh reading, since both can change. */
export function blocker(snapshot: UsageSnapshot | undefined, model: string | null, now: number): Blocker | null {
  if (!snapshot) return null;
  const fresh = snapshot.status === "ok";
  if (fresh && model && snapshot.models && !snapshot.models.includes(model)) return "model";
  if (fresh && snapshot.usageAllowed === false) return "exhausted";
  // Codex explicitly permits included usage even when a separate credit pool is empty.
  if (fresh && snapshot.provider === "codex" && snapshot.usageAllowed === true) return null;
  if (snapshot.status !== "ok" && snapshot.status !== "stale") return null;
  return accountWindows(snapshot).some(window => fullUntilReset(window, now)) ? "exhausted" : null;
}

/** Percent left in the tightest account-wide window still in effect, or null without data. */
export function room(snapshot: UsageSnapshot | undefined, now: number): number | null {
  const left = accountWindows(snapshot).filter(window => window.usedPercent !== null && inEffect(window, now)).map(window => 100 - window.usedPercent!);
  return left.length ? Math.max(0, Math.min(...left)) : null;
}

/** These reserves are planning thresholds in each window's own percentage points.
 * Todo counts are a coarse workload signal. A missing plan gets the one-step reserve. */
function codexPriority(snapshot: UsageSnapshot | undefined, now: number, remainingSteps: number | undefined) {
  const extraSteps = Math.min(5, Math.max(0, (remainingSteps ?? 1) - 1));
  const required = { fiveHour: 10 + extraSteps * 5, week: 5 + extraSteps * 3 };
  const windows = accountWindows(snapshot);
  const fiveHour = windows.filter(window => window.windowDurationMins === 300);
  const week = windows.filter(window => window.windowDurationMins === 10_080);
  const activeFiveHour = fiveHour.filter(window => inEffect(window, now));
  const activeWeek = week.filter(window => inEffect(window, now));
  const left = (items: UsageWindow[]) => items.reduce((min, window) =>
    window.usedPercent === null ? min : Math.min(min, Math.max(0, 100 - window.usedPercent)), Infinity);
  const shortRoom = left(activeFiveHour), weeklyRoom = left(activeWeek);
  const headroom = room(snapshot, now);
  const measured = snapshot?.status === "ok" && headroom !== null &&
    (!fiveHour.length || Number.isFinite(shortRoom)) && (!week.length || Number.isFinite(weeklyRoom));
  const shortfall = shortRoom < required.fiveHour || weeklyRoom < required.week ||
    (headroom !== null && headroom < (activeFiveHour.length || activeWeek.length ? 1 : required.fiveHour));
  const fit = shortfall ? 0 : measured ? 2 : 1;
  const reset = activeFiveHour.reduce((soonest, window) => {
    if (window.usedPercent === null || !window.resetsAt) return soonest;
    return Math.min(soonest, Date.parse(window.resetsAt));
  }, Infinity);

  // Prefer the earliest five-hour reset only among accounts with measured room for the work.
  const prioritiseReset = fit === 2 && Number.isFinite(reset);
  return {
    fit,
    reset: prioritiseReset ? reset : Infinity,
    week: prioritiseReset && Number.isFinite(weeklyRoom) ? weeklyRoom : -1,
    room: prioritiseReset ? shortRoom : headroom ?? -1,
  };
}

/** Accounts a new agent tries, in order. Keep a usable default first. Rank other accounts
 * by quota, leaving a blocked default as the last resort. */
export function launchOrder(input: SelectionInput): string[] {
  const { defaultId, accounts, usage, now, remainingSteps } = input;
  const preferDefault = input.preferDefault !== false;
  const snapshotOf = (id: string) => usage.find(item => item.accountId === id);
  const current = accounts.find(account => account.id === defaultId);
  // Codex accountId identifies the workspace. Distinct members can share it.
  const sameLogin = (account: SelectionAccount) => Boolean(
    current?.identityKey && account.identityKey === current.identityKey &&
    current.email?.trim() && account.email?.trim() &&
    current.email.trim().toLowerCase() === account.email.trim().toLowerCase(),
  );
  const provider = snapshotOf(defaultId)?.provider ?? accounts.map(account => snapshotOf(account.id)?.provider).find(Boolean);
  // The hint is the requested model, before Paseo resolves aliases; one no account lists proves nothing.
  const known = accounts.some(account => snapshotOf(account.id)?.models?.includes(input.model ?? ""));
  const model = known ? input.model : null;
  const eligible = accounts
    .filter(account => !account.paused && (!preferDefault || account.id !== defaultId) && !account.loginToken && account.authStatus === "ready")
    .map(account => ({ account, snapshot: snapshotOf(account.id) }))
    .filter(({ snapshot }) => !blocker(snapshot, model, now));
  const spares = provider === "codex"
    ? eligible.filter(({ account, snapshot }) => snapshot?.status !== "needs_auth" &&
        (account.id === defaultId || !sameLogin(account)))
        .map(({ account, snapshot }) => ({ id: account.id, ...codexPriority(snapshot, now, remainingSteps) }))
        .sort((a, b) => b.fit - a.fit || a.reset - b.reset || b.week - a.week || b.room - a.room)
        .map(account => account.id)
    : eligible.map(({ account, snapshot }) => ({ id: account.id, room: room(snapshot, now) ?? -1 }))
        .sort((a, b) => b.room - a.room)
        .map(account => account.id);
  if (!preferDefault) return spares;
  if (current?.paused) return spares;
  return blocker(snapshotOf(defaultId), model, now) ? [...spares, defaultId] : [defaultId, ...spares];
}

/** A completed turn can move to a better quota window before exhaustion. Only recent
 * measurements qualify, and a ten-minute reset advantage avoids marginal reloads. */
export function proactiveAccount(input: SelectionInput): string | null {
  const fresh = input.usage.filter(snapshot => {
    const age = input.now - Date.parse(snapshot.fetchedAt ?? "");
    return snapshot.provider === "codex" && snapshot.status === "ok" && age >= 0 && age <= 300_000;
  });
  const current = fresh.find(snapshot => snapshot.accountId === input.defaultId);
  if (!current) return null;
  const order = launchOrder({ ...input, usage: fresh, preferDefault: false });
  const targetId = order.find(id => id !== input.defaultId && fresh.some(snapshot => snapshot.accountId === id));
  const target = fresh.find(snapshot => snapshot.accountId === targetId);
  if (!target || order[0] === input.defaultId) return null;
  const before = codexPriority(current, input.now, input.remainingSteps);
  const after = codexPriority(target, input.now, input.remainingSteps);
  if (after.fit !== 2) return null;
  if (before.fit < 2) return target.accountId;
  return Number.isFinite(after.reset) && after.reset + 600_000 <= before.reset ? target.accountId : null;
}

/** Why the default was passed over, with the same evidence `launchOrder` used. */
export function defaultBlocker(input: Parameters<typeof launchOrder>[0]): Blocker | null {
  const snapshotOf = (id: string) => input.usage.find(item => item.accountId === id);
  const known = input.accounts.some(account => snapshotOf(account.id)?.models?.includes(input.model ?? ""));
  return blocker(snapshotOf(input.defaultId), known ? input.model : null, input.now);
}
