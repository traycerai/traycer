import { parseHttpUrl } from "@/lib/browser-view/browser-tab-display";
import { useEffect, useEffectEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { NativeAuthResult } from "@traycer/protocol/host/provider-native-schemas";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { useOpenLink } from "@/lib/links/open-link";
import { redactLogText } from "@/lib/logger";
import { providersMutationKeys } from "@/lib/query-keys";
import { providersNativeQueryKeys } from "@/lib/query-keys/providers-native-query-keys";
import {
  useMcpPendingAuthStore,
  type McpPendingAuthEntry,
} from "@/stores/settings/mcp-pending-auth-store";

const SIGN_IN_FAILED = "Couldn't finish signing in. Try again.";

function validConsentLink(value: string): boolean {
  const url = parseHttpUrl(value);
  if (url === null) return false;
  return (
    !url.username &&
    !url.password &&
    (url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
  );
}

/** The host can return the same link on every read until the browser comes back. */
export function McpAuthPoll({
  id,
  entry,
  onFailure,
}: {
  readonly id: string;
  readonly entry: McpPendingAuthEntry;
  readonly onFailure: (message: string) => void;
}): null {
  const client = useHostClient();
  const queryClient = useQueryClient();
  const openLink = useOpenLink();
  const { mutateAsync } = useHostMutation<
    HostRpcRegistry,
    "providers.awaitMcpAuth"
  >({
    client,
    method: "providers.awaitMcpAuth",
    mapVariables: (request) => request,
    options: {
      mutationKey: providersMutationKeys.awaitMcpAuth(),
      gcTime: 0,
      retry: false,
    },
  });
  const read = useEffectEvent(async () => {
    const { providerId, ...context } = entry.key;
    if (client.getActiveHostId() !== entry.hostId)
      throw new Error(SIGN_IN_FAILED);
    return entry.start ?? (await mutateAsync({ providerId, context })).result;
  });
  const open = useEffectEvent((url: string) => openLink(url, "auth", null));
  const report = useEffectEvent(onFailure);

  useEffect(() => {
    let stopped = false;
    const current = () =>
      !stopped && useMcpPendingAuthStore.getState().entries[id] === entry;
    const { replace } = useMcpPendingAuthStore.getState();
    let next: number | undefined;

    function finish(message: string | null): void {
      if (!current()) return;
      replace(id, entry, null);
      if (message !== null) report(redactLogText(message));
      void queryClient.invalidateQueries({
        queryKey: providersNativeQueryKeys.mcpList(entry.hostId, entry.key),
      });
    }

    function apply(result: NativeAuthResult): void {
      if (!current()) return;
      if (result.kind === "done") return finish(null);
      if (result.kind === "unsupported")
        return finish(
          result.reason ?? "Sign-in is unavailable for this server.",
        );
      if (result.kind === "error")
        return finish(result.detail ?? SIGN_IN_FAILED);
      if (Date.now() >= expiresAt) {
        if (entry.start !== null && result.kind === "pending") {
          replace(id, entry, { ...entry, start: null });
          return;
        }
        return finish("Sign-in timed out. Try again.");
      }
      const instruction =
        result.kind === "pendingInstruction"
          ? redactLogText(result.instruction)
          : entry.instruction;
      if (result.kind === "authorizationUrl" && !entry.opened) {
        if (!validConsentLink(result.authorizationUrl))
          return finish(SIGN_IN_FAILED);
        // Claim the handoff before yielding. A remount joins the same opener.
        const handoff = open(result.authorizationUrl).then<
          NativeAuthResult,
          NativeAuthResult
        >(
          () => ({ kind: "pending" }),
          () => ({
            kind: "unsupported",
            reason: "Couldn't open the sign-in link.",
          }),
        );
        replace(id, entry, {
          ...entry,
          start: handoff,
          opened: true,
          authorizationUrl: result.authorizationUrl,
        });
      } else if (entry.start !== null || instruction !== entry.instruction) {
        replace(id, entry, { ...entry, start: null, instruction });
      } else {
        schedule();
      }
    }

    function tick(): void {
      if (!current()) return;
      void read()
        .then(apply)
        .catch(() => finish(SIGN_IN_FAILED));
    }

    const expiresAt = entry.startedAt + 3 * 60_000;
    function schedule(): void {
      next = window.setTimeout(
        tick,
        Math.min(1000, Math.max(0, expiresAt - Date.now())),
      );
    }

    // Finish with a bounded status read even when the panel reopens just
    // before or after the deadline. The host may already have finished.
    const remaining = Math.max(0, expiresAt - Date.now());
    const deadline = window.setTimeout(
      () => finish("Sign-in timed out. Try again."),
      remaining + 5_000,
    );
    if (
      remaining > 0 &&
      entry.start === null &&
      (entry.opened || entry.instruction !== null)
    )
      schedule();
    else queueMicrotask(tick);
    return () => {
      stopped = true;
      window.clearTimeout(deadline);
      window.clearTimeout(next);
    };
  }, [entry, id, queryClient]);
  return null;
}
