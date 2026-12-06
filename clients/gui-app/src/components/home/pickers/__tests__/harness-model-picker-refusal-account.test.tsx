import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Fragment, type ReactNode, type RefObject } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { VirtuosoHandle } from "react-virtuoso";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ModelOption } from "@/components/home/data/landing-options";
import type { ProviderPackPreparing } from "@/components/providers/provider-pack-readiness";
import type { GuiHarnessCatalogEntry } from "@/hooks/harnesses/use-gui-harness-catalog";

// jsdom has no layout, so the virtualised list renders no rows: render them all.
vi.mock("react-virtuoso", () => ({
  Virtuoso: (props: {
    readonly id: string | undefined;
    readonly role: string | undefined;
    readonly totalCount: number | undefined;
    readonly itemContent:
      | ((index: number, item: undefined) => ReactNode)
      | undefined;
  }) => (
    <div id={props.id} role={props.role}>
      {Array.from({ length: props.totalCount ?? 0 }, (_, index) => (
        <Fragment key={index}>{props.itemContent?.(index, undefined)}</Fragment>
      ))}
    </div>
  ),
}));

import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import {
  HarnessModelPickerPanelBody,
  type HarnessModelPickerPanelBodyProps,
} from "@/components/home/pickers/harness-model-picker-panel";
import { EMPTY_REMOVED_PROFILES_BY_HARNESS_ID } from "@/components/home/pickers/harness-rail-providers";

const HOST_ID = "host-1";

function model(harnessId: GuiHarnessId): ModelOption {
  return {
    harnessId,
    slug: `${harnessId}-model`,
    label: `${harnessId} model`,
    description: null,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: [],
    defaultServiceTier: null,
    supportedServiceTiers: [],
    deprecationNotice: null,
    metadata: {},
  };
}

function catalogEntry(id: GuiHarnessId): GuiHarnessCatalogEntry {
  return {
    id,
    label: id,
    enabled: true,
    available: true,
    error: null,
    modes: ["gui"],
    requiresApiKey: false,
    supportedPermissionModes: ["supervised", "full_access"],
    nativeAutoJudge: false,
    availabilityPending: false,
    authStatus: undefined,
    sandboxCredentialMode: null,
    sandboxCredentialNote: null,
    models: [model(id)],
    modelsLoading: false,
    modelsError: null,
  };
}

const noop = (): void => undefined;

function renderPanel(input: {
  readonly modelsError: HostRpcError;
  readonly profilePin: string | null;
}): void {
  const inputRef: RefObject<HTMLInputElement | null> = { current: null };
  const listRef: RefObject<VirtuosoHandle | null> = { current: null };
  const active: GuiHarnessCatalogEntry = {
    ...catalogEntry("claude"),
    models: [],
    modelsError: input.modelsError,
  };
  const catalog = [active];
  const props: HarnessModelPickerPanelBodyProps = {
    hasQuery: false,
    listboxId: "listbox",
    idPrefix: "picker",
    inputRef,
    query: "",
    onQueryChange: noop,
    activeProviderLabel: "claude",
    activeDescendant: undefined,
    catalogHarnesses: catalog,
    fallbackHarnesses: catalog,
    offeredAgents: null,
    // An empty, answered list with a pin: the pin resolves to no row, which
    // is what shows the account dropdown.
    profilesByHarnessId: new Map<GuiHarnessId, ReadonlyArray<ProviderProfile>>([
      ["claude", []],
    ]),
    removedProfilesByHarnessId: EMPTY_REMOVED_PROFILES_BY_HARNESS_ID,
    resolvedActiveProviderId: "claude",
    activeProfileId: input.profilePin,
    activeProfileIdByHarnessId: new Map<GuiHarnessId, string | null>(),
    activeProviderProfiles: [],
    profileEnablementPending: () => false,
    activeProviderState: null,
    degradedHarnessIds: new Set<GuiHarnessId>(),
    preparingByHarnessId: new Map<GuiHarnessId, ProviderPackPreparing>(),
    catalogHarnessesLoading: false,
    onEntryChange: noop,
    onRetryPack: noop,
    onProfileChange: noop,
    onRefreshCatalog: () => Promise.resolve(),
    hostUnavailableLabel: null,
    onOpenProviderSettings: noop,
    onOpenHostUpdates: noop,
    onClosePicker: noop,
    onSignInProfile: null,
    onRetryModels: null,
    listRef,
    listKey: "list",
    visibleRows: [],
    hiddenModelProviders: new Set(),
    selectedRowId: "",
    effectiveActiveRowId: "",
    hoveredRowId: "",
    initialTopMostItemIndex: { index: 0, align: "center", behavior: "auto" },
    catalogHarnessesError: false,
    activeProvider: active,
    onHoverRow: noop,
    onActiveRow: noop,
    onSelectRow: noop,
    reasoningFooter: null,
    ultracodeFooter: null,
    reasoningPickerOpen: true,
    serviceTierFooter: null,
    createProfileHostId: HOST_ID,
    runTargetHostId: HOST_ID,
    terminalLoginSurface: null,
    createProfileDisabled: false,
    createProfileDisabledReason: undefined,
    profileAdmission: null,
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <HostRuntimeTestProvider>
        <HarnessModelPickerPanelBody {...props} />
      </HostRuntimeTestProvider>
    </QueryClientProvider>,
  );
}

describe("harness picker model list refusal for the browsed account", () => {
  afterEach(cleanup);

  it("opens the account dropdown from Choose an account", () => {
    renderPanel({
      profilePin: "p-1",
      modelsError: new HostRpcError({
        code: "removed-by-person",
        message: 'No profile "p-1" is registered for provider "claude".',
        requestId: "req-1",
        method: "agent.gui.listModels",
        fatalDetails: null,
      }),
    });

    expect(screen.queryAllByRole("menuitem")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Choose an account" }));
    expect(screen.getAllByRole("menuitem").length).toBeGreaterThan(0);
  });
});
