import { useEffect } from "react";
import type { TuiHarnessId } from "@traycer/protocol/persistence/epic/schemas";
import type { AppRouter } from "@/router";
import {
  PROVIDER_DISPLAY_NAMES,
  TUI_HARNESS_ID_TO_PROVIDER_ID,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import { useAddressableHostId } from "@/hooks/host/use-addressable-host-id";
import {
  useCachedProvidersListSource,
  type CachedProvidersListRead,
  type CachedProvidersListSource,
} from "@/hooks/providers/use-cached-providers-list";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import {
  knownField,
  setSupportContextSnapshot,
  staleField,
  unavailableField,
  type CapturedField,
  type SupportContextSnapshot,
} from "@/lib/support-context-registry";
import {
  makeSelectActiveEpicArtifactRef,
  makeSelectActiveTileRef,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import {
  isBlankTileRef,
  isBotsDepthTileRef,
  isChatOpeningTileRef,
  isCommGraphTileRef,
  isAgentConversationTileRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

function toKnown<T>(value: T | null): CapturedField<T> {
  return value === null ? unavailableField() : knownField(value);
}

function isTuiHarnessId(value: string): value is TuiHarnessId {
  return Object.hasOwn(TUI_HARNESS_ID_TO_PROVIDER_ID, value);
}

function isProviderId(value: string): value is ProviderId {
  return Object.hasOwn(PROVIDER_DISPLAY_NAMES, value);
}

/**
 * Maps a chat's harness id to the `providers.list` id it runs on. TUI harness
 * ids (`claude`, `codex`, ...) differ from their provider id
 * (`claude-code`, ...); GUI ACP harness ids already equal their provider id.
 */
function resolveProviderId(harnessId: string): ProviderId | null {
  if (isTuiHarnessId(harnessId))
    return TUI_HARNESS_ID_TO_PROVIDER_ID[harnessId];
  if (isProviderId(harnessId)) return harnessId;
  return null;
}

/**
 * Reads the route template off the router INSTANCE rather than through
 * `useRouterState`: this bridge is mounted above `<RouterProvider>`, where that
 * hook has no context and throws.
 */
function readRouteTemplate(router: AppRouter): string | null {
  return router.state.matches.at(-1)?.routeId ?? null;
}

interface ActiveHarnessContext {
  readonly chatId: string | null;
  readonly harnessId: string | null;
  readonly model: string | null;
  readonly profileId: string | null;
}

const EMPTY_ACTIVE_HARNESS_CONTEXT: ActiveHarnessContext = {
  chatId: null,
  harnessId: null,
  model: null,
  profileId: null,
};

/**
 * Resolves harness/model/profile for the active tile via the module-scoped
 * open-epic session registry (`getOpenEpicRegistry`) rather than
 * `useOpenEpicHandle`'s React context, since this bridge is mounted once,
 * globally, above any specific epic's provider tree.
 */
function resolveActiveHarnessContext(
  handle: OpenEpicStoreHandle | null,
  artifactRef: EpicCanvasTileRef | null,
): ActiveHarnessContext {
  if (handle === null || artifactRef === null)
    return EMPTY_ACTIVE_HARNESS_CONTEXT;
  const state: OpenEpicState = handle.store.getState();
  if (artifactRef.type === "chat") {
    if (!Object.hasOwn(state.chats.byId, artifactRef.id)) {
      return { ...EMPTY_ACTIVE_HARNESS_CONTEXT, chatId: artifactRef.id };
    }
    const chat = state.chats.byId[artifactRef.id];
    if (chat.settings === null) {
      return { ...EMPTY_ACTIVE_HARNESS_CONTEXT, chatId: artifactRef.id };
    }
    return {
      chatId: artifactRef.id,
      harnessId: chat.settings.harnessId,
      model: chat.settings.model,
      profileId: chat.settings.profileId,
    };
  }
  return EMPTY_ACTIVE_HARNESS_CONTEXT;
}

type ProviderFacts = Pick<
  SupportContextSnapshot,
  "providerSelectionClass" | "providerVersion"
>;

function providerFacts(
  harnessId: string | null,
  { list, readFailed }: CachedProvidersListRead,
): ProviderFacts {
  const providerId = harnessId === null ? null : resolveProviderId(harnessId);
  const provider = list?.providers.find(
    (candidate) => candidate.providerId === providerId,
  );
  if (provider === undefined) {
    return {
      providerSelectionClass: unavailableField(),
      providerVersion: unavailableField(),
    };
  }
  const candidate = provider.candidates.find(
    (entry) => entry.kind === provider.selected.kind,
  );
  // A host that stopped answering leaves the last successful response in
  // the query cache but flags it as failed on the latest attempt - report
  // that as `stale` (last-known) rather than silently reusing it as fresh.
  const makeField = readFailed ? staleField : knownField;
  return {
    providerSelectionClass: makeField(provider.selected.kind),
    providerVersion:
      candidate === undefined
        ? unavailableField()
        : makeField(candidate.version),
  };
}

/**
 * The tile's own binding, the value `<TabHostProvider>` hands to
 * `useTabHostId()` inside it. This bridge is mounted above every tab, where
 * that hook has no provider (it throws), so the ref the provider is fed from
 * is read instead. Every tile kind carries one, except the ones that hold
 * only an inert placeholder because they have no host binding (the blank
 * tab, the communication graph, a task's bots in 3D, a conversation between two chats and a chat
 * that waits for its computer).
 */
function boundHostId(ref: EpicCanvasTileRef | null): string | null {
  return ref === null ||
    isBlankTileRef(ref) ||
    isCommGraphTileRef(ref) ||
    isBotsDepthTileRef(ref) ||
    isAgentConversationTileRef(ref) ||
    isChatOpeningTileRef(ref)
    ? null
    : ref.hostId;
}

/** Every fact this bridge writes: all but `agentId`, which nothing observes. */
type SessionFacts = Omit<SupportContextSnapshot, "agentId">;

interface SessionFactSources {
  readonly router: AppRouter;
  readonly hostId: string | null;
  readonly providers: CachedProvidersListSource;
}

function readActiveTab(): {
  readonly tabId: string | null;
  readonly epicId: string | null;
} {
  const { activeTabId, tabsById } = useEpicCanvasStore.getState();
  return {
    tabId: activeTabId,
    epicId:
      activeTabId === null ? null : (tabsById[activeTabId]?.epicId ?? null),
  };
}

/** One reading of the stores, so the facts always describe one moment. */
function readSessionFacts(sources: SessionFactSources): SessionFacts {
  const canvas = useEpicCanvasStore.getState();
  const { tabId, epicId } = readActiveTab();
  const artifactRef = makeSelectActiveEpicArtifactRef(tabId ?? undefined)(
    canvas,
  );
  // The active tile as the pane holds it. `artifactRef` above keeps only
  // record-backed tiles, so a terminal, browser, diff or PR tile is `null`
  // there while it is still bound to a host.
  const tileRef = makeSelectActiveTileRef(tabId ?? undefined)(canvas);
  const harness = resolveActiveHarnessContext(
    epicId === null ? null : getOpenEpicRegistry().peek(epicId),
    artifactRef,
  );
  return {
    routeTemplate: toKnown(readRouteTemplate(sources.router)),
    hostId: toKnown(sources.hostId),
    tabHostId: toKnown(boundHostId(tileRef)),
    epicId: toKnown(epicId),
    tabId: toKnown(tabId),
    artifactId: toKnown(artifactRef?.id ?? null),
    chatId: toKnown(harness.chatId),
    harnessId: toKnown(harness.harnessId),
    model: toKnown(harness.model),
    profileId:
      harness.harnessId === null
        ? unavailableField()
        : knownField(harness.profileId),
    ...providerFacts(harness.harnessId, sources.providers.read()),
  };
}

function sameField<T>(
  left: CapturedField<T>,
  right: CapturedField<T>,
): boolean {
  if (left.status === "unavailable" || right.status === "unavailable")
    return left.status === right.status;
  return left.status === right.status && left.value === right.value;
}

function sameFacts(left: SessionFacts, right: SessionFacts): boolean {
  return (
    sameField(left.routeTemplate, right.routeTemplate) &&
    sameField(left.hostId, right.hostId) &&
    sameField(left.tabHostId, right.tabHostId) &&
    sameField(left.epicId, right.epicId) &&
    sameField(left.tabId, right.tabId) &&
    sameField(left.artifactId, right.artifactId) &&
    sameField(left.chatId, right.chatId) &&
    sameField(left.harnessId, right.harnessId) &&
    sameField(left.model, right.model) &&
    sameField(left.profileId, right.profileId) &&
    sameField(left.providerSelectionClass, right.providerSelectionClass) &&
    sameField(left.providerVersion, right.providerVersion)
  );
}

/** Keeps the registry at what the stores say, until the returned function is called. */
function followSessionFacts(sources: SessionFactSources): () => void {
  const registry = getOpenEpicRegistry();
  let written: SessionFacts | null = null;
  let handle: OpenEpicStoreHandle | null = null;
  let unsubscribeHandle = (): void => undefined;

  const write = (): void => {
    const next = readSessionFacts(sources);
    if (written !== null && sameFacts(written, next)) return;
    written = next;
    setSupportContextSnapshot(next);
  };
  const follow = (): void => {
    const { epicId } = readActiveTab();
    const current = epicId === null ? null : registry.peek(epicId);
    if (current !== handle) {
      unsubscribeHandle();
      handle = current;
      unsubscribeHandle =
        current === null ? () => undefined : current.store.subscribe(write);
    }
    write();
  };

  follow();
  const unsubscribes = [
    useEpicCanvasStore.subscribe(follow),
    registry.subscribe(follow),
    sources.router.subscribe("onResolved", write),
    sources.providers.subscribe(write),
  ];
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
    unsubscribeHandle();
  };
}

export interface SupportContextRegistryBridgeProps {
  /** The live app router - read imperatively, never via `useRouterState`. */
  readonly router: AppRouter;
}

/**
 * Writes last-known session state into the module-level support-context
 * registry. Mounted once inside `TraycerAuthenticatedRuntime`,
 * ABOVE nothing crash-relevant - `ReportIssueDialogHost` (which reads the
 * registry at report-open) is mounted above `RootErrorBoundary`, so a crash
 * that unmounts this bridge must not take the last-observed state with it;
 * that is exactly what the module-scoped registry store guarantees and a
 * React context would not.
 *
 * Nothing shows these facts, so changing them draws nothing. They are written
 * together, in the store change that moved them: a crash while the arriving
 * task is still being drawn already names that task and its own chat.
 */
export function SupportContextRegistryBridge(
  props: SupportContextRegistryBridgeProps,
): null {
  const { router } = props;
  const hostId = useAddressableHostId();
  const providers = useCachedProvidersListSource(hostId);
  useEffect(
    () => followSessionFacts({ router, hostId, providers }),
    [router, hostId, providers],
  );
  return null;
}
