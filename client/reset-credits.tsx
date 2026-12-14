import { useRpc, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { consumeResetCredit, pendingResetCredit, type Account, type ResetOutcome, type UsageSnapshot } from "../shared/contracts";
import { useAction } from "./data";
import { body, Button, heading, muted, row } from "./components";
import { errorMessage } from "./format";

const outcomes: Record<ResetOutcome, string> = {
  reset: "Usage reset applied. Limits have been refreshed. Chats waiting for quota can continue if automatic continuation is enabled.",
  nothingToReset: "Codex reported nothing to reset. No reset was applied.",
  noCredit: "Codex reported no available reset. Refresh limits to check again.",
  alreadyRedeemed: "This reset was already redeemed. No additional reset was used.",
};
const next = "__next_available__";
const uuid = () => globalThis.crypto?.randomUUID?.() ?? "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, value => {
  const random = Math.floor(Math.random() * 16);
  return (value === "x" ? random : (random & 3) | 8).toString(16);
});
const formatDate = (value: string) => new Date(value).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function UsageResets({ account, snapshot, now, disabled, theme, host, onChanged }: PluginSurfaceProps & {
  account: Account; snapshot?: UsageSnapshot; now: number; disabled: boolean; onChanged(): void;
}) {
  const consume = useRpc(consumeResetCredit);
  const pendingRpc = useRpc(pendingResetCredit);
  const action = useAction(host.id, onChanged);
  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [result, setResult] = useState<ResetOutcome | null>(null);
  const request = useRef<{ creditId: string | null; idempotencyKey: string; expectedEmail: string } | null>(null);
  const pending = useQuery({
    queryKey: ["account-switcher", host.id, "reset-pending", account.id],
    queryFn: () => pendingRpc({accountId: account.id}), enabled: open, retry: false, staleTime: 0,
  });
  const summary = snapshot?.resetCredits;
  const fresh = snapshot?.status === "ok" && now - Date.parse(snapshot.fetchedAt ?? "") < 120_000;
  const busy = action.isPending || disabled;
  const unresolved = pending.data;
  const credits = summary?.credits?.filter(credit => credit.status === "available" && credit.resetType === "codexRateLimits" &&
    (!credit.expiresAt || Date.parse(credit.expiresAt) > now)).sort((a, b) => (a.expiresAt ? Date.parse(a.expiresAt) : Infinity) - (b.expiresAt ? Date.parse(b.expiresAt) : Infinity)) ?? [];
  const choices = credits.map(credit => ({id: credit.id, title: credit.title ?? "Usage reset", description: credit.description,
    expiry: credit.expiresAt ? `Expires ${formatDate(credit.expiresAt)}` : "No expiry reported"}));
  if (summary && summary.availableCount > 0 && !summary.credits?.length) choices.push({id: next, title: "Next available reset", description: "Codex chooses which available reset to use.", expiry: "Expiry details unavailable"});
  const selected = choices.find(credit => credit.id === selectedId);
  const submit = () => action.run(async () => {
    setResult(null);
    const creditId = selectedId === next ? null : selectedId;
    const attempt = unresolved ?? (request.current?.creditId === creditId && request.current?.expectedEmail === account.email
      ? request.current : {creditId, idempotencyKey: uuid(), expectedEmail: account.email!});
    request.current = attempt;
    try {
      const response = await consume({accountId: account.id, ...attempt});
      setResult(response.outcome);
      request.current = null;
      setSelectedId(null);
    } finally { await pending.refetch(); }
  });
  return <View style={{ gap: 8, paddingTop: 12, borderTopWidth: 1, borderTopColor: theme.colors.border }}>
    <View style={{...row, justifyContent: "space-between"}}>
      <Text style={heading(theme)}>Usage resets{summary ? ` · ${summary.availableCount} available` : ""}</Text>
      <Button theme={theme} variant="ghost" disabled={action.isPending} onPress={() => setOpen(value => !value)}>{open ? "Hide resets" : "Choose reset"}</Button>
    </View>
    {open ? <View style={{gap: 8}}>
      <Text style={muted(theme)}>Use a saved Codex reset for {account.label}. Applying a reset uses one available reset; Codex determines which limits it restores.</Text>
      {unresolved ? <Text accessibilityRole="alert" style={{...body(theme), color: theme.colors.statusWarning}}>A previous reset has an unconfirmed result. Retry the same request to check it without using another reset.</Text> : null}
      {pending.isPending ? <Text style={muted(theme)}>Checking previous reset requests…</Text> : null}
      {pending.error ? <View style={row}>
        <Text style={{...body(theme), color: theme.colors.statusDanger}}>Could not check previous reset requests.</Text>
        <Button theme={theme} variant="ghost" onPress={() => void pending.refetch()}>Retry check</Button>
      </View> : null}
      {!unresolved && !pending.isPending && !pending.error ? <>
        {!summary ? <Text style={muted(theme)}>Codex did not provide reset availability. Refresh limits to check again.</Text>
          : summary.availableCount === 0 ? <Text style={muted(theme)}>No saved resets available for this account.</Text>
          : <View accessibilityRole="radiogroup" accessibilityLabel={`Choose a usage reset for ${account.label}`} style={{gap: 4}}>
            {choices.map(credit => <Pressable key={credit.id} accessibilityRole="radio" accessibilityLabel={`${credit.title}. ${credit.expiry}`}
              accessibilityState={{checked: selectedId === credit.id, disabled: busy || !fresh}} disabled={busy || !fresh}
              onPress={() => {setSelectedId(credit.id); setResult(null);}} style={({pressed}) => ({
                minHeight: 44, padding: 10, gap: 3, borderRadius: 8, borderWidth: 1,
                borderColor: selectedId === credit.id ? theme.colors.accent : theme.colors.border,
                backgroundColor: selectedId === credit.id ? theme.colors.surface2 : theme.colors.surface1,
                opacity: busy || !fresh ? 0.45 : pressed ? 0.7 : 1,
              })}>
              <Text style={{...body(theme), fontWeight: "600"}}>{credit.title}{selectedId === credit.id ? " · Selected" : ""}</Text>
              {credit.description ? <Text style={muted(theme)}>{credit.description}</Text> : null}
              <Text style={muted(theme)}>{credit.expiry}</Text>
            </Pressable>)}
          </View>}
        {summary && summary.availableCount > 0 && !choices.length ? <Text style={muted(theme)}>No usable reset details were returned. Refresh limits to check again.</Text> : null}
        {!fresh ? <Text style={muted(theme)}>Refresh limits before choosing a reset.</Text> : null}
      </> : null}
      {unresolved || selected ? <View style={row}>
        <Button theme={theme} variant="primary" disabled={busy || !account.email || pending.isFetching || Boolean(pending.error) || (!unresolved && !fresh)} onPress={submit}>
          {action.isPending ? "Checking reset…" : unresolved ? "Retry same reset request" : "Use selected reset"}
        </Button>
      </View> : null}
      {result ? <Text accessibilityLiveRegion="polite" style={body(theme)}>{outcomes[result]}</Text> : null}
      {action.error ? <Text accessibilityRole="alert" style={{...body(theme), color: theme.colors.statusDanger}}>{errorMessage(action.error)}</Text> : null}
    </View> : null}
  </View>;
}
