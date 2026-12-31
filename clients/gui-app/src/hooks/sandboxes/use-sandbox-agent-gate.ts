import { useCallback, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { ComposerHostNoticeState } from "@/components/home/composer/composer-host-notice";
import {
  sandboxAgentRefusedNotice,
  type SandboxAgentRemedies,
} from "@/lib/sandboxes/sandbox-agent-refusal";
import type { HostRpcRegistry } from "@/lib/host";
import { queryKeys } from "@/lib/query-keys";
import { useQueryEntrySubscribe } from "@/lib/query/use-query-entry-subscribe";
import { traycerInferenceOff } from "@/lib/sandboxes/pending-sandbox-send";
import { traycerOffOnSandboxLine } from "@/lib/sandboxes/sandbox-strings";

export interface SandboxAgentGate {
  /** The send is held: the agent picked cannot run on this sandbox. */
  readonly blocked: boolean;
  /** Why, for a disabled send's hint; `null` when nothing is held. */
  readonly hint: string | null;
  /**
   * The same refusal as the composer's notice, with its remedies, for a
   * surface that refuses at Send; `null` when nothing is held.
   */
  readonly notice: ComposerHostNoticeState | null;
}

const NOT_BLOCKED: SandboxAgentGate = {
  blocked: false,
  hint: null,
  notice: null,
};

function providersListKey(hostId: string) {
  return queryKeys.hostMethod<HostRpcRegistry, "providers.list">(
    hostId,
    "providers.list",
    { native: null },
  );
}

/**
 * What this client last read of a host's own Traycer Inference switch: its
 * providers list as the cache still holds it, never a read of its own, since
 * a resting sandbox answers nothing and asking would wake it. `false` when
 * nothing is held, as a sandbox seeds the switch on.
 *
 * Read off the cache rather than through an observer: an observer's options
 * become the shared query's, and a refetch of that host's list that ran on
 * them would find no way to read it.
 */
function useLastKnownTraycerInferenceOff(hostId: string | null): boolean {
  const queryClient = useQueryClient();
  const subscribe = useQueryEntrySubscribe(
    hostId === null ? null : providersListKey(hostId),
  );
  const read = useCallback((): boolean => {
    if (hostId === null) return false;
    const cached = queryClient.getQueryData<
      ResponseOfMethod<HostRpcRegistry, "providers.list">
    >(providersListKey(hostId));
    return traycerInferenceOff(cached?.providers);
  }, [hostId, queryClient]);
  return useSyncExternalStore(subscribe, read, read);
}

/** A resting host keeps the last known setting for its selected Traycer provider. */
export function useRestingSandboxAgentGate(
  input: {
    readonly resting: boolean;
    /** The resting sandbox's own host. */
    readonly hostId: string | null;
    readonly harnessId: GuiHarnessId | null;
  } & SandboxAgentRemedies,
): SandboxAgentGate {
  const traycerOff = useLastKnownTraycerInferenceOff(
    input.resting && input.harnessId === "traycer" ? input.hostId : null,
  );
  if (!traycerOff) return NOT_BLOCKED;
  const message = traycerOffOnSandboxLine(null);
  return {
    blocked: true,
    hint: message,
    notice: sandboxAgentRefusedNotice(message, input),
  };
}
