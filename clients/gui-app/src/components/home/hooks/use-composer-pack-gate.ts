import { useStore } from "zustand";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { GuiHarnessId, HostRpcRegistry } from "@traycer/protocol/host";
import {
  currentNewBotPack,
  type ComposerToolbarStore,
} from "@/stores/composer/composer-toolbar-store";
import {
  packAgentName,
  useProviderPackGateForClient,
} from "@/hooks/providers/use-provider-pack-gate";
import { traycerAccountHint } from "@/lib/traycer-accounts/traycer-account-hint";
import {
  providerPackPreparingLabel,
  type NewBotPack,
} from "@/components/providers/provider-pack-readiness";

export interface ComposerPackGate {
  readonly pack: NewBotPack | null;
  readonly blocked: boolean;
  readonly hint: string | null;
}

/**
 * What holds Send on the agent shown: its download, and the account its turn
 * is paid from.
 */
export function useComposerPackGate(
  store: ComposerToolbarStore,
  target: {
    readonly hostId: string | null;
    readonly client: HostClient<HostRpcRegistry> | null;
  },
  harnessId: GuiHarnessId | null,
  active: boolean,
): ComposerPackGate {
  const gate = useAgentPackGate(store, target, harnessId, active);
  const accountHint = useStore(store, traycerAccountHint);
  return harnessId === null || accountHint === null
    ? gate
    : { ...gate, blocked: true, hint: gate.hint ?? accountHint };
}

/** The label, Retry target and send gate refer to the same pick. Verification
 * can outlast the download, including the first read after reconnecting. */
export function useAgentPackGate(
  store: ComposerToolbarStore,
  target: {
    readonly hostId: string | null;
    readonly client: HostClient<HostRpcRegistry> | null;
  },
  harnessId: GuiHarnessId | null,
  active: boolean,
): ComposerPackGate {
  const { hostId, client } = target;
  const legacy = useProviderPackGateForClient(client, harnessId, active);
  const pack = useStore(store, (s) =>
    harnessId === null ? null : currentNewBotPack(s, hostId),
  );
  const waiting = useStore(
    store,
    (s) => s.checkingNewBot === true || s.catalog.waitingForPack === true,
  );
  if (harnessId === null || !pack)
    return {
      pack,
      blocked: legacy.blocked || (harnessId !== null && waiting),
      hint: legacy.hint,
    };
  return {
    pack,
    blocked: waiting,
    hint:
      waiting && pack.preparing
        ? providerPackPreparingLabel(pack.preparing, packAgentName(harnessId))
        : null,
  };
}
