import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { ResetOutcomeSchema, type ResetOutcome } from "../shared/contracts";
import type { AccountController } from "./controller";
import { atomicWrite, isMissing } from "./files";
import { consumeCodexReset } from "./usage/codex";
import type { QuotaAccount } from "./usage";

const AttemptSchema = z.object({
  accountId: z.string(), creditId: z.string().nullable(), idempotencyKey: z.string(),
  expectedEmail: z.string(), signature: z.string(), outcome: ResetOutcomeSchema.nullable(),
});
type Attempt = z.infer<typeof AttemptSchema>;
type Input = Pick<Attempt, "accountId" | "creditId" | "idempotencyKey" | "expectedEmail">;
type Controller = Pick<AccountController, "ready" | "store" | "quotaAccounts">;
const email = (value: string | null | undefined) => value?.trim().toLowerCase() ?? "";
const signature = (account: QuotaAccount) => JSON.stringify([account.id, account.home, account.generation, account.identityKey, email(account.email)]);

/** Explicit clicks only. Persist a logical attempt before the irreversible RPC, and reuse it after reloads/timeouts. */
export class ResetCreditsService {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly path: string;
  constructor(private readonly controller: Controller, private readonly consume = consumeCodexReset) {
    this.path = join(controller.store.root, "reset-attempts.json");
  }
  private async read(): Promise<Attempt[]> {
    await this.controller.ready;
    try { return z.array(AttemptSchema).parse(JSON.parse(await readFile(this.path, "utf8"))); }
    catch (error) { if (isMissing(error)) return []; throw new Error("Could not read saved reset attempts. No reset was requested."); }
  }
  private serial<T>(run: () => Promise<T>): Promise<T> {
    const task = this.queue.catch(() => {}).then(run);
    this.queue = task;
    return task;
  }
  pending(accountId: string): Promise<Pick<Input, "creditId" | "idempotencyKey" | "expectedEmail"> | null> {
    return this.serial(async () => {
      const attempt = (await this.read()).find(row => row.accountId === accountId && row.outcome === null);
      return attempt ? { creditId: attempt.creditId, idempotencyKey: attempt.idempotencyKey, expectedEmail: attempt.expectedEmail } : null;
    });
  }
  use(input: Input): Promise<{outcome: ResetOutcome}> {
    return this.serial(async () => {
      const rows = await this.read();
      let attempt = rows.find(row => row.idempotencyKey === input.idempotencyKey);
      if (attempt && (attempt.accountId !== input.accountId || attempt.creditId !== input.creditId || email(attempt.expectedEmail) !== email(input.expectedEmail))) {
        throw new Error("This reset request belongs to another selection. Refresh Accounts.");
      }
      if (attempt?.outcome) return {outcome: attempt.outcome};
      if (rows.some(row => row.accountId === input.accountId && row.outcome === null && row !== attempt)) {
        throw new Error("A reset has an unconfirmed result. Retry that request before using another reset.");
      }
      const account = (await this.controller.quotaAccounts({verifyAccountId: input.accountId})).find(account => account.id === input.accountId);
      if (!account || account.provider !== "codex" || !account.identityKey || !email(account.email) || email(account.email) !== email(input.expectedEmail) ||
          !account.credentialVersion?.startsWith("present:") || account.credentialVersion !== account.identityCredentialVersion) {
        throw new Error("Account sign-in changed or could not be verified. Check sign-in and refresh Accounts.");
      }
      if (attempt && attempt.signature !== signature(account)) throw new Error("The account changed after this reset request. Its result is unconfirmed; check usage in Codex before proceeding.");
      const retry = Boolean(attempt);
      let sent = false;
      try {
        const outcome = await this.consume(account, input.creditId, input.idempotencyKey, async () => {
          // Recheck after the native session was authenticated, immediately before the write.
          const state = await this.controller.store.read();
          const current = state.accounts.find(row => row.id === input.accountId);
          if (!current || current.loginToken || current.generation !== account.generation || current.identityKey !== account.identityKey || email(current.email) !== email(account.email)) {
            throw new Error("Account changed. Refresh Accounts before using a reset.");
          }
          if (!attempt) {
            attempt = {...input, signature: signature(account), outcome: null};
            rows.push(attempt);
            await atomicWrite(this.path, JSON.stringify(rows));
          }
          sent = true;
        }, retry);
        attempt!.outcome = outcome;
        await atomicWrite(this.path, JSON.stringify(rows));
        return {outcome};
      } catch (error) {
        if (sent) throw new Error("Reset result could not be confirmed. Retry this same request to check it without using another reset.");
        throw error;
      }
    });
  }
}
