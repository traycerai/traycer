import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import type {
  ConnectorBindingRead,
  ConnectorBindingWrite,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  liveSignIn,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  BotConnectorSettingsError,
  botConnectorReadsOf,
  refreshBotConnectorReads,
  sendBotConnectorCall,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  BotTriggerDescriptorsRouteContext,
  useBotTriggerDescriptorsQuery,
} from "@/hooks/bot-connectors/use-bot-trigger-descriptors-query";
import { useBotConnectorBindings } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import {
  botConnectorQueryKeys,
  type BotConnectorReadScope,
} from "@/lib/query-keys";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import {
  advertisementsFromDescriptors,
  applyBindingTouch,
  bindingDirty,
  bindingWrite,
  createBindingWrite,
  draftFromBinding,
  installReady,
  isBotKey,
  isIdentifier,
  touchFromEdit,
  sameTriggers,
  selectionComplete,
  showsStoredTriggers,
  touchAt,
  visibleTriggerServices,
  type BindingTouch,
  type BotTriggerServiceAdvertisement,
  type ExistingBindingDraft,
  type TriggerDraft,
} from "@/hooks/bot-triggers/bot-trigger-model";

export type NewTriggerDraft = {
  readonly provider: ConnectorProviderId;
  readonly installKey: string;
  readonly scopeKind: string;
  readonly scopeKey: string | null;
  readonly triggers: readonly TriggerDraft[];
};

export type BotTriggerSaveResult =
  | "saved"
  /** A connected edit landed. A closed provider's edit is still held. */
  | "partial"
  | "stale"
  | "refused"
  | "unavailable"
  | "idle";

/** One field's write on the bot settings Save; answers whether it landed. */
export type BotSettingsFieldWrite = {
  readonly field: string;
  readonly write: () => Promise<boolean>;
};

const TRIGGERS_FIELD = "Triggers";

export type BotTriggersController = {
  readonly phase: "closed" | "loading" | "ready";
  /** Whether the drawn sign-in may edit. Inputs stay inactive when this is false. */
  readonly canEdit: boolean;
  readonly services: readonly BotTriggerServiceAdvertisement[];
  readonly bindings: readonly ConnectorBindingRead[];
  readonly drafts: readonly ExistingBindingDraft[];
  readonly newDrafts: Readonly<Record<string, NewTriggerDraft>>;
  readonly saving: boolean;
  readonly canSave: boolean;
  /**
   * An edit is waiting on a read, or a pick is incomplete. The settings Save
   * stays off so it cannot drop the edit.
   */
  readonly saveBlocked: boolean;
  readonly saveFailed: boolean;
  readonly loadFailed: boolean;
  readonly loadFetching: boolean;
  readonly retryLoad: () => void;
  readonly writes: readonly BotSettingsFieldWrite[];
  readonly setScopeKind: (serviceKey: string, scopeKind: string) => void;
  readonly setNewScopeKey: (serviceKey: string, scopeKey: string) => void;
  readonly setNewTriggers: (
    serviceKey: string,
    triggers: readonly TriggerDraft[],
  ) => void;
  readonly setExisting: (draft: ExistingBindingDraft) => void;
  /**
   * Records that `serviceKey`'s options read answered `not_connected`, or
   * cleared that. Write planning treats the card as disconnected.
   */
  readonly setProviderClosed: (serviceKey: string, closed: boolean) => void;
  readonly save: () => Promise<BotTriggerSaveResult>;
};

export function serviceDraftKey(provider: string, installKey: string): string {
  return `${provider}\u0000${installKey}`;
}

type Held = {
  readonly stamp: string;
  readonly client: BotConnectorSettingsClient;
  readonly touches: Readonly<Record<string, BindingTouch>>;
  /** Provider of each touch, so a confirmed absence can tell a disconnect apart. */
  readonly providers: Readonly<Record<string, string>>;
  /** Existing rows a settled conflict reload proved gone while still connected. */
  readonly pruned: Readonly<Record<string, true>>;
  /** The next settled read is the reload after a stale or refused write. */
  readonly staleConfirm: boolean;
  readonly newDrafts: Readonly<Record<string, NewTriggerDraft>>;
};

type TriggerRead = {
  readonly phase: BotTriggersController["phase"];
  readonly loadFailed: boolean;
  readonly loadFetching: boolean;
  readonly visible: readonly BotTriggerServiceAdvertisement[];
  readonly owned: readonly ConnectorBindingRead[];
};

function stopOf(error: unknown): "stale" | "refused" | "unavailable" {
  if (!(error instanceof BotConnectorSettingsError)) return "unavailable";
  if (error.failure.kind === "stale") return "stale";
  if (error.failure.kind === "unavailable") return "unavailable";
  return "refused";
}

function isOutage(error: unknown): boolean {
  return (
    !(error instanceof BotConnectorSettingsError) ||
    error.failure.kind === "unavailable"
  );
}

const UNKEYED_BOT: ConnectorBotKey = {
  taskId: "unkeyed",
  botOwnerKey: "unkeyed",
  botChatId: "unkeyed",
};

/**
 * Triggers for one bot. Touches are the only local state: a new read lays
 * them on the fresh rows, and a read that is pending or has failed leaves
 * them where they are.
 */
