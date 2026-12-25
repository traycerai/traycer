import { useQuery } from "@tanstack/react-query";
import type {
  GuiHarnessId,
  GuiHarnessOption,
} from "@traycer/protocol/host/index";
import type {
  ProviderCliState,
  ProviderProfile,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { useMemo, useState } from "react";
import { useStore } from "zustand";
import {
  resolveActiveProfileForHarness,
  visibleRailEntries,
  type RailEntry,
} from "@/components/home/pickers/harness-rail-providers";
import {
  providerPackBlocksExecution,
  providerPackPreparingByHarnessId,
  providerPackRetryable,
} from "@/components/providers/provider-pack-readiness";
import { removedProfilesForProvider } from "@/components/providers/provider-profile-model";
import { isClaudeDefaultModel } from "@/lib/model-label";
import {
  guiHarnessIdToProviderId,
  providerIdToGuiHarnessId,
  sortGuiHarnessesByProviderOrder,
} from "@/lib/provider-ordering";
import {
  isHarnessRowSignedOut,
  isProviderAmbientAuthenticated,
  isProviderAmbientSignedOut,
} from "@/lib/providers/provider-ambient-auth";
import { queryClient } from "@/lib/query-client";
import {
  commitProfileSelection,
  commitSelection,
} from "@/stores/composer/commit-selection";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import type { ComposerToolbarStoreState } from "@/stores/composer/composer-toolbar-store";
import { call, harnessesQuery, providersQuery } from "./catalog";
import { accountForSwitch } from "./default-account";
import type { Run } from "./run";

export type ProviderTab = RailEntry;

export interface Picker {
  readonly tabs: readonly ProviderTab[];
  /** The tab in front, which can differ from the one the run uses. */
  readonly tab: ProviderTab | null;
  readonly activeId: GuiHarnessId;
  readonly provider: ProviderCliState | null;
  readonly providers: ProvidersListResponse | undefined;
  readonly loading: boolean;
  readonly failed: boolean;
  /** The account each provider's tab, models and switch use. */
  accountOf(harnessId: GuiHarnessId): string | null;
  openTab(tab: ProviderTab): void;
  pickModel(harnessId: GuiHarnessId, slug: string): void;
  pickAccount(harnessId: GuiHarnessId, profileId: string | null): void;
}

/**
 * The provider tabs of a run's computer, and what a tap on each part does. A
 * `draft` lands on a provider's own default model, never on the last one used.
 */
export function usePicker(run: Run, draft: boolean): Picker {
  const { store } = run;
  const remote = useStore(run.scope, (scope) => scope.remote);
  const harnessList = useQuery(
    { ...harnessesQuery(remote), enabled: false },
    queryClient,
  );
  const providerList = useQuery(
    { ...providersQuery(remote), enabled: false },
    queryClient,
  );
  const line = useStore(run.scope, (scope) => scope.models.line);
  const fromCloud = useStore(run.scope, ({ models }) => models.cloud !== null);
  const selection = useStore(store, (state) => state.selection);
  const defaults = useStore(
    store,
    (state) => state.catalog.defaultsSignedOutAccount === true,
  );
  const memory = useComposerHarnessMemoryStore();
  const [browsed, browse] = useState(selection.harnessId);
  const [accounts, setAccounts] = useState<
    ReadonlyMap<GuiHarnessId, string | null>
  >(new Map());

  const providers = providerList.data;
  const harnesses = harnessList.data?.harnesses;
  const providersAt = providerList.dataUpdatedAt;
  const harnessesAt = harnessList.dataUpdatedAt;
  const { tabs, activeAccounts } = useMemo(() => {
    const states = providers?.providers ?? [];
    const listed = orderHarnesses(
      harnesses ?? [],
      providersAt >= harnessesAt ? states : [],
    );
    // Every sandbox runs Traycer's models, whatever this computer says.
    const ordered = fromCloud
      ? listed.map((row) =>
          row.id === "traycer"
            ? {
                ...row,
                enabled: true,
                available: true,
                availabilityPending: false,
                error: null,
                unavailableReason: null,
              }
            : row,
        )
      : listed;
    const degraded = new Set<GuiHarnessId>([
      ...states
        .filter((state) => state.enabled && isProviderAmbientSignedOut(state))
        .map((state) => providerIdToGuiHarnessId(state.providerId)),
      ...ordered
        .filter((row) => row.enabled && isHarnessRowSignedOut(row))
        .map((row) => row.id),
    ]);
    const profiles = new Map<GuiHarnessId, readonly ProviderProfile[]>();
    const active = new Map<GuiHarnessId, string | null>([
      [selection.harnessId, selection.profileId],
    ]);
    const hostId = remote?.hostId ?? null;
    for (const state of states) {
      const harnessId = providerIdToGuiHarnessId(state.providerId);
      profiles.set(harnessId, state.profiles);
      if (harnessId === selection.harnessId) continue;
      active.set(
        harnessId,
        defaults
          ? accountForSwitch(
              { hostId, providers, providersAt, harnesses, harnessesAt },
              harnessId,
            )
          : resolveActiveProfileForHarness({
              harnessId,
              profiles: state.profiles,
              ambientSignedOut: degraded.has(harnessId),
              browsedProfileId: accounts.get(harnessId),
              rememberedProfileId: memory.resolveLastProfile(hostId, harnessId),
              selectedProfileId: undefined,
            }),
      );
    }
    return {
      activeAccounts: active,
      tabs: visibleRailEntries({
        harnesses: ordered,
        fallbackHarnesses: ordered,
        degradedHarnessIds: degraded,
        preparingByHarnessId: providerPackPreparingByHarnessId(states, line),
        profilesByHarnessId: profiles,
        removedProfilesByHarnessId: new Map(
          states.map((state) => [
            providerIdToGuiHarnessId(state.providerId),
            removedProfilesForProvider(providers, state.providerId),
          ]),
        ),
        activeProfileIdByHarnessId: active,
      }),
    };
  }, [
    accounts,
    defaults,
    fromCloud,
    harnesses,
    harnessesAt,
    line,
    memory,
    providers,
    providersAt,
    remote,
    selection,
  ]);
  const activeId =
    [browsed, selection.harnessId].find((id) =>
      tabs.some((tab) => tab.harness.id === id && browsable(tab)),
    ) ??
    tabs.find(browsable)?.harness.id ??
    selection.harnessId;

  return {
    tabs,
    tab: tabs.find((tab) => tab.harness.id === activeId) ?? null,
    activeId,
    provider:
      providers?.providers.find(
        (state) => providerIdToGuiHarnessId(state.providerId) === activeId,
      ) ?? null,
    providers,
    loading: harnessList.isPending,
    failed: harnessList.isError && harnesses === undefined,
    accountOf: (harnessId) => activeAccounts.get(harnessId) ?? null,
    openTab: (tab) => {
      const { id, available } = tab.harness;
      if (blockedByInstall(tab)) {
        const providerId = guiHarnessIdToProviderId(id);
        if (
          remote !== null &&
          providerId !== null &&
          tab.preparing !== null &&
          providerPackRetryable(tab.preparing)
        )
          void call(
            remote,
            "providers.ensurePack",
            { providerId },
            { signal: remote.signal, timeout: undefined, needs: null },
          ).then(
            () => queryClient.invalidateQueries(providersQuery(remote)),
            () => undefined,
          );
        return;
      }
      browse(id);
      const state = store.getState();
      if (!available || tab.degraded || id === state.selection.harnessId)
        return;
      commitSelection(
        store,
        id,
        draft ? "" : null,
        accountForCommit(state, id, activeAccounts.get(id) ?? null),
      );
    },
    pickModel: (harnessId, slug) => {
      browse(harnessId);
      commitSelection(
        store,
        harnessId,
        slug,
        accountForCommit(
          store.getState(),
          harnessId,
          activeAccounts.get(harnessId) ?? null,
        ),
      );
    },
    pickAccount: (harnessId, profileId) => {
      browse(harnessId);
      setAccounts((held) => new Map(held).set(harnessId, profileId));
      if (store.getState().selection.harnessId === harnessId) {
        commitProfileSelection(store, profileId);
        return;
      }
      commitSelection(store, harnessId, draft ? "" : null, profileId);
      store.getState().recordAccountPick();
      if (store.getState().catalog.hostId !== null)
        useComposerHarnessMemoryStore
          .getState()
          .recordExplicitProfilePick(harnessId, profileId);
    },
  };
}

/** Claude's own pick of model has no row: it is not a model to choose. */
export function listedModel(harnessId: GuiHarnessId, slug: string): boolean {
  return !isClaudeDefaultModel(harnessId, slug);
}

export function blockedByInstall(tab: ProviderTab): boolean {
  return tab.preparing !== null && providerPackBlocksExecution(tab.preparing);
}

function browsable(tab: ProviderTab): boolean {
  return !blockedByInstall(tab) && (tab.harness.available || tab.degraded);
}

/** `undefined` lets a new chat's own default account apply. */
function accountForCommit(
  state: ComposerToolbarStoreState,
  harnessId: GuiHarnessId,
  active: string | null,
): string | null | undefined {
  if (harnessId === state.selection.harnessId) return state.selection.profileId;
  return state.catalog.defaultsSignedOutAccount ? undefined : active;
}

/** A provider list newer than the harness list may already know a sign-in. */
function orderHarnesses(
  harnesses: readonly GuiHarnessOption[],
  newer: readonly ProviderCliState[],
): readonly GuiHarnessOption[] {
  const signedIn = new Set(
    newer
      .filter(isProviderAmbientAuthenticated)
      .map((state) => providerIdToGuiHarnessId(state.providerId)),
  );
  return sortGuiHarnessesByProviderOrder(
    harnesses.map((row) =>
      signedIn.has(row.id) && isHarnessRowSignedOut(row)
        ? { ...row, authStatus: "authenticated" as const }
        : row,
    ),
  );
}
