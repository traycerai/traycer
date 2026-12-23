import { useCallback, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import { useGuiHarnessesQueryForClient } from "@/hooks/harnesses/use-gui-harness-catalog";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import type {
  ComposerHostNoticeAction,
  ComposerHostNoticeState,
} from "@/components/home/composer/composer-host-notice";
import { useConfigurationProvidersOpener } from "@/hooks/sandboxes/use-open-configuration-providers";
import { useSandboxHostConfiguration } from "@/hooks/sandboxes/use-on-team-sandbox";
import {
  sandboxAgentRefusedNotice,
  type SandboxAgentRemedies,
} from "@/lib/sandboxes/sandbox-agent-refusal";
import type { HostRpcRegistry } from "@/lib/host";
import { computerNameFromLabel } from "@/lib/host/host-name";
import { queryKeys } from "@/lib/query-keys";
import { useQueryEntrySubscribe } from "@/lib/query/use-query-entry-subscribe";
import {
  requestedAgentReadiness,
  traycerInferenceOff,
  type RequestedAgentReadiness,
} from "@/lib/sandboxes/pending-sandbox-send";
import { useChatOpencodeLine } from "@/hooks/harnesses/chat-opencode-line-context";
import {
  guiHarnessIdToProviderId,
  providerDisplayName,
} from "@/lib/provider-ordering";
import { stageConfigurationCopy } from "@/lib/sandboxes/sandbox-stage-model";
import {
  sandboxAgentUnavailableLine,
  configurationLabel,
  openProvidersLabel,
  traycerOffOnSandboxLine,
} from "@/lib/sandboxes/sandbox-strings";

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

/** The pending notice holds Send while the destination proves launch readiness. */
function sandboxAgentPreparingGate(harnessId: GuiHarnessId): SandboxAgentGate {
  const providerId = guiHarnessIdToProviderId(harnessId);
  const label =
    providerId === null ? harnessId : providerDisplayName(providerId);
  const hint = `Preparing ${label}…`;
  return {
    blocked: true,
    hint,
    notice: { kind: "mirror", message: hint, pending: true, action: null },
  };
}

/**
 * "Can the agent picked run on this sandbox?" for a composer whose host is a
 * sandbox. A sandbox's toolbar keeps the person's
 * pick whatever the host reports (`keepsUnavailablePick`), so a pick that
 * cannot run there is refused here, never swapped. Missing launch proof and
 * pending probes hold Send until the destination's own lists prove readiness.
 * A bound chat checks its recorded OpenCode line; a new chat follows the
 * destination's selection. Every other host passes.
 */
export function useSandboxAgentGate(
  input: {
    readonly hostId: string | null;
    readonly client: HostClient<HostRpcRegistry> | null;
    readonly harnessId: GuiHarnessId | null;
    readonly active: boolean;
  } & SandboxAgentRemedies,
): SandboxAgentGate {
  const configuration = useSandboxHostConfiguration(input.hostId);
  const opencodeLine = useChatOpencodeLine();
  const watching = input.active && configuration !== null;
  const activity = { enabled: watching, subscribed: watching };
  const harnesses = useGuiHarnessesQueryForClient(input.client, activity);
  const providers = useProvidersListForClient(input.client, activity);
  const providersOpener = useConfigurationProvidersOpener(
    input.active && configuration !== null && configuration.kind === "team",
  );
  if (configuration === null || input.harnessId === null) return NOT_BLOCKED;
  const host =
    input.hostId === null ? null : readHostDirectoryEntry(input.hostId);
  const label = configurationLabel(stageConfigurationCopy(configuration));
  const openProviders = providersOpener(configuration);
  return sandboxAgentGateFor({
    harnessId: input.harnessId,
    hostName:
      host === null ? null : computerNameFromLabel(host.label, host.hostId),
    readiness: requestedAgentReadiness(
      input.harnessId,
      harnesses.data?.harnesses,
      providers.data?.providers,
      opencodeLine,
    ),
    setupFailedAction:
      openProviders === null
        ? null
        : { label: openProvidersLabel(label), onAction: openProviders },
    remedies: input,
  });
}

/** The sandbox host's own answer for the pick, in the order it is refused. */
function sandboxAgentGateFor(args: {
  readonly harnessId: GuiHarnessId;
  readonly hostName: string | null;
  readonly readiness: RequestedAgentReadiness;
  /** The configuration's Providers, for an install that failed there. */
  readonly setupFailedAction: ComposerHostNoticeAction | null;
  readonly remedies: SandboxAgentRemedies;
}): SandboxAgentGate {
  const { harnessId, readiness, remedies } = args;
  switch (readiness.kind) {
    case "traycer-off":
      return refusedOnSandboxGate(
        traycerOffOnSandboxLine(null),
        null,
        remedies,
      );
    case "ready":
      return NOT_BLOCKED;
    case "waiting":
      return sandboxAgentPreparingGate(harnessId);
    case "unusable":
      return refusedOnSandboxGate(
        sandboxAgentUnavailableLine(harnessId, args.hostName),
        null,
        remedies,
      );
    case "setup-failed":
      return refusedOnSandboxGate(
        readiness.detail,
        args.setupFailedAction,
        remedies,
      );
  }
}

/** A pick the sandbox cannot run, refused with every remedy beside it. */
function refusedOnSandboxGate(
  message: string,
  extra: ComposerHostNoticeAction | null,
  remedies: SandboxAgentRemedies,
): SandboxAgentGate {
  return {
    blocked: true,
    hint: message,
    notice: sandboxAgentRefusedNotice(message, remedies, extra),
  };
}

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
  return traycerOff
    ? refusedOnSandboxGate(traycerOffOnSandboxLine(null), null, input)
    : NOT_BLOCKED;
}