export function useBotTriggers(input: {
  readonly bot: ConnectorBotKey | null;
  readonly environmentKind: "personal" | "team" | null;
  readonly services: readonly BotTriggerServiceAdvertisement[];
  readonly now: () => string;
  readonly newId: () => string;
  /** Defaults to true so a caller that is not the settings dialog can edit. */
  readonly canEdit?: boolean;
}): BotTriggersController {
  const { bot, environmentKind, services, now, newId } = input;
  const viewer = useBotConnectorViewer();
  const allowed = mayEdit(input.canEdit ?? true, viewer);
  const queryClient = useQueryClient();
  const descriptorsServed = useContext(BotTriggerDescriptorsRouteContext);
  const descriptors = useBotTriggerDescriptorsQuery(
    bot ?? UNKEYED_BOT,
    bot !== null && isBotKey(bot),
  );
  const offered = offeredTriggerServices(
    services,
    descriptors,
    descriptorsServed,
  );
  useConnectionRefresh(offered.services, bot, viewer, queryClient);
  const bindingsQuery = useBotConnectorBindings(bot);
  const read = triggerRead({
    bot,
    viewerReady: viewer.ready,
    services: offered.services,
    environmentKind,
    descriptorOutage: offered.outage,
    descriptorFetching: offered.fetching,
    isPending: bindingsQuery.isPending,
    isSuccess: bindingsQuery.isSuccess,
    isError: bindingsQuery.isError,
    isFetching: bindingsQuery.isFetching,
    error: bindingsQuery.error,
    data: bindingsQuery.data,
  });
  const settled = bindingsSettled(
    bindingsQuery.isSuccess,
    bindingsQuery.isFetching,
    bindingReadInvalidated(queryClient, viewer, bot),
  );
  const [closed, setClosed] = useState<Readonly<Record<string, true>>>({});
  const setProviderClosed = useCallback((key: string, next: boolean) => {
    setClosed((current) => rememberProviderClosed(current, key, next));
  }, []);
  const planned = servicesForWrites(read.visible, closed);
  const stamp = heldStamp(bot, viewer);
  const [held, setHeld] = useState<Held>(() => emptyHeld(stamp, viewer.client));
  const [saveFailed, setSaveFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const saveOwnerRef = useRef({ stamp, client: viewer.client });
  const saveGenerationRef = useRef(0);
  const seenSaveOwnerRef = useRef({ stamp, client: viewer.client });
  const bindingsEpochKeyRef = useRef<string | null>(null);
  const [saveEpoch, setSaveEpoch] = useState({ stamp, client: viewer.client });
  // A late save from the previous viewer must not mark this one.
  if (saveEpoch.stamp !== stamp || saveEpoch.client !== viewer.client) {
    setSaveEpoch({ stamp, client: viewer.client });
    if (saving) setSaving(false);
    if (saveFailed) setSaveFailed(false);
  }
  useLayoutEffect(() => {
    saveOwnerRef.current = { stamp, client: viewer.client };
    const seen = seenSaveOwnerRef.current;
    const ownerChanged = seen.stamp !== stamp || seen.client !== viewer.client;
    if (ownerChanged) {
      seenSaveOwnerRef.current = { stamp, client: viewer.client };
      savingRef.current = false;
      saveGenerationRef.current += 1;
    }
    const nextKey = bindingsEpochKeyFor(viewer, bot);
    const previous = bindingsEpochKeyRef.current;
    if (!ownerChanged && previous === nextKey) return;
    bindingsEpochKeyRef.current = noteBindingsEpoch({
      queryClient,
      previous,
      next: nextKey,
      ownerChanged,
    });
  });
  const draft = reconcileHeld(held, read, {
    stamp,
    client: viewer.client,
    settled,
  });
  if (draft !== held) setHeld(draft);
  const shown = shownDrafts(read.owned, draft.touches, draft.pruned);
  const canSave =
    allowed &&
    read.phase === "ready" &&
    settled &&
    !saving &&
    saveIsReady(shown, read.owned, draft.newDrafts, planned);
  const saveBlocked = sectionSaveBlocked({
    phase: read.phase,
    settled,
    allowed,
    owned: read.owned,
    held: draft,
    shown,
    visible: read.visible,
    planned,
  });
  const update = (change: (current: Held) => Held): void => {
    setHeld((current) => change(ownsHeld(current, stamp, viewer.client)));
  };
  const save = (): Promise<BotTriggerSaveResult> =>
    runSave({
      savingRef,
      saveOwnerRef,
      saveGenerationRef,
      setSaving,
      setSaveFailed,
      setHeld,
      stamp,
      client: viewer.client,
      viewer,
      allowed,
      queryClient,
      bot,
      owned: read.owned,
      touches: draft.touches,
      pruned: draft.pruned,
      newDrafts: draft.newDrafts,
      planned,
      phase: read.phase,
      now,
      newId,
    });

  return {
    phase: read.phase,
    canEdit: allowed,
    services: read.phase === "ready" ? read.visible : [],
    bindings: read.phase === "ready" ? read.owned : [],
    drafts: shown,
    newDrafts: draft.newDrafts,
    saving,
    canSave,
    saveBlocked,
    saveFailed,
    loadFailed: read.loadFailed,
    loadFetching: read.loadFetching,
    retryLoad: () => {
      void bindingsQuery.refetch();
      if (descriptorsServed) void descriptors.refetch();
    },
    writes: canSave
      ? [
          {
            field: TRIGGERS_FIELD,
            write: async () => (await save()) === "saved",
          },
        ]
      : [],
    setScopeKind: (serviceKey, scopeKind) => {
      update((current) => ({
        ...current,
        newDrafts: withScopeKind(
          current.newDrafts,
          serviceKey,
          scopeKind,
          read.visible,
        ),
      }));
    },
    setNewScopeKey: (serviceKey, scopeKey) => {
      update((current) => ({
        ...current,
        newDrafts: withNewScopeKey(current.newDrafts, serviceKey, scopeKey),
      }));
    },
    setNewTriggers: (serviceKey, triggers) => {
      update((current) => ({
        ...current,
        newDrafts: withNewTriggers(current.newDrafts, serviceKey, triggers),
      }));
    },
    setExisting: (next) => {
      update((current) => withExistingTouch(current, read.owned, next));
    },
    setProviderClosed,
    save,
  };
}

/**
 * A cancelled refetch puts `isFetching` back to idle while `isInvalidated`
 * stays set, until the replacement read lands. That gap is not a settled
 * answer, so a held draft survives it.
 */
function bindingsSettled(
  succeeded: boolean,
  fetching: boolean,
  invalidated: boolean,
): boolean {
  return succeeded && !fetching && !invalidated;
}

function bindingReadInvalidated(
  queryClient: QueryClient,
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey | null,
): boolean {
  if (bot === null || !isBotKey(bot)) return false;
  const state = queryClient.getQueryState(
    botConnectorQueryKeys.bindings(viewer, bot),
  );
  return state !== undefined && state.isInvalidated;
}

/**
 * The first advertisement is the read already in flight. A later connect or
 * disconnect cancels that read, or TanStack would reuse its promise, then
 * refreshes every connector read for this bot and session.
 */
function useConnectionRefresh(
  services: readonly BotTriggerServiceAdvertisement[],
  bot: ConnectorBotKey | null,
  viewer: BotConnectorViewer,
  queryClient: QueryClient,
): void {
  const connection = serviceConnectionKey(services);
  const connectionRef = useRef<string | null>(null);
  const { ready, client, userId, signIn } = viewer;
  const identity = signIn === null ? null : signIn.identity;
  const session = signIn === null ? null : signIn.session;
  useEffect(() => {
    const previous = connectionRef.current;
    if (previous === null) {
      connectionRef.current = connection;
      return;
    }
    if (previous === connection) return;
    if (
      bot === null ||
      !isBotKey(bot) ||
      !ready ||
      userId === null ||
      identity === null ||
      session === null
    ) {
      return;
    }
    connectionRef.current = connection;
    void refreshBotConnectorReads(
      queryClient,
      botConnectorReadsOf({ client, signIn: { identity, session } }, bot),
    );
  }, [connection, bot, ready, client, userId, identity, session, queryClient]);
}

type SaveOwner = {
  readonly stamp: string;
  readonly client: BotConnectorSettingsClient;
};

type SaveRun = {
  readonly savingRef: { current: boolean };
  readonly saveOwnerRef: { current: SaveOwner };
  readonly saveGenerationRef: { current: number };
  readonly setSaving: Dispatch<SetStateAction<boolean>>;
  readonly setSaveFailed: Dispatch<SetStateAction<boolean>>;
  readonly setHeld: Dispatch<SetStateAction<Held>>;
  readonly stamp: string;
  readonly client: BotConnectorSettingsClient;
  readonly viewer: BotConnectorViewer;
  readonly allowed: boolean;
  readonly queryClient: QueryClient;
  readonly bot: ConnectorBotKey | null;
  readonly owned: readonly ConnectorBindingRead[];
  readonly touches: Readonly<Record<string, BindingTouch>>;
  readonly pruned: Readonly<Record<string, true>>;
  readonly newDrafts: Readonly<Record<string, NewTriggerDraft>>;
  readonly planned: readonly BotTriggerServiceAdvertisement[];
  readonly phase: BotTriggersController["phase"];
  readonly now: () => string;
  readonly newId: () => string;
};

type WriteIO = {
  readonly client: BotConnectorSettingsClient;
  readonly origin: BotConnectorSignIn;
  readonly scope: BotConnectorReadScope;
  readonly bot: ConnectorBotKey;
  readonly userId: string;
  readonly queryClient: QueryClient;
  readonly setHeld: Dispatch<SetStateAction<Held>>;
  readonly stamp: string;
  /** The bindings query this write may settle, and the epoch it captured. */
  readonly bindingsEpochKey: string;
  readonly bindingsEpoch: number;
};

/** Edits wait until the client and the signed-in viewer agree. */
function mayEdit(canEdit: boolean, viewer: BotConnectorViewer): boolean {
  return canEdit && viewer.ready;
}

/** Names the bot, the viewer and the client's session a draft belongs to. */
function heldStamp(
  bot: ConnectorBotKey | null,
  viewer: BotConnectorViewer,
): string {
  return JSON.stringify([
    bot === null ? "" : bot.taskId,
    bot === null ? "" : bot.botOwnerKey,
    bot === null ? "" : bot.botChatId,
    viewer.userId,
    viewer.signIn === null ? null : viewer.signIn.session,
  ]);
}

function emptyHeld(stamp: string, client: BotConnectorSettingsClient): Held {
  return {
    stamp,
    client,
    touches: {},
    providers: {},
    pruned: {},
    staleConfirm: false,
    newDrafts: {},
  };
}

function ownsHeld(
  held: Held,
  stamp: string,
  client: BotConnectorSettingsClient,
): Held {
  return held.stamp === stamp && held.client === client
    ? held
    : emptyHeld(stamp, client);
}

/**
 * Another bot, viewer, client or session drops the held draft for good.
 * A scoped new draft is cleared only once a settled read no longer shows
 * its card. A pending or failed read leaves it.
 */
function reconcileHeld(
  held: Held,
  read: TriggerRead,
  owner: {
    readonly stamp: string;
    readonly client: BotConnectorSettingsClient;
    readonly settled: boolean;
  },
): Held {
  const owned = ownsHeld(held, owner.stamp, owner.client);
  const newDrafts = settleNewDrafts(
    owned.newDrafts,
    read.visible,
    read.phase,
    owner.settled,
  );
  const confirmed = confirmAbsentTouches(owned, read, owner.settled);
  if (confirmed === held && newDrafts === held.newDrafts) return held;
  return { ...confirmed, newDrafts };
}

function idleRead(): TriggerRead {
  return {
    phase: "closed",
    loadFailed: false,
    loadFetching: false,
    visible: [],
    owned: [],
  };
}

function offeredTriggerServices(
  injected: readonly BotTriggerServiceAdvertisement[],
  descriptors: UseQueryResult<ConnectorTriggerDescriptors>,
  served: boolean,
): {
  readonly services: readonly BotTriggerServiceAdvertisement[];
  readonly outage: boolean;
  readonly fetching: boolean;
} {
  // The route flag disables the fetch, and a warm cache for this bot survives that.
  if (!served) {
    return { services: injected, outage: false, fetching: false };
  }
  if (descriptors.isSuccess) {
    return {
      services: advertisementsFromDescriptors(descriptors.data.providers),
      outage: false,
      fetching: false,
    };
  }
  if (descriptors.isError && isOutage(descriptors.error)) {
    return { services: [], outage: true, fetching: descriptors.isFetching };
  }
  return { services: injected, outage: false, fetching: false };
}

function triggerRead(input: {
  readonly bot: ConnectorBotKey | null;
  readonly viewerReady: boolean;
  readonly services: readonly BotTriggerServiceAdvertisement[];
  readonly environmentKind: "personal" | "team" | null;
  readonly descriptorOutage: boolean;
  readonly descriptorFetching: boolean;
  readonly isPending: boolean;
  readonly isSuccess: boolean;
  readonly isError: boolean;
  readonly isFetching: boolean;
  readonly error: unknown;
  readonly data: readonly ConnectorBindingRead[] | undefined;
}): TriggerRead {
  if (!input.viewerReady || input.bot === null || !isBotKey(input.bot)) {
    return idleRead();
  }
  if (input.descriptorOutage) {
    return {
      ...idleRead(),
      loadFailed: true,
      loadFetching: input.descriptorFetching,
    };
  }
  // Triggers reports a bindings outage only when a card is advertised.
  const visible = visibleTriggerServices(input.services, input.environmentKind);
  if (visible.length === 0) return idleRead();
  if (input.isPending) return { ...idleRead(), phase: "loading" };
  if (!input.isSuccess || input.data === undefined) {
    const loadFailed = input.isError && isOutage(input.error);
    return {
      ...idleRead(),
      loadFailed,
      loadFetching: loadFailed && input.isFetching,
    };
  }
  return {
    phase: "ready",
    loadFailed: false,
    loadFetching: false,
    visible,
    owned: ownedBindings(input.data, visible),
  };
}

function ownedBindings(
  data: readonly ConnectorBindingRead[],
  visible: readonly BotTriggerServiceAdvertisement[],
): readonly ConnectorBindingRead[] {
  return data.filter((binding) =>
    visible.some(
      (service) =>
        service.provider === binding.provider && showsStoredTriggers(service),
    ),
  );
}

function settleNewDrafts(
  current: Readonly<Record<string, NewTriggerDraft>>,
  services: readonly BotTriggerServiceAdvertisement[],
  phase: BotTriggersController["phase"],
  settled: boolean,
): Readonly<Record<string, NewTriggerDraft>> {
  const filled = fillNewDrafts(current, phase === "ready" ? services : []);
  if (phase !== "ready" || !settled) return filled;
  let next: Record<string, NewTriggerDraft> | null = null;
  for (const key of Object.keys(filled)) {
    const draft = filled[key];
    if (draft.scopeKey === null || openNewDraft(services, draft)) continue;
    next = next ?? { ...filled };
    next[key] = { ...draft, scopeKey: null, triggers: [] };
  }
  return next ?? filled;
}

function fillNewDrafts(
  current: Readonly<Record<string, NewTriggerDraft>>,
  services: readonly BotTriggerServiceAdvertisement[],
): Readonly<Record<string, NewTriggerDraft>> {
  const additions = initialNewDrafts(services);
  let missing = false;
  for (const key of Object.keys(additions)) {
    if (!Object.hasOwn(current, key)) missing = true;
  }
  if (!missing) return current;
  const next: Record<string, NewTriggerDraft> = { ...current };
  for (const key of Object.keys(additions)) {
    if (Object.hasOwn(next, key)) continue;
    next[key] = additions[key];
  }
  return next;
}

function withoutId<T>(
  record: Readonly<Record<string, T>>,
  id: string,
): Readonly<Record<string, T>> {
  if (!Object.hasOwn(record, id)) return record;
  const next: Record<string, T> = { ...record };
  delete next[id];
  return next;
}

function providerOf(
  providers: Readonly<Record<string, string>>,
  id: string,
): string | null {
  if (!Object.hasOwn(providers, id)) return null;
  return providers[id];
}

function serviceConnected(
  services: readonly BotTriggerServiceAdvertisement[],
  provider: string,
): boolean {
  return services.some(
    (service) => service.provider === provider && service.connected,
  );
}

/** A touch a settled conflict reload proved gone, while its provider stayed connected. */
function confirmAbsentTouches(
  held: Held,
  read: TriggerRead,
  settled: boolean,
): Held {
  if (!held.staleConfirm) return held;
  if (!settled || read.phase !== "ready") return held;
  return { ...pruneConfirmed(held, read), staleConfirm: false };
}

function pruneConfirmed(held: Held, read: TriggerRead): Held {
  const touches: Record<string, BindingTouch> = { ...held.touches };
  const providers: Record<string, string> = { ...held.providers };
  const pruned: Record<string, true> = { ...held.pruned };
  let changed = false;
  for (const id of Object.keys(held.touches)) {
    if (read.owned.some((binding) => binding.id === id)) continue;
    const provider = providerOf(held.providers, id);
    if (provider === null || !serviceConnected(read.visible, provider)) {
      continue;
    }
    delete touches[id];
    delete providers[id];
    pruned[id] = true;
    changed = true;
  }
  if (!changed) return held;
  return { ...held, touches, providers, pruned };
}

function activeTouch(
  touches: Readonly<Record<string, BindingTouch>>,
  pruned: Readonly<Record<string, true>>,
  bindingId: string,
): BindingTouch | null {
  if (Object.hasOwn(pruned, bindingId)) return null;
  return touchAt(touches, bindingId);
}

function shownDrafts(
  owned: readonly ConnectorBindingRead[],
  touches: Readonly<Record<string, BindingTouch>>,
  pruned: Readonly<Record<string, true>>,
): readonly ExistingBindingDraft[] {
  return owned.map((binding) =>
    applyBindingTouch(binding, activeTouch(touches, pruned, binding.id)),
  );
}

function heldWhileUnread(
  touches: Readonly<Record<string, BindingTouch>>,
  newDrafts: Readonly<Record<string, NewTriggerDraft>>,
): boolean {
  if (Object.keys(touches).length > 0) return true;
  return Object.values(newDrafts).some((draft) => draft.scopeKey !== null);
}

function hasHeldEdit(input: {
  readonly phase: BotTriggersController["phase"];
  readonly settled: boolean;
  readonly owned: readonly ConnectorBindingRead[];
  readonly touches: Readonly<Record<string, BindingTouch>>;
  readonly pruned: Readonly<Record<string, true>>;
  readonly newDrafts: Readonly<Record<string, NewTriggerDraft>>;
  readonly services: readonly BotTriggerServiceAdvertisement[];
}): boolean {
  if (input.phase !== "ready" || !input.settled) {
    return heldWhileUnread(input.touches, input.newDrafts);
  }
  if (
    Object.values(input.newDrafts).some((draft) =>
      openNewDraft(input.services, draft),
    )
  ) {
    return true;
  }
  return input.owned.some((binding) =>
    bindingDirty(
      applyBindingTouch(
        binding,
        activeTouch(input.touches, input.pruned, binding.id),
      ),
      binding,
    ),
  );
}

function sectionSaveBlocked(input: {
  readonly phase: BotTriggersController["phase"];
  readonly settled: boolean;
  readonly allowed: boolean;
  readonly owned: readonly ConnectorBindingRead[];
  readonly held: Held;
  readonly shown: readonly ExistingBindingDraft[];
  readonly visible: readonly BotTriggerServiceAdvertisement[];
  readonly planned: readonly BotTriggerServiceAdvertisement[];
}): boolean {
  if (
    !hasHeldEdit({
      phase: input.phase,
      settled: input.settled,
      owned: input.owned,
      touches: input.held.touches,
      pruned: input.held.pruned,
      newDrafts: input.held.newDrafts,
      services: input.visible,
    })
  ) {
    return false;
  }
  if (!input.allowed || input.phase !== "ready" || !input.settled) return true;
  return !saveIsReady(
    input.shown,
    input.owned,
    input.held.newDrafts,
    input.planned,
  );
}

function draftAt(
  drafts: Readonly<Record<string, NewTriggerDraft>>,
  key: string,
): NewTriggerDraft | null {
  if (!Object.hasOwn(drafts, key)) return null;
  return drafts[key];
}

function withScopeKind(
  drafts: Readonly<Record<string, NewTriggerDraft>>,
  serviceKey: string,
  scopeKind: string,
  services: readonly BotTriggerServiceAdvertisement[],
): Readonly<Record<string, NewTriggerDraft>> {
  const draft = draftAt(drafts, serviceKey);
  if (draft === null || draft.scopeKind === scopeKind) return drafts;
  const service = services.find(
    (item) =>
      item.installKey !== null &&
      serviceDraftKey(item.provider, item.installKey) === serviceKey,
  );
  if (service === undefined) return drafts;
  if (!service.descriptor.scopeKinds.includes(scopeKind)) return drafts;
  return {
    ...drafts,
    [serviceKey]: { ...draft, scopeKind, scopeKey: null },
  };
}

function withNewScopeKey(
  drafts: Readonly<Record<string, NewTriggerDraft>>,
  serviceKey: string,
  scopeKey: string,
): Readonly<Record<string, NewTriggerDraft>> {
  const draft = draftAt(drafts, serviceKey);
  if (draft === null || !isIdentifier(scopeKey)) return drafts;
  return { ...drafts, [serviceKey]: { ...draft, scopeKey } };
}

function withNewTriggers(
  drafts: Readonly<Record<string, NewTriggerDraft>>,
  serviceKey: string,
  triggers: readonly TriggerDraft[],
): Readonly<Record<string, NewTriggerDraft>> {
  const draft = draftAt(drafts, serviceKey);
  if (draft === null) return drafts;
  return { ...drafts, [serviceKey]: { ...draft, triggers } };
}

function withExistingTouch(
  current: Held,
  owned: readonly ConnectorBindingRead[],
  next: ExistingBindingDraft,
): Held {
  const binding = owned.find((item) => item.id === next.bindingId);
  if (binding === undefined) return current;
  const shown = applyBindingTouch(
    binding,
    activeTouch(current.touches, current.pruned, next.bindingId),
  );
  if (
    !next.removed &&
    !shown.removed &&
    shown.scopeKey === next.scopeKey &&
    sameTriggers(shown.triggers, next.triggers)
  ) {
    return current;
  }
  const touch = touchFromEdit(draftFromBinding(binding), shown, next);
  if (touch === null) return dropTouch(current, next.bindingId);
  return storeTouch(current, next.bindingId, binding.provider, touch);
}

function dropTouch(current: Held, bindingId: string): Held {
  const touches = withoutId(current.touches, bindingId);
  const providers = withoutId(current.providers, bindingId);
  if (touches === current.touches && providers === current.providers) {
    return current;
  }
  return { ...current, touches, providers };
}

function storeTouch(
  current: Held,
  bindingId: string,
  provider: string,
  touch: BindingTouch,
): Held {
  return {
    ...current,
    touches: { ...current.touches, [bindingId]: touch },
    providers: { ...current.providers, [bindingId]: provider },
    pruned: withoutId(current.pruned, bindingId),
  };
}

function initialNewDrafts(
  services: readonly BotTriggerServiceAdvertisement[],
): Readonly<Record<string, NewTriggerDraft>> {
  const drafts: Record<string, NewTriggerDraft> = {};
  for (const service of services) {
    if (!installReady(service) || service.installKey === null) continue;
    if (service.descriptor.scopeKinds.length === 0) continue;
    drafts[serviceDraftKey(service.provider, service.installKey)] = {
      provider: service.provider,
      installKey: service.installKey,
      scopeKind: service.descriptor.scopeKinds[0],
      scopeKey: null,
      triggers: [],
    };
  }
  return drafts;
}

function connectedService(
  services: readonly BotTriggerServiceAdvertisement[],
  provider: string,
): BotTriggerServiceAdvertisement | undefined {
  return services.find(
    (service) => service.provider === provider && service.connected,
  );
}

/** Options that answered `not_connected` are not written, whatever the advertisement says. */
function servicesForWrites(
  services: readonly BotTriggerServiceAdvertisement[],
  closed: Readonly<Record<string, true>>,
): readonly BotTriggerServiceAdvertisement[] {
  return services.map((service) => {
    if (service.installKey === null || !service.connected) return service;
    const key = serviceDraftKey(service.provider, service.installKey);
    if (!Object.hasOwn(closed, key)) return service;
    return { ...service, connected: false };
  });
}

function rememberProviderClosed(
  current: Readonly<Record<string, true>>,
  key: string,
  closed: boolean,
): Readonly<Record<string, true>> {
  const has = Object.hasOwn(current, key);
  if (closed === has) return current;
  if (!closed) {
    const next = { ...current };
    delete next[key];
    return next;
  }
  return { ...current, [key]: true };
}

/** The card this new draft was opened on. A missing card is not a block. */
function openNewDraft(
  services: readonly BotTriggerServiceAdvertisement[],
  draft: NewTriggerDraft,
): boolean {
  if (draft.scopeKey === null) return false;
  return services.some(
    (service) =>
      service.connected &&
      service.provider === draft.provider &&
      service.installKey === draft.installKey,
  );
}

function saveIsReady(
  drafts: readonly ExistingBindingDraft[],
  owned: readonly ConnectorBindingRead[],
  newDrafts: Readonly<Record<string, NewTriggerDraft>>,
  services: readonly BotTriggerServiceAdvertisement[],
): boolean {
  let dirty = false;
  for (const draft of drafts) {
    const binding = owned.find((item) => item.id === draft.bindingId);
    if (binding === undefined || !bindingDirty(draft, binding)) continue;
    const service = connectedService(services, binding.provider);
    if (service === undefined) continue;
    if (
      !draft.removed &&
      !selectionComplete(draft.triggers, service.descriptor)
    ) {
      return false;
    }
    dirty = true;
  }
  for (const draft of Object.values(newDrafts)) {
    if (!openNewDraft(services, draft)) continue;
    const service = connectedService(services, draft.provider);
    if (
      service === undefined ||
      !selectionComplete(draft.triggers, service.descriptor)
    ) {
      return false;
    }
    dirty = true;
  }
  return dirty;
}

type SaveGate =
  | { readonly kind: "go"; readonly io: WriteIO }
  | { readonly kind: "refused" }
  | { readonly kind: "idle" };

function saveGate(input: SaveRun): SaveGate {
  const { viewer } = input;
  if (input.savingRef.current) return { kind: "idle" };
  if (!input.allowed || input.bot === null || input.phase !== "ready") {
    return { kind: "idle" };
  }
  if (!viewer.ready || viewer.userId === null || viewer.signIn === null) {
    return { kind: "idle" };
  }
  if (!isBotKey(input.bot) || !isIdentifier(viewer.userId)) {
    return { kind: "idle" };
  }
  const shown = shownDrafts(input.owned, input.touches, input.pruned);
  if (!saveIsReady(shown, input.owned, input.newDrafts, input.planned)) {
    return { kind: "idle" };
  }
  const origin = liveSignIn(viewer.client, viewer.signIn);
  if (origin === null) return { kind: "refused" };
  const capturedStamp = input.stamp;
  const capturedClient = input.client;
  const capturedGeneration = input.saveGenerationRef.current;
  const bindingsEpochKey = bindingsEpochKeyOf(
    viewer.client,
    viewer.signIn,
    input.bot,
  );
  return {
    kind: "go",
    io: {
      client: viewer.client,
      origin,
      scope: { client: viewer.client, signIn: viewer.signIn },
      bot: input.bot,
      userId: viewer.userId,
      queryClient: input.queryClient,
      bindingsEpochKey,
      bindingsEpoch: bindingsEpochValue(input.queryClient, bindingsEpochKey),
      setHeld: (action) => {
        input.setHeld((current) => {
          // A return to this sign-in is a newer save. This one must not retire it.
          if (
            input.saveGenerationRef.current !== capturedGeneration ||
            current.stamp !== capturedStamp ||
            current.client !== capturedClient
          ) {
            return current;
          }
          return typeof action === "function" ? action(current) : action;
        });
      },
      stamp: input.stamp,
    },
  };
}

function saveStillOwned(input: SaveRun, generation: number): boolean {
  const owner = input.saveOwnerRef.current;
  return (
    input.saveGenerationRef.current === generation &&
    owner.stamp === input.stamp &&
    owner.client === input.client
  );
}

async function runSave(input: SaveRun): Promise<BotTriggerSaveResult> {
  const generation = input.saveGenerationRef.current;
  const mine = (): boolean => saveStillOwned(input, generation);
  const gate = saveGate(input);
  if (!mine()) return "idle";
  if (gate.kind === "refused") {
    input.setSaveFailed(true);
    return "refused";
  }
  if (gate.kind !== "go") return "idle";
  const target = gate.io;
  const current = (): boolean => mine() && epochCurrent(target);
  // The write was captured while the read looked settled. It may no longer be.
  if (settledBindingList(target) === null) return "idle";
  input.savingRef.current = true;
  input.setSaving(true);
  try {
    const outcome = await writeDrafts({
      io: target,
      touches: input.touches,
      pruned: input.pruned,
      newDrafts: input.newDrafts,
      services: input.planned,
      now: input.now,
      newId: input.newId,
    });
    if (!current()) return outcome;
    if (outcome === "saved" || outcome === "partial") {
      input.setSaveFailed(false);
      await refreshBindings(target);
    } else if (outcome !== "idle") {
      input.setSaveFailed(true);
    }
    return outcome;
  } catch (error) {
    const outcome = stopOf(error);
    if (outcome !== "unavailable" && current()) {
      target.setHeld(markStaleConfirm);
      await refreshBotReads(target);
    }
    if (current()) input.setSaveFailed(true);
    return outcome;
  } finally {
    if (current()) {
      input.savingRef.current = false;
      input.setSaving(false);
    }
  }
}

function markStaleConfirm(current: Held): Held {
  if (current.staleConfirm) return current;
  return { ...current, staleConfirm: true };
}

/** The bindings read this write may send against. Null once it is not a settled list. */
function settledBindingList(
  io: WriteIO,
): readonly ConnectorBindingRead[] | null {
  const state = io.queryClient.getQueryState<readonly ConnectorBindingRead[]>(
    botConnectorQueryKeys.bindings(io.scope, io.bot),
  );
  if (state === undefined) return null;
  if (state.status !== "success" || state.fetchStatus !== "idle") return null;
  if (state.isInvalidated || state.data === undefined) return null;
  return state.data;
}

function refreshBindings(io: WriteIO): Promise<void> {
  return refreshBotConnectorReads(io.queryClient, {
    queryKey: botConnectorQueryKeys.bindings(io.scope, io.bot),
    exact: true,
  });
}

/** A stale or refused write rereads every connector query for this session. */
function refreshBotReads(io: WriteIO): Promise<void> {
  return refreshBotConnectorReads(
    io.queryClient,
    botConnectorReadsOf(io.scope, io.bot),
  );
}

function serviceConnectionKey(
  services: readonly BotTriggerServiceAdvertisement[],
): string {
  const rows = services.map((service) =>
    JSON.stringify([service.provider, service.connected, service.installKey]),
  );
  rows.sort();
  return rows.join("\n");
}

type PlannedCreate = {
  readonly key: string;
  readonly draft: NewTriggerDraft;
  readonly write: ConnectorBindingWrite;
};

type DraftWriteResult = "saved" | "partial" | "unavailable" | "idle";

async function writeDrafts(input: {
  readonly io: WriteIO;
  readonly touches: Readonly<Record<string, BindingTouch>>;
  readonly pruned: Readonly<Record<string, true>>;
  readonly newDrafts: Readonly<Record<string, NewTriggerDraft>>;
  readonly services: readonly BotTriggerServiceAdvertisement[];
  readonly now: () => string;
  readonly newId: () => string;
}): Promise<DraftWriteResult> {
  const listed = settledBindingList(input.io);
  if (listed === null) return "idle";
  const planned = planDraftWrites({
    drafts: shownDrafts(listed, input.touches, input.pruned),
    owned: listed,
    services: input.services,
  });
  if (planned === "unavailable") return "unavailable";
  const creates = planCreates(input);
  if (creates === "unavailable") return "unavailable";
  const removed = await sendRemovals(input.io, planned.removals);
  if (removed !== "saved") return removed;
  const updated = await sendUpdates(input.io, planned.updates);
  if (updated !== "saved") return updated;
  const created = await sendCreates(input.io, creates.creates);
  if (created !== "saved") return created;
  // The landed rows are already retired. A closed provider's edit stays put.
  if (planned.heldBack || creates.heldBack) return "partial";
  return "saved";
}

function planDraftWrites(input: {
  readonly drafts: readonly ExistingBindingDraft[];
  readonly owned: readonly ConnectorBindingRead[];
  readonly services: readonly BotTriggerServiceAdvertisement[];
}):
  | {
      readonly removals: readonly ExistingBindingDraft[];
      readonly updates: readonly ConnectorBindingWrite[];
      readonly heldBack: boolean;
    }
  | "unavailable" {
  const removals: ExistingBindingDraft[] = [];
  const updates: ConnectorBindingWrite[] = [];
  let heldBack = false;
  for (const draft of input.drafts) {
    const binding = input.owned.find((item) => item.id === draft.bindingId);
    if (binding === undefined || !bindingDirty(draft, binding)) continue;
    if (connectedService(input.services, binding.provider) === undefined) {
      heldBack = true;
      continue;
    }
    if (draft.removed) {
      removals.push(draft);
      continue;
    }
    const write = bindingWrite(binding, draft.scopeKey, draft.triggers);
    if (write === null) return "unavailable";
    updates.push(write);
  }
  return { removals, updates, heldBack };
}

function planCreates(input: {
  readonly io: WriteIO;
  readonly newDrafts: Readonly<Record<string, NewTriggerDraft>>;
  readonly services: readonly BotTriggerServiceAdvertisement[];
  readonly now: () => string;
  readonly newId: () => string;
}):
  | {
      readonly creates: readonly PlannedCreate[];
      readonly heldBack: boolean;
    }
  | "unavailable" {
  const creates: PlannedCreate[] = [];
  let heldBack = false;
  for (const [key, draft] of Object.entries(input.newDrafts)) {
    if (draft.scopeKey === null) continue;
    if (!openNewDraft(input.services, draft)) {
      heldBack = true;
      continue;
    }
    const write = createBindingWrite({
      id: input.newId(),
      bot: input.io.bot,
      viewerUserId: input.io.userId,
      provider: draft.provider,
      installKey: draft.installKey,
      scopeKey: draft.scopeKey,
      triggers: draft.triggers,
      now: input.now(),
    });
    if (write === null) return "unavailable";
    creates.push({ key, draft, write });
  }
  return { creates, heldBack };
}

async function sendRemovals(
  io: WriteIO,
  removals: readonly ExistingBindingDraft[],
): Promise<DraftWriteResult> {
  for (const draft of removals) {
    if (settledBindingList(io) === null) return "idle";
    const listed = listedBinding(io, draft.bindingId);
    if (listed === "absent") {
      io.setHeld(retireTouch(draft.bindingId));
      continue;
    }
    if (listed !== "present") continue;
    const seenUpdatedAt = bindingsSeenUpdatedAt(io);
    await sendBotConnectorCall(
      io.client,
      {
        op: "bindings.remove",
        query: { ...io.bot, bindingId: draft.bindingId },
      },
      io.origin,
    );
    holdBindings(io, seenUpdatedAt, (list) =>
      list.filter((row) => row.id !== draft.bindingId),
    );
    io.setHeld(retireTouch(draft.bindingId));
  }
  return "saved";
}

async function sendUpdates(
  io: WriteIO,
  updates: readonly ConnectorBindingWrite[],
): Promise<DraftWriteResult> {
  for (const binding of updates) {
    if (settledBindingList(io) === null) return "idle";
    const seenUpdatedAt = bindingsSeenUpdatedAt(io);
    const answer = await sendBotConnectorCall(
      io.client,
      { op: "bindings.update", binding },
      io.origin,
    );
    holdBindings(io, seenUpdatedAt, (list) =>
      list.map((row) => (row.id === answer.binding.id ? answer.binding : row)),
    );
    io.setHeld(retireTouch(binding.id));
  }
  return "saved";
}

async function sendCreates(
  io: WriteIO,
  creates: readonly PlannedCreate[],
): Promise<DraftWriteResult> {
  for (const created of creates) {
    if (settledBindingList(io) === null) return "idle";
    const seenUpdatedAt = bindingsSeenUpdatedAt(io);
    const answer = await sendBotConnectorCall(
      io.client,
      { op: "bindings.create", binding: created.write },
      io.origin,
    );
    holdBindings(io, seenUpdatedAt, (list) => withAnswer(list, answer.binding));
    io.setHeld(retireNewDraft(io.stamp, created.key, created.draft));
  }
  return "saved";
}

function withAnswer(
  list: readonly ConnectorBindingRead[],
  binding: ConnectorBindingRead,
): readonly ConnectorBindingRead[] {
  if (!list.some((row) => row.id === binding.id)) return [...list, binding];
  return list.map((row) => (row.id === binding.id ? binding : row));
}

function listedBinding(
  io: WriteIO,
  bindingId: string,
): "present" | "absent" | "unknown" {
  const list = io.queryClient.getQueryData<readonly ConnectorBindingRead[]>(
    botConnectorQueryKeys.bindings(io.scope, io.bot),
  );
  if (list === undefined) return "unknown";
  return list.some((row) => row.id === bindingId) ? "present" : "absent";
}

/**
 * One epoch per bindings query. A response settles that query only while the
 * epoch it captured is still current, so a later save's cache survives it.
 */
const bindingsEpochs = new WeakMap<QueryClient, Map<string, number>>();

function bindingsEpochMap(queryClient: QueryClient): Map<string, number> {
  const existing = bindingsEpochs.get(queryClient);
  if (existing !== undefined) return existing;
  const created = new Map<string, number>();
  bindingsEpochs.set(queryClient, created);
  return created;
}

function bindingsEpochValue(queryClient: QueryClient, key: string): number {
  return bindingsEpochMap(queryClient).get(key) ?? 0;
}

function bumpBindingsEpoch(queryClient: QueryClient, key: string): void {
  const map = bindingsEpochMap(queryClient);
  map.set(key, (map.get(key) ?? 0) + 1);
}

function noteBindingsEpoch(input: {
  readonly queryClient: QueryClient;
  readonly previous: string | null;
  readonly next: string | null;
  readonly ownerChanged: boolean;
}): string | null {
  const { queryClient, previous, next, ownerChanged } = input;
  if (previous !== null && (ownerChanged || previous !== next)) {
    bumpBindingsEpoch(queryClient, previous);
  }
  if (next !== null && next !== previous) {
    bumpBindingsEpoch(queryClient, next);
  }
  return next;
}

function bindingsEpochKeyOf(
  client: BotConnectorSettingsClient,
  signIn: BotConnectorSignIn,
  bot: ConnectorBotKey,
): string {
  return hashAppQueryKey(
    botConnectorQueryKeys.bindings({ client, signIn }, bot),
  );
}

function bindingsEpochKeyFor(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey | null,
): string | null {
  if (viewer.signIn === null || bot === null || !isBotKey(bot)) return null;
  return bindingsEpochKeyOf(viewer.client, viewer.signIn, bot);
}

function epochCurrent(io: WriteIO): boolean {
  return (
    bindingsEpochValue(io.queryClient, io.bindingsEpochKey) === io.bindingsEpoch
  );
}

function bindingsSeenUpdatedAt(io: WriteIO): number {
  const state = io.queryClient.getQueryState(
    botConnectorQueryKeys.bindings(io.scope, io.bot),
  );
  if (state === undefined) return 0;
  return state.dataUpdatedAt;
}

function bindingsWriteCurrent(io: WriteIO, seenUpdatedAt: number): boolean {
  if (!epochCurrent(io)) return false;
  const state = io.queryClient.getQueryState(
    botConnectorQueryKeys.bindings(io.scope, io.bot),
  );
  return state !== undefined && state.dataUpdatedAt === seenUpdatedAt;
}

function holdBindings(
  io: WriteIO,
  seenUpdatedAt: number,
  change: (
    list: readonly ConnectorBindingRead[],
  ) => readonly ConnectorBindingRead[],
): void {
  if (!bindingsWriteCurrent(io, seenUpdatedAt)) return;
  io.queryClient.setQueryData<readonly ConnectorBindingRead[]>(
    botConnectorQueryKeys.bindings(io.scope, io.bot),
    (current) => {
      if (current === undefined || !bindingsWriteCurrent(io, seenUpdatedAt)) {
        return current;
      }
      return change(current);
    },
  );
}

function retireTouch(bindingId: string): (current: Held) => Held {
  return (current) => dropTouch(current, bindingId);
}

function retireNewDraft(
  stamp: string,
  key: string,
  sent: NewTriggerDraft,
): (current: Held) => Held {
  return (current) => {
    if (current.stamp !== stamp || !Object.hasOwn(current.newDrafts, key)) {
      return current;
    }
    const draft = current.newDrafts[key];
    if (!sameNewDraft(draft, sent)) return current;
    return {
      ...current,
      newDrafts: {
        ...current.newDrafts,
        [key]: { ...draft, scopeKey: null, triggers: [] },
      },
    };
  };
}

function sameNewDraft(left: NewTriggerDraft, right: NewTriggerDraft): boolean {
  return (
    left.provider === right.provider &&
    left.installKey === right.installKey &&
    left.scopeKind === right.scopeKind &&
    left.scopeKey === right.scopeKey &&
    sameTriggers(left.triggers, right.triggers)
  );
}
