import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import { guiHarnessOptionSchema } from "@traycer/protocol/host/agent/gui/unary-schemas";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import type { HarnessOption } from "@/components/home/data/landing-options";
import { visibleRailHarnesses } from "@/components/home/pickers/harness-rail-providers";
import {
  ambientSignedOutHarnessIds,
  useSignedInHarnesses,
} from "@/components/settings/model-routing/use-signed-in-harnesses";
import {
  useGuiHarnessesQueryForClient,
  useRefreshHarnessCatalogForClient,
} from "@/hooks/harnesses/use-gui-harness-catalog";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import type { HostRpcRegistry } from "@/lib/host";
import {
  ORDERED_PROVIDERS,
  providerIdToGuiHarnessId,
} from "@/lib/provider-ordering";

/** The rail with no computer to ask: a pattern can still be written for any. */
const OFFLINE_HARNESSES: ReadonlyArray<HarnessOption> = ORDERED_PROVIDERS.map(
  (provider) =>
    guiHarnessOptionSchema.parse({
      id: provider.harnessId,
      label: PROVIDER_DISPLAY_NAMES[provider.providerId],
      available: true,
      error: null,
      modes: [],
      requiresApiKey: false,
    }),
);
const NO_HARNESSES: ReadonlyArray<HarnessOption> = [];
const NO_PREPARING: ReadonlyMap<GuiHarnessId, never> = new Map<
  GuiHarnessId,
  never
>();
const NO_HIDDEN: ReadonlySet<string> = new Set();

export interface RoutingPickerProviders {
  readonly hostId: string | null;
  /** The provider whose models are shown: `preferred`, else a signed-in one. */
  readonly activeHarnessId: GuiHarnessId;
  readonly activeHarness: HarnessOption | null;
  readonly harnesses: ReadonlyArray<HarnessOption>;
  readonly loading: boolean;
  readonly failed: boolean;
  /** Providers whose local sign-in is signed out; the rail dims one only when
   *  no other account of it is signed in. */
  readonly signedOutLocally: ReadonlySet<GuiHarnessId>;
  readonly profilesByHarnessId: ReadonlyMap<
    GuiHarnessId,
    ReadonlyArray<ProviderProfile>
  >;
  readonly hiddenModelProviders: ReadonlySet<string>;
  readonly preparingByHarnessId: ReadonlyMap<GuiHarnessId, never>;
  readonly refresh: () => Promise<unknown>;
}

export function useRoutingPickerProviders(
  client: HostClient<HostRpcRegistry> | null,
  preferred: GuiHarnessId | null,
): RoutingPickerProviders {
  const activity = { enabled: client !== null, subscribed: client !== null };
  const harnessesQuery = useGuiHarnessesQueryForClient(client, activity);
  const providers = useProvidersListForClient(client, activity).data;
  const signedIn = useSignedInHarnesses(client);
  const refreshCatalog = useRefreshHarnessCatalogForClient(client);
  const hostId = useReactiveHostReadiness(client).hostId;
  const harnesses =
    client === null
      ? OFFLINE_HARNESSES
      : (harnessesQuery.data?.harnesses ?? NO_HARNESSES);
  const signedOutLocally = useMemo(
    () => ambientSignedOutHarnessIds(providers?.providers ?? []),
    [providers],
  );
  const profilesByHarnessId = useMemo(
    () =>
      new Map(
        (providers?.providers ?? []).map((provider) => [
          providerIdToGuiHarnessId(provider.providerId),
          provider.profiles,
        ]),
      ),
    [providers],
  );
  const shown = visibleRailHarnesses(
    harnesses,
    NO_HARNESSES,
    signedOutLocally,
    NO_PREPARING,
  );
  const activeHarnessId =
    preferred ??
    (shown.find((harness) => signedIn?.has(harness.id) === true) ?? shown.at(0))
      ?.id ??
    "claude";
  const hidden = providers?.providers.find(
    (provider) =>
      providerIdToGuiHarnessId(provider.providerId) === activeHarnessId,
  )?.hiddenModelProviders;
  const hiddenModelProviders = useMemo(
    () => (hidden === undefined ? NO_HIDDEN : new Set(hidden)),
    [hidden],
  );
  return {
    hostId,
    activeHarnessId,
    activeHarness:
      harnesses.find((harness) => harness.id === activeHarnessId) ?? null,
    harnesses,
    loading: client !== null && harnessesQuery.isPending,
    failed: harnessesQuery.error !== null,
    signedOutLocally,
    profilesByHarnessId,
    hiddenModelProviders,
    preparingByHarnessId: NO_PREPARING,
    refresh: refreshCatalog,
  };
}
