import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const ProviderSchema = z.enum(["claude", "codex"]);
export type Provider = z.infer<typeof ProviderSchema>;
export const cliName: Record<Provider, string> = { claude: "Claude Code", codex: "Codex" };
export const missingCli = (provider: Provider): string => `${cliName[provider]} CLI was not found on the daemon. Install it or configure its command in Paseo, then reload the plugin.`;
export const LoginModeSchema = z.enum(["device", "browser"]);
export const LoginSessionSchema = z.object({
  id: z.string(), accountId: z.string(), provider: ProviderSchema, mode: LoginModeSchema,
  status: z.enum(["starting", "waiting", "verifying", "complete", "error"]),
  authorizationUrl: z.string().nullable(), userCode: z.string().nullable(),
  canSubmitCode: z.boolean(), error: z.string().nullable(), expiresAt: z.string().nullable(),
});
export type LoginSession = z.infer<typeof LoginSessionSchema>;
export const AccountSchema = z.object({
  id: z.string(), provider: ProviderSchema, label: z.string(),
  source: z.enum(["managed", "system"]), email: z.string().nullable(),
  plan: z.string().nullable(), authStatus: z.enum(["ready", "needs_auth", "unknown", "error"]),
  createdAt: z.string(),
  // Excluded from new work and account selection; existing sessions are left running.
  paused: z.boolean().default(false),
  login: z.union([z.object({sessionId:z.string(),mode:LoginModeSchema}),z.object({workspaceId:z.string(),terminalId:z.string()})]).nullable().optional(),
});
export type Account = z.infer<typeof AccountSchema>;
export const BindingSchema = z.object({
  agentId: z.string(), provider: ProviderSchema,
  currentAccountId: z.string().nullable(), pendingAccountId: z.string().nullable(),
  status: z.enum(["ready", "switching", "error"]), error: z.string().nullable(),
});
export type Binding = z.infer<typeof BindingSchema>;
// `available`: the daemon found the provider CLI. `integrated`: its launches go through the account launcher.
export const ProviderStatusSchema = z.object({ available: z.boolean(), integrated: z.boolean() });
export type ProviderStatus = z.infer<typeof ProviderStatusSchema>;
export const QuotaWaitSchema = z.object({
  id: z.string(), agentId: z.string(), accountId: z.string(), provider: ProviderSchema,
  turnId: z.string().nullable(), title: z.string().nullable(), createdAt: z.string(),
  resetsAt: z.string().nullable(), nextCheckAt: z.number(),
  lastUserMessageAt: z.string().nullable(), accountEmail: z.string().nullable(), accountGeneration: z.number().int(),
  status: z.enum(["waiting", "sending", "error"]), error: z.string().nullable(),
});
export type QuotaWait = z.infer<typeof QuotaWaitSchema>;
export const StateSchema = z.object({
  accounts: z.array(AccountSchema), bindings: z.array(BindingSchema),
  defaults: z.object({ claude: z.string().nullable(), codex: z.string().nullable() }),
  fallback: z.object({ claude: z.boolean(), codex: z.boolean() }).default({ claude: true, codex: true }),
  quotaResume: z.object({ claude: z.boolean(), codex: z.boolean() }).default({ claude: false, codex: false }),
  quotaWaits: z.array(QuotaWaitSchema).default([]),
  autoFailover: z.object({ claude: z.boolean(), codex: z.boolean() }).default({ claude: false, codex: false }),
  integration: z.object({ enabled: z.boolean(), error: z.string().nullable() }),
  providers: z.object({ claude: ProviderStatusSchema, codex: ProviderStatusSchema }),
});
export type AccountState = z.infer<typeof StateSchema>;
export const UsageWindowSchema = z.object({
  id: z.string(), label: z.string(), usedPercent: z.number().nullable(),
  windowDurationMins: z.number().nullable(), resetsAt: z.string().nullable(),
  // Provider-reported amounts behind the percentage, such as "3,765 of 5,000 credits left".
  detail: z.string().nullable().optional(),
  // What a full window stops: every request of the account, one model's requests, or extra paid usage.
  scope: z.enum(["account", "model", "spend"]).optional(),
});
export type UsageWindow = z.infer<typeof UsageWindowSchema>;
export const ResetCreditsSchema = z.object({
  availableCount: z.number().int().nonnegative(),
  credits: z.array(z.object({
    id: z.string(), resetType: z.enum(["codexRateLimits", "unknown"]),
    status: z.enum(["available", "redeeming", "redeemed", "unknown"]),
    grantedAt: z.string().nullable(), expiresAt: z.string().nullable(),
    title: z.string().nullable(), description: z.string().nullable(),
  })).nullable(),
});
export type ResetCredits = z.infer<typeof ResetCreditsSchema>;
export const ResetOutcomeSchema = z.enum(["reset", "nothingToReset", "noCredit", "alreadyRedeemed"]);
export type ResetOutcome = z.infer<typeof ResetOutcomeSchema>;
export const UsageSnapshotSchema = z.object({
  accountId: z.string(), provider: ProviderSchema,
  status: z.enum(["ok", "stale", "needs_auth", "unavailable"]),
  plan: z.string().nullable(), windows: z.array(UsageWindowSchema),
  // Model IDs the account's plan offers; null or absent when the provider does not list them.
  models: z.array(z.string()).nullable().optional(),
  // The provider's own verdict that ordinary usage is allowed (Codex `ordinaryUsageAllowed`); null when not reported.
  usageAllowed: z.boolean().nullable().optional(),
  resetCredits: ResetCreditsSchema.nullable().optional(),
  fetchedAt: z.string().nullable(), checkedAt: z.string(), nextRetryAt: z.string().nullable(),
  error: z.string().nullable(),
});
export type UsageSnapshot = z.infer<typeof UsageSnapshotSchema>;
const Empty = z.object({});
const AccountId = z.object({ accountId: z.string().min(1) });
export const listAccounts = defineRpc({ name: "accounts.list", input: Empty, output: StateSchema });
export const addAccount = defineRpc({ name: "accounts.add", input: z.object({ provider: ProviderSchema, label: z.string().trim().min(1).max(80) }), output: AccountSchema });
export const renameAccount = defineRpc({ name: "accounts.rename", input: AccountId.extend({ label: z.string().trim().min(1).max(80) }), output: AccountSchema });
export const removeAccount = defineRpc({ name: "accounts.remove", input: AccountId, output: Empty });
export const setAccountPaused = defineRpc({ name: "accounts.pause", input: AccountId.extend({ paused: z.boolean() }), output: AccountSchema });
export const setDefaultAccount = defineRpc({ name: "accounts.default", input: z.object({ provider: ProviderSchema, accountId: z.string().nullable() }), output: Empty });
export const setFallback = defineRpc({ name: "accounts.fallback", input: z.object({ provider: ProviderSchema, enabled: z.boolean() }), output: Empty });
export const setAutoFailover = defineRpc({ name: "accounts.auto-failover", input: z.object({ provider: ProviderSchema, enabled: z.boolean() }), output: Empty });
export const setQuotaResume = defineRpc({ name: "accounts.quota-resume", input: z.object({ provider: ProviderSchema, enabled: z.boolean() }), output: Empty });
export const startLogin = defineRpc({ name: "auth.start", input: AccountId.extend({ mode: LoginModeSchema.optional() }), output: LoginSessionSchema });
export const getLoginStatus = defineRpc({ name: "auth.status", input: AccountId.extend({ sessionId: z.string().min(1) }), output: LoginSessionSchema });
export const submitLoginCode = defineRpc({ name: "auth.submit-code", input: AccountId.extend({ sessionId: z.string().min(1), code: z.string().trim().min(1).max(2048) }), output: LoginSessionSchema });
export const checkLogin = defineRpc({ name: "auth.check", input: AccountId, output: AccountSchema });
export const cancelLogin = defineRpc({ name: "auth.cancel", input: AccountId.extend({ sessionId: z.string().min(1).optional() }), output: AccountSchema });
export const prepareSwitch = defineRpc({ name: "switch.prepare", input: z.object({ agentId: z.string().min(1), accountId: z.string().nullable() }), output: BindingSchema });
// `accountId`: the selection the caller saw; the switch is refused when another client changed it since.
export const applySwitch = defineRpc({ name: "switch.apply", input: z.object({ agentId: z.string().min(1), accountId: z.string().min(1).optional() }), output: BindingSchema });
const BulkSwitchStatusSchema = z.object({
  id: z.string(), accountId: z.string(), running: z.boolean(), total: z.number().int().nonnegative().nullable(),
  switched: z.number().int().nonnegative(), alreadyOnTarget: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(), failed: z.number().int().nonnegative(), error: z.string().nullable(),
  issues: z.array(z.object({ agentId: z.string(), title: z.string().nullable(), message: z.string() })),
});
export type BulkSwitchStatus = z.infer<typeof BulkSwitchStatusSchema>;
export const startBulkSwitch = defineRpc({ name: "switch.bulk-start", input: AccountId, output: BulkSwitchStatusSchema });
export const getBulkSwitch = defineRpc({ name: "switch.bulk-status", input: AccountId, output: BulkSwitchStatusSchema.nullable() });
// Applies the switch a failover row offers; `rowId` is that row, which shows the outcome. `fromId`: the account the offer
// moves the agent from; the switch is refused when the agent no longer runs on it.
export const applyFailover = defineRpc({ name: "failover.apply", input: z.object({ agentId: z.string().min(1), accountId: z.string().min(1), rowId: z.string().min(1), fromId: z.string().min(1).optional() }), output: Empty });
export const setIntegration = defineRpc({ name: "integration.set", input: z.object({ enabled: z.boolean() }), output: StateSchema });
export const listUsage = defineRpc({ name: "usage.list", input: z.object({ visible: z.boolean().optional() }), output: z.object({ accounts: z.array(UsageSnapshotSchema), checksOff: z.boolean().optional() }) });
export const refreshUsage = defineRpc({ name: "usage.refresh", input: z.object({ accountId: z.string().optional() }), output: z.object({ accounts: z.array(UsageSnapshotSchema), checksOff: z.boolean().optional() }) });
export const consumeResetCredit = defineRpc({
  name: "usage.reset-consume",
  input: AccountId.extend({ creditId: z.string().min(1).max(512).nullable(), idempotencyKey: z.string().uuid(), expectedEmail: z.string().min(1) }),
  output: z.object({ outcome: ResetOutcomeSchema }),
});
export const pendingResetCredit = defineRpc({
  name: "usage.reset-pending", input: AccountId,
  output: z.object({ creditId: z.string().nullable(), idempotencyKey: z.string(), expectedEmail: z.string() }).nullable(),
});
