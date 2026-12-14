/** A failed turn leaves the agent in error; it can still restart on another account.
 * Keep this guard shared by the switcher, /account and the daemon. */
export function idleForSwitch(agent: {
  status: string;
  activeTurn?: unknown;
  pendingPermissions: readonly unknown[];
  attentionReason?: string | null;
  archivedAt?: string | null;
} | null | undefined): boolean {
  return Boolean(agent && (agent.status === "idle" || agent.status === "error") &&
    !agent.activeTurn && agent.pendingPermissions.length === 0 &&
    agent.attentionReason !== "permission" && !agent.archivedAt);
}
