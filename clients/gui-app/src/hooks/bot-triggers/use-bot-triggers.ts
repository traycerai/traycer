import {
  useCallback,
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
import { connectorMentionProviderSchema } from "@traycer/protocol/environment/connector-mentions";
import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";
import { eventsAfterReplacing } from "@traycer/protocol/environment/connector-trigger-replacement";
import type { ProposedStart } from "@/components/task-bots/bot-settings-dialog-store";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import {
  connectorBindingAllowRequestSchema,
  type ConnectorBindingDetails,
  type ConnectorBindingWrite,
  type ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  liveSignIn,
  type BotConnectorSettingsClient,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  BotConnectorSettingsError,
  botConnectorReadsOf,
  isBotConnectorOutage,
  refreshBotConnectorReads,
  sendBotConnectorCall,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useBotTriggerDescriptorsQuery } from "@/hooks/bot-connectors/use-bot-trigger-descriptors-query";
import {
  bindingsSnapshot,
  holdBindings,
  refreshBindings,
  refreshBotReads,
  sendPause,
  settledBindingList,
  withAnswer,
  type BindingsWrite,
} from "@/hooks/bot-triggers/bindings-cache";
import {
  useBotConnectorBindings,
  type BotBindingsList,
} from "@/hooks/bot-triggers/use-bot-connector-bindings";
import {
  sharedValues,
  shownDraft,
  withFiltersShared,
} from "@/hooks/bot-triggers/shared-trigger-filters";
import { chosenPlaces } from "@/hooks/bot-triggers/shared-trigger-places";
import { triggerServiceForm } from "@/hooks/bot-triggers/trigger-form-services";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
  isGitlabProjectCount,
  isGitlabProjectRead,
} from "@/lib/query-keys";
import {
  ALL_SCOPE,
  advertisementsFromDescriptors,
  bindingBelongsToCard,
  bindingDirty,
  contentDirty,
  canPauseBinding,
  bindingWrite,
  createBindingWrite,
  draftFromBinding,
  installReady,
  isBotKey,
  isIdentifier,
  retouch,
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
  readonly scopeKey: string | null;
  readonly triggers: readonly TriggerDraft[];
  /** The events it opened with, of those the service offers. */
  readonly start: readonly TriggerDraft[];
  /** What a bot proposed, which its save allows. */
  readonly proposed?: ProposedStart;
};

/** The service "Add by hand" opened. A null install matches whichever one Connect brings. */
export type PickedTriggerService = {
  readonly provider: ConnectorProviderId;
  readonly installKey: string | null;
};

type ProposedTriggerService = PickedTriggerService & {
  readonly installKey: string;
};

/** "Add by hand": closed, listing the services, or open on one of them. */
export type AddingTrigger = null | "choose" | PickedTriggerService;

/** The one form that is open, on a service that can take its trigger. */
export type OpenTriggerForm = {
  readonly serviceKey: string;
} & (
  | { readonly kind: "new"; readonly draft: NewTriggerDraft }
  | {
      readonly kind: "edit";
      readonly binding: ConnectorBindingDetails;
      readonly draft: ExistingBindingDraft;
    }
);

export type BotTriggerSaveResult =
  | "saved"
  /** A write landed while another edit was unavailable. */
  | "partial"
  | "stale"
  | "refused"
  | "unavailable"
  | "idle";

/** One field's write in the Edit bot window; answers whether it landed. */
export type BotSettingsFieldWrite = {
  readonly field: string;
  readonly write: () => Promise<boolean>;
};

const TRIGGERS_FIELD = "Triggers";

export type BotTriggersController = {
  readonly phase: "closed" | "loading" | "ready";
  /** Whether the drawn sign-in may edit the current read. */
  readonly canEdit: boolean;
  readonly supportsPause: boolean;
  readonly adding: AddingTrigger;
  /** Closes the open form, dropping what it holds. */
  readonly setAdding: (adding: AddingTrigger) => void;
  /** Opens a new trigger's form on what a bot proposed. */
  readonly editProposed: (
    picked: ProposedTriggerService,
    proposed: ProposedStart,
  ) => void;
  /** Opens a stored trigger's form in place of any other; null closes it. */
  readonly setEditing: (bindingId: string | null) => void;
  readonly form: OpenTriggerForm | null;
  readonly services: readonly BotTriggerServiceAdvertisement[];
  readonly bindings: readonly ConnectorBindingDetails[];
  readonly drafts: readonly ExistingBindingDraft[];
  readonly newDrafts: Readonly<Record<string, NewTriggerDraft>>;
  readonly saving: boolean;
  readonly webhookPending: boolean;
  readonly setWebhookAwaitingDisplay: (waiting: boolean) => void;
  /** An edit has not been sent, whether or not it can be yet. */
  readonly held: boolean;
  readonly canSave: boolean;
  /**
   * Webhook issuance has not finished, or an edit is incomplete or waiting on
   * a read.
   */
  readonly saveBlocked: boolean;
  readonly discardUnavailableEdits: (() => void) | null;
  readonly saveFailed: boolean;
  readonly loadFailed: boolean;
  readonly loadFetching: boolean;
  readonly retryLoad: () => void;
  readonly writes: readonly BotSettingsFieldWrite[];
  readonly setNewScopeKey: (serviceKey: string, scopeKey: string) => void;
  readonly setNewTriggers: (
    serviceKey: string,
    triggers: readonly TriggerDraft[],
  ) => void;
  readonly setExisting: (draft: ExistingBindingDraft) => void;
  /**
   * Saves the trigger a new form starts with, without opening the form. It
   * opens where that trigger can't be saved, or is there already.
   */
  readonly addAtOnce: (picked: PickedTriggerService) => Promise<void>;
  /**
   * Records that `serviceKey`'s options read answered `not_connected`, or
   * cleared that. Write planning treats the card as disconnected.
   */
  readonly setProviderClosed: (serviceKey: string, closed: boolean) => void;
  readonly setScopeUnavailable: (
    serviceKey: string,
    unavailable: boolean,
  ) => void;
  readonly save: () => Promise<BotTriggerSaveResult>;
};

export function serviceDraftKey(provider: string, installKey: string): string {
  return `${provider}\u0000${installKey}`;
}

type HeldTouch = BindingTouch &
  Pick<ConnectorBindingDetails, "provider" | "installKey">;

type Held = {
  readonly adding: AddingTrigger;
  /** The stored trigger whose form is open. */
  readonly editing: string | null;
  readonly stamp: string;
  readonly client: BotConnectorSettingsClient;
  readonly touches: Readonly<Record<string, HeldTouch>>;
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
  readonly owned: readonly ConnectorBindingDetails[];
};

function stopOf(error: unknown): "stale" | "refused" | "unavailable" {
  if (!(error instanceof BotConnectorSettingsError)) return "unavailable";
  if (error.failure.kind === "stale") return "stale";
  if (error.failure.kind === "unavailable") return "unavailable";
  return "refused";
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
  /**
   * What is offered while the server's descriptors have not answered, or
   * when it refuses them. Production passes none: the descriptors drive.
   */
  readonly services: readonly BotTriggerServiceAdvertisement[];
  readonly now: () => string;
  readonly newId: () => string;
  /** Defaults to true so a caller that is not the settings dialog can edit. */
  readonly canEdit?: boolean;
  /** Closes every form and drops every held edit but a trigger's removal. */
  readonly removalsOnly: boolean;
}): BotTriggersController {
  const { bot, services, now, newId } = input;
  const viewer = useBotConnectorViewer();
  const allowed = mayEdit(input.canEdit ?? true, viewer);
  const queryClient = useQueryClient();
  const keyed = bot !== null && isBotKey(bot);
  const queryBot = bot ?? UNKEYED_BOT;
  const descriptors = useBotTriggerDescriptorsQuery(queryBot, keyed);
  const webhookPending =
    useIsMutatingOf({
      mutationKey: botConnectorMutationKeys.webhookWrites(viewer, queryBot),
    }) > 0;
  const [webhookAwaitingDisplay, setWebhookAwaitingDisplay] = useState(false);
  const offered = offeredTriggerServices(services, descriptors);
  useConnectionRefresh(offered.services, bot, viewer, queryClient);
  const bindingsQuery = useBotConnectorBindings(bot);
  const read = triggerRead({
    bot,
    viewerReady: viewer.ready,
    services: offered.services,
    descriptorOutage: offered.outage,
    descriptorFetching: offered.fetching,
    bindings: bindingsQuery,
  });
  const settled = bindingsSettled(
    bindingsQuery.isSuccess,
    bindingsQuery.isFetching,
    bindingReadInvalidated(queryClient, viewer, bot),
  );
  const [closed, setClosed] = useState<Readonly<Record<string, true>>>({});
  const [scopeUnavailable, setScopeUnavailableState] = useState<
    Readonly<Record<string, true>>
  >({});
  const setProviderClosed = useCallback((key: string, next: boolean) => {
    setClosed((current) => rememberProviderClosed(current, key, next));
  }, []);
  const setScopeUnavailable = useCallback((key: string, next: boolean) => {
    setScopeUnavailableState((current) =>
      rememberProviderClosed(current, key, next),
    );
  }, []);
  const planned = servicesForWrites(read.visible, closed);
  const currentServices = useRef(planned);
  useLayoutEffect(() => {
    currentServices.current = allowed ? planned : [];
  }, [allowed, planned]);
  const stamp = heldStamp(bot, viewer);
  const [held, setHeld] = useState<Held>(() => emptyHeld(stamp, viewer.client));
  const [saveFailed, setSaveFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const saveOwnerRef = useRef({ stamp, client: viewer.client });
  const saveGenerationRef = useRef(0);
  const seenSaveOwnerRef = useRef({ stamp, client: viewer.client });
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
    if (seen.stamp === stamp && seen.client === viewer.client) return;
    seenSaveOwnerRef.current = { stamp, client: viewer.client };
    savingRef.current = false;
    saveGenerationRef.current += 1;
  });
  const reconciled = reconcileHeld(held, read, {
    stamp,
    client: viewer.client,
    settled,
    descriptorsFetching: descriptors.isFetching,
    planned,
  });
  const draft = input.removalsOnly ? onlyRemovals(reconciled) : reconciled;
  if (draft !== held) setHeld(draft);
  const shown = shownDrafts(read.owned, draft.touches, draft.pruned);
  const open = openDrafts(draft);
  const ready = read.phase === "ready" && settled;
  // A complete catalogue can retire the last ordinary card. Held edits
  // still need a way out even when there is no longer a service to draw.
  const discardUnavailableEdits = unavailableRecovery({
    settled,
    descriptors,
    read,
    draft,
    planned,
    setHeld,
  });
  const form = openForm(draft, read, planned, shown);
  const { canSave, saveBlocked, unsaved } = sectionSaveState({
    allowed,
    ready,
    saving,
    webhookPending,
    webhookAwaitingDisplay,
    owned: read.owned,
    touches: draft.touches,
    newDrafts: open,
    shown,
    planned,
    scopeUnavailable,
    placesHoldSave: placesHoldSave(form, scopeUnavailable),
  });
  const update = (change: (current: Held) => Held): void => {
    setHeld((current) => change(ownsHeld(current, stamp, viewer.client)));
  };
  const send = (
    touches: Held["touches"],
    newDrafts: Held["newDrafts"],
    rereadsLost: boolean,
  ): Promise<BotTriggerSaveResult> =>
    runSave({
      rereadsLost,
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
      touches,
      pruned: draft.pruned,
      newDrafts,
      planned,
      phase: read.phase,
      currentServices,
      now,
      newId,
    });
  const save = async (): Promise<BotTriggerSaveResult> => {
    const result = await send(draft.touches, open, false);
    void rereadGitlabProjects(queryClient, draft.touches, open);
    return result;
  };
  /** Whether the bot has it now. The server can make it and its answer be lost. */
  const makeAtOnce = async (
    key: string,
    start: NewTriggerDraft,
  ): Promise<boolean> => {
    if ((await send({}, { [key]: start }, true)) === "saved") return true;
    const made = hasSameTrigger(
      listedBindings(queryClient, viewer, bot),
      start,
    );
    if (made) setSaveFailed(false);
    return made;
  };
  const addAtOnce = async (picked: PickedTriggerService): Promise<void> => {
    if (savingRef.current) return;
    setSaveFailed(false);
    const start = Object.entries(draft.newDrafts).find(
      ([, { provider, installKey }]) =>
        provider === picked.provider && installKey === picked.installKey,
    );
    const landed =
      start !== undefined &&
      !hasSameTrigger(read.owned, start[1]) &&
      (await makeAtOnce(...start));
    setHeld((current) =>
      current.stamp === stamp && current.client === viewer.client
        ? { ...withoutForms(current), adding: landed ? null : picked }
        : current,
    );
  };
  const reopen = (change: (closed: Held) => Held): void => {
    setSaveFailed(false);
    setHeld((current) =>
      current.stamp === stamp && current.client === viewer.client
        ? change(withoutForms(current))
        : current,
    );
  };

  return {
    phase: read.phase,
    canEdit:
      allowed && (read.phase === "ready" || discardUnavailableEdits !== null),
    supportsPause: bindingsQuery.data?.supportsPause === true,
    adding: openedOn(draft.adding, read.visible),
    setAdding: (adding) => reopen((closed) => ({ ...closed, adding })),
    editProposed: (picked, proposed) => {
      const triggers = withFiltersShared(picked.provider, proposed.triggers);
      reopen((closed) => ({
        ...closed,
        adding: picked,
        newDrafts: {
          ...closed.newDrafts,
          [serviceDraftKey(picked.provider, picked.installKey)]: {
            ...picked,
            scopeKey: proposed.scopeKey,
            triggers,
            start: triggers,
            proposed,
          },
        },
      }));
    },
    setEditing: (editing) =>
      reopen((closed) => withSharedForm({ ...closed, editing }, read.owned)),
    addAtOnce,
    form,
    services: read.visible,
    bindings: read.owned,
    drafts: shown,
    newDrafts: read.phase === "ready" ? draft.newDrafts : {},
    saving,
    webhookPending,
    setWebhookAwaitingDisplay,
    held: holdsEdit(draft.touches, open, read.owned),
    canSave,
    saveBlocked,
    discardUnavailableEdits,
    saveFailed,
    loadFailed: read.loadFailed,
    loadFetching: read.loadFetching,
    retryLoad: () => {
      void bindingsQuery.refetch();
      if (keyed) void descriptors.refetch();
    },
    writes: unsaved
      ? [
          {
            field: TRIGGERS_FIELD,
            write: async () => (await save()) === "saved",
          },
        ]
      : [],
    setNewScopeKey: (serviceKey, scopeKey) => {
      update((current) => {
        const newDrafts = withNewScopeKey(
          current.newDrafts,
          serviceKey,
          scopeKey,
        );
        return newDrafts === current.newDrafts
          ? current
          : { ...current, newDrafts };
      });
    },
    setNewTriggers: (serviceKey, triggers) => {
      update((current) => {
        return {
          ...current,
          newDrafts: withNewTriggers(current.newDrafts, serviceKey, triggers),
        };
      });
    },
    setExisting: (next) => {
      update((current) => withExistingTouch(current, read.owned, next));
    },
    setProviderClosed,
    setScopeUnavailable,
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

function listedBindings(
  queryClient: QueryClient,
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey | null,
): readonly ConnectorBindingDetails[] {
  if (bot === null || !isBotKey(bot)) return [];
  const list = queryClient.getQueryData<BotBindingsList>(
    botConnectorQueryKeys.bindings(viewer, bot),
  );
  return list?.bindings ?? [];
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
  /** Reads the triggers again when nobody can say whether the write landed. */
  readonly rereadsLost: boolean;
  readonly currentServices: {
    readonly current: readonly BotTriggerServiceAdvertisement[];
  };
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
  readonly owned: readonly ConnectorBindingDetails[];
  readonly touches: Readonly<Record<string, BindingTouch>>;
  readonly pruned: Readonly<Record<string, true>>;
  readonly newDrafts: Readonly<Record<string, NewTriggerDraft>>;
  readonly planned: readonly BotTriggerServiceAdvertisement[];
  readonly phase: BotTriggersController["phase"];
  readonly now: () => string;
  readonly newId: () => string;
};

type WriteIO = BindingsWrite & {
  readonly currentServices: SaveRun["currentServices"];
  readonly userId: string;
  readonly setHeld: Dispatch<SetStateAction<Held>>;
  readonly stamp: string;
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
    pruned: {},
    staleConfirm: false,
    newDrafts: {},
    adding: null,
    editing: null,
  };
}

/** The same draft when no form is open, so a render settles on it. */
function withoutForms(held: Held): Held {
  if (held.adding === null && held.editing === null) return held;
  const key = openDraftKey(held);
  const closed: Held = {
    ...held,
    newDrafts: key === null ? held.newDrafts : withoutId(held.newDrafts, key),
    adding: null,
    editing: null,
  };
  if (held.editing === null) return closed;
  const touch = touchAt(held.touches, held.editing);
  if (touch === null || touch.removed) return closed;
  // Pausing is pressed in the list, so closing the form leaves it.
  return touch.paused === null
    ? dropTouch(closed, held.editing)
    : {
        ...closed,
        touches: {
          ...held.touches,
          [held.editing]: {
            ...held.touches[held.editing],
            removed: false,
            paused: touch.paused,
            scopeKey: null,
            kindsOn: [],
            kindsOff: [],
            parameters: {},
          },
        },
      };
}

/** The draft of the form "Add by hand" opened, when its account is known. */
function openDraftKey({ adding, newDrafts }: Held): string | null {
  if (adding === null || adding === "choose") return null;
  if (adding.installKey !== null) {
    const key = serviceDraftKey(adding.provider, adding.installKey);
    return Object.hasOwn(newDrafts, key) ? key : null;
  }
  const keys = Object.keys(newDrafts).filter(
    (key) => newDrafts[key].provider === adding.provider,
  );
  return keys.length === 1 ? keys[0] : null;
}

/** Only the open form's draft is a trigger someone is making. */
function openDrafts(held: Held): Readonly<Record<string, NewTriggerDraft>> {
  const key = openDraftKey(held);
  return key === null ? {} : { [key]: held.newDrafts[key] };
}

/**
 * A form is drawn only while its service can take what it saves. Until then
 * the list stands, and what the form holds waits.
 */
function openForm(
  held: Held,
  read: TriggerRead,
  planned: readonly BotTriggerServiceAdvertisement[],
  shown: readonly ExistingBindingDraft[],
): OpenTriggerForm | null {
  if (read.phase !== "ready") return null;
  if (held.editing !== null) {
    const binding = read.owned.find((row) => row.id === held.editing);
    const draft = shown.find((row) => row.bindingId === held.editing);
    if (binding === undefined || draft === undefined || draft.removed)
      return null;
    const service = connectedService(planned, binding);
    if (service === undefined || service.installKey === null) return null;
    const serviceKey = serviceDraftKey(service.provider, service.installKey);
    return { kind: "edit", serviceKey, binding, draft };
  }
  const key = openDraftKey(held);
  if (key === null) return null;
  const draft = held.newDrafts[key];
  return newDraftService(planned, draft) === undefined
    ? null
    : { kind: "new", serviceKey: key, draft };
}

/** The same draft when it holds nothing else, so a render settles on it. */
function onlyRemovals(held: Held): Held {
  const closed = withoutForms(held);
  const touches = Object.entries(closed.touches);
  const removals = touches.filter(([, touch]) => touch.removed);
  return removals.length === touches.length
    ? closed
    : { ...closed, touches: Object.fromEntries(removals) };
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
 * A new draft is cleared only once a settled read no longer shows
 * its card. A pending or failed read leaves it.
 */
function reconcileHeld(
  held: Held,
  read: TriggerRead,
  context: {
    readonly stamp: string;
    readonly client: BotConnectorSettingsClient;
    readonly settled: boolean;
    readonly descriptorsFetching: boolean;
    readonly planned: readonly BotTriggerServiceAdvertisement[];
  },
): Held {
  const owned = ownsHeld(held, context.stamp, context.client);
  const settled = context.settled && !context.descriptorsFetching;
  const stopped = owned.staleConfirm && settled && read.phase === "ready";
  const drafts = settleNewDrafts(
    owned.newDrafts,
    read.visible,
    read.phase,
    settled,
  );
  const newDrafts = stopped ? replacingAsRead(drafts, read.owned) : drafts;
  const confirmed = stopped
    ? pruneConfirmed(owned, read.owned, context.planned)
    : owned;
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

/**
 * An outage leaves the last advertisement in place for this bot and session.
 * A refusal or a missing route falls back to the caller's services, which
 * are empty in the settings dialog.
 */
function offeredTriggerServices(
  injected: readonly BotTriggerServiceAdvertisement[],
  descriptors: UseQueryResult<ConnectorTriggerDescriptors>,
): {
  readonly services: readonly BotTriggerServiceAdvertisement[];
  readonly outage: boolean;
  readonly fetching: boolean;
} {
  const outage = descriptors.isError && isBotConnectorOutage(descriptors.error);
  if (!descriptors.isSuccess && !outage) {
    return { services: injected, outage: false, fetching: false };
  }
  return {
    services:
      descriptors.data === undefined
        ? []
        : advertisementsFromDescriptors(descriptors.data.providers),
    outage,
    fetching: outage && descriptors.isFetching,
  };
}

function triggerRead(input: {
  readonly bot: ConnectorBotKey | null;
  readonly viewerReady: boolean;
  readonly services: readonly BotTriggerServiceAdvertisement[];
  readonly descriptorOutage: boolean;
  readonly descriptorFetching: boolean;
  readonly bindings: UseQueryResult<BotBindingsList>;
}): TriggerRead {
  if (!input.viewerReady || input.bot === null || !isBotKey(input.bot)) {
    return idleRead();
  }
  // Triggers reports a bindings outage only when a card is advertised.
  const visible = visibleTriggerServices(input.services);
  if (!input.descriptorOutage && visible.length === 0) return idleRead();
  const { bindings } = input;
  if (input.descriptorOutage || bindings.isError) {
    const refused = bindings.isError && !isBotConnectorOutage(bindings.error);
    const loadFailed = input.descriptorOutage || !refused;
    return {
      ...idleRead(),
      // Keep only this opening's read-only webhook through a failed refresh.
      // A bindings refusal overrides a simultaneous descriptor outage.
      visible:
        !refused && bindings.data !== undefined
          ? visible.filter((service) => service.provider === "webhook")
          : [],
      loadFailed,
      loadFetching:
        loadFailed && (input.descriptorFetching || bindings.isFetching),
    };
  }
  if (bindings.isPending) return { ...idleRead(), phase: "loading" };
  return {
    phase: "ready",
    loadFailed: false,
    loadFetching: false,
    visible,
    owned: ownedBindings(bindings.data.bindings, visible),
  };
}

function ownedBindings(
  data: readonly ConnectorBindingDetails[],
  visible: readonly BotTriggerServiceAdvertisement[],
): readonly ConnectorBindingDetails[] {
  return data.filter((binding) =>
    visible.some(
      (service) =>
        bindingBelongsToCard(binding, service) &&
        (showsStoredTriggers(service) ||
          (service.provider === "webhook" &&
            service.installKey === binding.installKey)),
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
    if (newDraftService(services, draft) !== undefined) continue;
    next = next ?? { ...filled };
    delete next[key];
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

/** An absent row confirms deletion only while its own card is connected. */
function pruneConfirmed(
  held: Held,
  owned: readonly ConnectorBindingDetails[],
  services: readonly BotTriggerServiceAdvertisement[],
): Held {
  const touches: Record<string, HeldTouch> = { ...held.touches };
  const pruned: Record<string, true> = { ...held.pruned };
  for (const [id, touch] of Object.entries(held.touches)) {
    if (owned.some((binding) => binding.id === id)) continue;
    if (connectedService(services, touch) === undefined) continue;
    delete touches[id];
    pruned[id] = true;
  }
  return { ...held, touches, pruned, staleConfirm: false };
}

/**
 * After a refused save, the open form of a proposal that takes a trigger's
 * place is about that trigger as it is now. An event it got meanwhile joins
 * the form, so that the next save drops nothing the form didn't show.
 */
function replacingAsRead(
  drafts: Readonly<Record<string, NewTriggerDraft>>,
  owned: readonly ConnectorBindingDetails[],
): Readonly<Record<string, NewTriggerDraft>> {
  return Object.fromEntries(
    Object.entries(drafts).map(([key, draft]) => {
      const { provider, proposed, start, triggers } = draft;
      const replaces = proposed?.proposal.replaces;
      if (proposed === undefined || replaces === undefined) return [key, draft];
      const old = owned.find(({ id }) => id === replaces.bindingId);
      const shown = new Set(
        [...start, ...triggers].map((trigger) => trigger.kind),
      );
      const [asked] = proposed.triggers;
      const gained =
        old === undefined
          ? []
          : eventsAfterReplacing(old, { provider, triggers: [asked] }).filter(
              ({ kind }) => !shown.has(kind),
            );
      return [
        key,
        {
          ...draft,
          triggers: withFiltersShared(provider, [
            ...triggers,
            ...gained.map(({ kind }) => ({
              kind,
              parameters: (triggers.at(0) ?? asked).parameters,
            })),
          ]),
          proposed: {
            ...proposed,
            proposal: {
              ...proposed.proposal,
              replaces: old && { bindingId: old.id, updatedAt: old.updatedAt },
            },
          },
        },
      ];
    }),
  );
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
  owned: readonly ConnectorBindingDetails[],
  touches: Readonly<Record<string, BindingTouch>>,
  pruned: Readonly<Record<string, true>>,
): readonly ExistingBindingDraft[] {
  return owned.map((binding) =>
    shownDraft(binding, activeTouch(touches, pruned, binding.id)),
  );
}

/** A disconnect can hide a touched binding without confirming its deletion. */
function hasUnlistedTouch(
  touches: Readonly<Record<string, BindingTouch>>,
  bindings: readonly ConnectorBindingDetails[],
): boolean {
  return Object.keys(touches).some(
    (id) => !bindings.some((binding) => binding.id === id),
  );
}

function sectionSaveState(input: {
  readonly allowed: boolean;
  readonly ready: boolean;
  readonly saving: boolean;
  readonly webhookPending: boolean;
  readonly webhookAwaitingDisplay: boolean;
  readonly owned: readonly ConnectorBindingDetails[];
  readonly touches: Held["touches"];
  /** The open form's draft alone. */
  readonly newDrafts: Held["newDrafts"];
  readonly shown: readonly ExistingBindingDraft[];
  readonly planned: readonly BotTriggerServiceAdvertisement[];
  readonly scopeUnavailable: Readonly<Record<string, true>>;
  /** Whether the places of the stored trigger being edited hold Save. */
  readonly placesHoldSave: boolean;
}): Pick<BotTriggersController, "canSave" | "saveBlocked"> & {
  /** Whether Save would send something a person set, not only what was laid. */
  readonly unsaved: boolean;
} {
  const { ready, owned, touches, newDrafts, shown, planned } = input;
  if (input.webhookPending || input.webhookAwaitingDisplay) {
    return { canSave: false, saveBlocked: true, unsaved: false };
  }
  const scopeRetryBlocking =
    input.placesHoldSave ||
    Object.entries(newDrafts).some(
      ([key, draft]) =>
        Object.hasOwn(input.scopeUnavailable, key) && hasNewDraftEdit(draft),
    );
  const edited = holdsEdit(touches, newDrafts, ready ? owned : []);
  if (
    !scopeRetryBlocking &&
    input.allowed &&
    ready &&
    saveIsReady(shown, owned, newDrafts, planned)
  ) {
    const canSave = !input.saving;
    return { canSave, saveBlocked: false, unsaved: canSave && edited };
  }
  return { canSave: false, saveBlocked: edited, unsaved: false };
}

/**
 * A person picks several places by name, so the list has to be read, and a
 * trigger holds only so many.
 */
function placesHoldSave(
  form: OpenTriggerForm | null,
  scopeUnavailable: Readonly<Record<string, true>>,
): boolean {
  if (form?.kind !== "edit") return false;
  const { shared } = triggerServiceForm(form.binding.provider);
  if (shared === undefined) return false;
  const { scopeKey, triggers } = form.draft;
  const places = chosenPlaces(shared, scopeKey, sharedValues(shared, triggers));
  return (
    Object.hasOwn(scopeUnavailable, form.serviceKey) ||
    (places !== null && places.length > shared.places.most)
  );
}

/** A row that is not listed may still take its edit, so the edit counts. */
function holdsEdit(
  touches: Held["touches"],
  newDrafts: Held["newDrafts"],
  listed: readonly ConnectorBindingDetails[],
): boolean {
  return (
    Object.values(newDrafts).some(newDraftChanged) ||
    Object.entries(touches).some(([id, touch]) => {
      const binding = listed.find((row) => row.id === id);
      return (
        binding === undefined ||
        bindingDirty(shownDraft(binding, touch), binding)
      );
    })
  );
}

function unavailableRecovery(input: {
  settled: boolean;
  descriptors: UseQueryResult<ConnectorTriggerDescriptors>;
  read: TriggerRead;
  draft: Held;
  planned: readonly BotTriggerServiceAdvertisement[];
  setHeld: Dispatch<SetStateAction<Held>>;
}) {
  const { settled, descriptors, read, draft, planned, setHeld } = input;
  if (!settled || descriptors.fetchStatus !== "idle") return null;
  if (read.phase !== "ready" && !descriptors.isSuccess) return null;
  return discardUnavailableAction(draft, read.owned, planned, setHeld);
}

/**
 * A missing row may still exist on a disconnected account. Only discard
 * the unavailable edits the user saw, leaving editable drafts intact.
 */
function discardUnavailableAction(
  held: Held,
  owned: readonly ConnectorBindingDetails[],
  services: readonly BotTriggerServiceAdvertisement[],
  setHeld: Dispatch<SetStateAction<Held>>,
): (() => void) | null {
  const bindingIds = Object.keys(held.touches).filter((id) => {
    const binding = owned.find((row) => row.id === id);
    if (binding === undefined) return true;
    const service = connectedService(services, binding);
    const touch = held.touches[id];
    return (
      (service === undefined ||
        (touch.removed && unsafeRemoval(binding, service))) &&
      bindingDirty(shownDraft(binding, touch), binding)
    );
  });
  const open = openDrafts(held);
  const draftKeys = Object.keys(open).filter(
    (key) =>
      newDraftChanged(open[key]) &&
      newDraftService(services, open[key]) === undefined,
  );
  if (bindingIds.length === 0 && draftKeys.length === 0) return null;
  return () => {
    setHeld((current) => {
      if (current !== held) return current;
      const touches = { ...current.touches };
      const newDrafts = { ...current.newDrafts };
      for (const id of bindingIds) delete touches[id];
      for (const key of draftKeys) delete newDrafts[key];
      return {
        ...current,
        touches,
        newDrafts,
        adding: draftKeys.length > 0 ? null : current.adding,
        editing:
          current.editing !== null && bindingIds.includes(current.editing)
            ? null
            : current.editing,
      };
    });
  };
}

function draftAt(
  drafts: Readonly<Record<string, NewTriggerDraft>>,
  key: string,
): NewTriggerDraft | null {
  if (!Object.hasOwn(drafts, key)) return null;
  return drafts[key];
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
  owned: readonly ConnectorBindingDetails[],
  next: ExistingBindingDraft,
): Held {
  const binding = owned.find((item) => item.id === next.bindingId);
  if (binding === undefined) return current;
  const shown = shownDraft(
    binding,
    activeTouch(current.touches, current.pruned, next.bindingId),
  );
  if (
    !next.removed &&
    !shown.removed &&
    shown.paused === next.paused &&
    shown.scopeKey === next.scopeKey &&
    sameTriggers(shown.triggers, next.triggers)
  ) {
    return current;
  }
  const baseline = draftFromBinding(binding);
  // An event ticked again takes the form's filters, not the ones it had.
  const touch =
    triggerServiceForm(binding.provider).shared === undefined
      ? touchFromEdit(baseline, shown, next)
      : retouch(baseline, next);
  if (touch === null) return dropTouch(current, next.bindingId);
  const { id, provider, installKey } = binding;
  return {
    ...current,
    touches: { ...current.touches, [id]: { ...touch, provider, installKey } },
    pruned: withoutId(current.pruned, id),
  };
}

/** A form that shows filters once opens with what all the events will store. */
function withSharedForm(
  held: Held,
  owned: readonly ConnectorBindingDetails[],
): Held {
  const binding = owned.find((row) => row.id === held.editing);
  if (binding === undefined) return held;
  const shown = shownDraft(
    binding,
    activeTouch(held.touches, held.pruned, binding.id),
  );
  return withExistingTouch(held, owned, {
    ...shown,
    triggers: withFiltersShared(binding.provider, shown.triggers),
  });
}

function dropTouch(current: Held, bindingId: string): Held {
  const touches = withoutId(current.touches, bindingId);
  return touches === current.touches ? current : { ...current, touches };
}

function initialNewDrafts(
  services: readonly BotTriggerServiceAdvertisement[],
): Readonly<Record<string, NewTriggerDraft>> {
  const drafts: Record<string, NewTriggerDraft> = {};
  for (const service of services) {
    if (!installReady(service) || service.installKey === null) continue;
    if (service.descriptor.scopeKinds.length === 0) continue;
    const start = triggerServiceForm(service.provider).start.filter(
      ({ kind }) =>
        service.descriptor.triggers.some((def) => def.kind === kind),
    );
    drafts[serviceDraftKey(service.provider, service.installKey)] = {
      provider: service.provider,
      installKey: service.installKey,
      scopeKey: service.descriptor.scopeKinds.includes(ALL_SCOPE)
        ? ALL_SCOPE
        : null,
      triggers: start,
      start,
    };
  }
  return drafts;
}

function connectedService(
  services: readonly BotTriggerServiceAdvertisement[],
  binding: Pick<ConnectorBindingDetails, "provider" | "installKey">,
): BotTriggerServiceAdvertisement | undefined {
  return services.find(
    (service) => service.connected && bindingBelongsToCard(binding, service),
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

/** A place alone starts nothing: only a ticked event makes a trigger. */
function hasNewDraftEdit(draft: NewTriggerDraft): boolean {
  return draft.triggers.length > 0;
}

/** The server refuses a second trigger that listens to the same. */
function hasSameTrigger(
  owned: readonly ConnectorBindingDetails[],
  { provider, installKey, scopeKey, triggers }: NewTriggerDraft,
): boolean {
  return owned.some(
    (row) =>
      row.provider === provider &&
      row.installKey === installKey &&
      row.scopeKey === scopeKey &&
      row.triggers.some(
        ({ kind, parameters }) =>
          triggers.some((trigger) => trigger.kind === kind) &&
          Object.values(parameters).every(
            (value) =>
              value === null || (Array.isArray(value) && value.length === 0),
          ),
      ),
  );
}

/** Whether a person set something in it, beyond what the form opens with. */
function newDraftChanged(draft: NewTriggerDraft): boolean {
  return (
    hasNewDraftEdit(draft) &&
    (!sameTriggers(draft.triggers, draft.start) ||
      draft.scopeKey !== (draft.proposed?.scopeKey ?? ALL_SCOPE))
  );
}

/** Connect can bring several accounts at once, and then the person picks one. */
function openedOn(
  adding: AddingTrigger,
  services: readonly BotTriggerServiceAdvertisement[],
): AddingTrigger {
  if (adding === null || adding === "choose" || adding.installKey !== null)
    return adding;
  const accounts = services.filter(
    (service) => service.connected && service.provider === adding.provider,
  );
  return accounts.length > 1 ? "choose" : adding;
}

/** Only an editable card can require the person to finish a draft. */
function newDraftService(
  services: readonly BotTriggerServiceAdvertisement[],
  draft: NewTriggerDraft,
): BotTriggerServiceAdvertisement | undefined {
  return services.find(
    (service) =>
      service.connected &&
      service.provider === draft.provider &&
      service.installKey === draft.installKey,
  );
}

function unsafeRemoval(
  binding: ConnectorBindingDetails,
  service: BotTriggerServiceAdvertisement,
) {
  // Readers can omit a newer event definition while retaining its stored
  // rule. An unclassified kind on a mention service may be addressed.
  const mayAddress = connectorMentionProviderSchema.safeParse(
    binding.provider,
  ).success;
  return binding.triggers.some((trigger) => {
    const definitions = service.descriptor.triggers.filter(
      (def) => def.kind === trigger.kind,
    );
    return (
      (mayAddress && definitions.length === 0) ||
      definitions.some((def) => def.addressesBot)
    );
  });
}

function saveIsReady(
  drafts: readonly ExistingBindingDraft[],
  owned: readonly ConnectorBindingDetails[],
  newDrafts: Readonly<Record<string, NewTriggerDraft>>,
  services: readonly BotTriggerServiceAdvertisement[],
): boolean {
  let dirty = false;
  for (const draft of drafts) {
    const binding = owned.find((item) => item.id === draft.bindingId);
    if (binding === undefined || !bindingDirty(draft, binding)) continue;
    const service = connectedService(services, binding);
    if (service === undefined) continue;
    if (draft.removed && unsafeRemoval(binding, service)) return false;
    if (
      !draft.removed &&
      contentDirty(draft, binding) &&
      !selectionComplete(draft.triggers, service.descriptor)
    ) {
      return false;
    }
    dirty = true;
  }
  for (const draft of Object.values(newDrafts)) {
    if (!hasNewDraftEdit(draft)) continue;
    const service = newDraftService(services, draft);
    if (service === undefined) continue;
    if (
      draft.scopeKey === null ||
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
  return {
    kind: "go",
    io: {
      currentServices: input.currentServices,
      client: viewer.client,
      origin,
      scope: { client: viewer.client, signIn: viewer.signIn },
      bot: input.bot,
      userId: viewer.userId,
      queryClient: input.queryClient,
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
      cacheBehind: { current: false },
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
    await settleWritten(input, target, outcome, mine);
    return outcome;
  } catch (error) {
    const outcome = stopOf(error);
    await settleStopped(input, target, outcome, mine);
    return outcome;
  } finally {
    if (mine()) {
      input.savingRef.current = false;
      input.setSaving(false);
    }
  }
}

/**
 * Settles a save whose writes ran. Only the view that owns the save is
 * marked. A write the server took is reread even after that view moved on,
 * or after a later write stopped idle, when the cache may not show it:
 * nothing else would show the landed row.
 */
async function settleWritten(
  input: SaveRun,
  target: WriteIO,
  outcome: DraftWriteResult,
  mine: () => boolean,
): Promise<void> {
  const landed = outcome === "saved" || outcome === "partial";
  if (mine() && outcome !== "idle") input.setSaveFailed(outcome !== "saved");
  if ((landed && mine()) || target.cacheBehind.current) {
    await refreshBindings(target);
  }
}

/** Settles a save a write stopped, rereading what the stop leaves unknown. */
async function settleStopped(
  input: SaveRun,
  target: WriteIO,
  outcome: "stale" | "refused" | "unavailable",
  mine: () => boolean,
): Promise<void> {
  if (outcome !== "unavailable") {
    if (mine()) target.setHeld(markStaleConfirm);
    await refreshBotReads(target);
  } else if (target.cacheBehind.current || input.rereadsLost) {
    await refreshBindings(target);
  }
  if (mine()) input.setSaveFailed(true);
}

function markStaleConfirm(current: Held): Held {
  if (current.staleConfirm) return current;
  return { ...current, staleConfirm: true };
}

/** A GitLab trigger's save can connect its project. */
async function rereadGitlabProjects(
  queryClient: QueryClient,
  touches: Held["touches"],
  newDrafts: Held["newDrafts"],
): Promise<void> {
  const changed = [
    ...Object.values(touches),
    ...Object.values(newDrafts).filter(hasNewDraftEdit),
  ];
  if (!changed.some(({ provider }) => provider === "gitlab")) return;
  await refreshBotConnectorReads(queryClient, {
    predicate: ({ queryKey }) =>
      isGitlabProjectRead(queryKey) || isGitlabProjectCount(queryKey),
  });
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
    touches: input.touches,
    services: input.services,
  });
  if (planned === "unavailable") return "unavailable";
  if (
    planned.updates.some((update) => update.base.paused !== update.paused) &&
    !supportsPause(input.io)
  )
    return "unavailable";
  const creates = planCreates(input);
  if (creates === "unavailable") return "unavailable";
  const removed = await sendRemovals(input.io, planned.removals);
  if (removed === "idle") return removed;
  const updated = await sendUpdates(input.io, planned.updates);
  if (updated === "idle") return updated;
  const created = await sendCreates(input.io, creates.creates);
  if (created !== "saved") return created;
  if (
    removed === "partial" ||
    updated === "partial" ||
    planned.heldBack ||
    creates.heldBack
  ) {
    return "partial";
  }
  return "saved";
}

type PlannedUpdate = {
  readonly base: ConnectorBindingDetails;
  readonly content: ConnectorBindingWrite | null;
  readonly paused: boolean;
};

function planDraftWrites(input: {
  readonly drafts: readonly ExistingBindingDraft[];
  readonly owned: readonly ConnectorBindingDetails[];
  readonly touches: Readonly<Record<string, BindingTouch>>;
  readonly services: readonly BotTriggerServiceAdvertisement[];
}):
  | {
      readonly removals: readonly ConnectorBindingDetails[];
      readonly updates: readonly PlannedUpdate[];
      readonly heldBack: boolean;
    }
  | "unavailable" {
  const removals: ConnectorBindingDetails[] = [];
  const updates: PlannedUpdate[] = [];
  let heldBack = hasUnlistedTouch(input.touches, input.owned);
  for (const draft of input.drafts) {
    const binding = input.owned.find((item) => item.id === draft.bindingId);
    if (binding === undefined || !bindingDirty(draft, binding)) continue;
    const service = connectedService(input.services, binding);
    if (service === undefined) {
      heldBack = true;
      continue;
    }
    if (draft.removed) {
      if (unsafeRemoval(binding, service)) return "unavailable";
      removals.push(binding);
      continue;
    }
    // The list used for planning may be newer than the one that enabled Save.
    const changed = contentDirty(draft, binding);
    if (changed && !selectionComplete(draft.triggers, service.descriptor)) {
      return "unavailable";
    }
    const content = changed
      ? bindingWrite(binding, draft.scopeKey, draft.triggers)
      : null;
    if (changed && (content === null || service.provider === "webhook"))
      return "unavailable";
    if (
      draft.paused !== binding.paused &&
      (!canPauseBinding(service, binding.triggers) ||
        !canPauseBinding(service, draft.triggers))
    )
      return "unavailable";
    updates.push({ base: binding, content, paused: draft.paused });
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
    if (!hasNewDraftEdit(draft)) continue;
    if (newDraftService(input.services, draft) === undefined) {
      heldBack = true;
      continue;
    }
    if (draft.scopeKey === null) return "unavailable";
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

// The previous DELETE can yield to a refresh of either the list or the
// provider catalogue. Check both immediately before each whole-row write.
function removableNow(
  io: WriteIO,
  original: ConnectorBindingDetails,
  listed: readonly ConnectorBindingDetails[],
): boolean {
  const row = listed.find((item) => item.id === original.id);
  if (
    !row ||
    row.provider !== original.provider ||
    row.installKey !== original.installKey ||
    row.createdAt !== original.createdAt
  )
    return false;
  const service = connectedService(io.currentServices.current, row);
  if (!service || unsafeRemoval(row, service)) return false;
  return stillOffered(io, service, row);
}

function stillOffered(
  io: WriteIO,
  service: BotTriggerServiceAdvertisement,
  row: ConnectorBindingDetails,
): boolean {
  const state = io.queryClient.getQueryState<ConnectorTriggerDescriptors>(
    botConnectorQueryKeys.descriptors(io.scope, io.bot),
  );
  if (
    state?.status !== "success" ||
    state.fetchStatus !== "idle" ||
    state.isInvalidated ||
    !state.data
  )
    return false;
  const current = connectedService(
    advertisementsFromDescriptors(state.data.providers),
    row,
  );
  return (
    current !== undefined &&
    current.installKey === service.installKey &&
    !unsafeRemoval(row, current)
  );
}

async function sendRemovals(
  io: WriteIO,
  removals: readonly ConnectorBindingDetails[],
): Promise<"saved" | "partial" | "idle"> {
  let result: "saved" | "partial" = "saved";
  for (const original of removals) {
    const listed = settledBindingList(io);
    if (listed === null) return "idle";
    // An intervening refresh can hide a disconnected install's rows.
    // Retire a removal only once the server has acknowledged it.
    if (!removableNow(io, original, listed)) {
      result = "partial";
      continue;
    }
    const seen = bindingsSnapshot(io);
    await sendBotConnectorCall(
      io.client,
      {
        op: "bindings.remove",
        query: { ...io.bot, bindingId: original.id },
      },
      io.origin,
    );
    holdBindings(io, seen, (list) =>
      list.filter((row) => row.id !== original.id),
    );
    io.setHeld(retireTouch(original.id));
  }
  return result;
}

function withPauseOnly(
  current: Held,
  binding: ConnectorBindingDetails,
  paused: boolean,
): Held {
  return {
    ...current,
    touches: {
      ...current.touches,
      [binding.id]: {
        provider: binding.provider,
        installKey: binding.installKey,
        removed: false,
        paused,
        scopeKey: null,
        kindsOn: [],
        kindsOff: [],
        parameters: {},
      },
    },
  };
}

function supportsPause(io: WriteIO): boolean {
  return (
    io.queryClient.getQueryData<BotBindingsList>(
      botConnectorQueryKeys.bindings(io.scope, io.bot),
    )?.supportsPause === true
  );
}

async function sendUpdates(
  io: WriteIO,
  updates: readonly PlannedUpdate[],
): Promise<"saved" | "partial" | "idle"> {
  let result: "saved" | "partial" = "saved";
  for (const { base: binding, content, paused } of updates) {
    const listed = settledBindingList(io);
    if (listed === null) return "idle";
    // A refresh can hide a disconnected install while an earlier write runs.
    // Keep the original version for listed rows so the server detects conflicts.
    if (!listed.some((row) => row.id === binding.id)) {
      result = "partial";
      continue;
    }
    const stateChanged = paused !== binding.paused;
    if (stateChanged && !supportsPause(io)) return "idle";
    // A changed rule must stay inactive throughout the edit. Each CAS
    // spends the version returned by the previous step on this same row.
    let version = binding.updatedAt;
    if (stateChanged && paused) {
      version = await sendPause(io, binding.id, true, version);
      if (content !== null)
        io.setHeld((current) => withoutPause(current, binding.id));
    }
    if (content !== null) {
      const seen = bindingsSnapshot(io);
      const answer = await sendBotConnectorCall(
        io.client,
        { op: "bindings.update", binding: { ...content, updatedAt: version } },
        io.origin,
      );
      holdBindings(io, seen, (list) => withAnswer(list, answer.binding));
      version = answer.binding.updatedAt;
      if (stateChanged && !paused)
        io.setHeld((current) => withPauseOnly(current, binding, false));
    }
    if (stateChanged && !paused) {
      if (!supportsPause(io)) return "idle";
      await sendPause(io, binding.id, false, version);
    }
    io.setHeld(retireTouch(binding.id));
  }
  return result;
}

async function sendCreates(
  io: WriteIO,
  creates: readonly PlannedCreate[],
): Promise<DraftWriteResult> {
  for (const created of creates) {
    if (settledBindingList(io) === null) return "idle";
    const { proposed } = created.draft;
    if (proposed === undefined) {
      const seen = bindingsSnapshot(io);
      const answer = await sendBotConnectorCall(
        io.client,
        { op: "bindings.create", binding: created.write },
        io.origin,
      );
      holdBindings(io, seen, (list) => withAnswer(list, answer.binding));
    } else if (!(await allowProposed(io, proposed, created.write)))
      return "unavailable";
    io.setHeld(retireNewDraft(io.stamp, created.key, created.draft));
  }
  return "saved";
}

/**
 * Allows a bot's proposal as the person changed it. The Allow takes one event,
 * so an edit of the stored trigger brings the others.
 */
async function allowProposed(
  io: WriteIO,
  { proposal }: ProposedStart,
  { provider, installKey, scopeKey, triggers }: ConnectorBindingWrite,
): Promise<boolean> {
  const [first] = triggers;
  const write = connectorBindingAllowRequestSchema.safeParse({
    ...io.bot,
    ...proposal,
    installKey,
    catalogueId: provider,
    scopeKey,
    eventKind: first.kind,
    filters: first.parameters,
  });
  if (!write.success) return false;
  const seen = bindingsSnapshot(io);
  const { binding, alreadyAdded } = await sendBotConnectorCall(
    io.client,
    { op: "bindings.allow", write: write.data },
    io.origin,
  );
  holdBindings(io, seen, (list) => withAnswer(list, binding));
  // One the bot had already keeps the events it had. Saved again after a lost
  // answer, the proposal's own trigger is no such one.
  const had = alreadyAdded && binding.originRef !== proposal.proposalRef;
  const stored = new Set(binding.triggers.map(({ kind }) => kind));
  const wanted = [
    ...triggers,
    ...(had
      ? binding.triggers.filter(({ kind }) =>
          triggers.every((trigger) => trigger.kind !== kind),
        )
      : []),
  ];
  if (
    wanted.length === stored.size &&
    wanted.every(({ kind }) => stored.has(kind))
  )
    return true;
  const content = bindingWrite(binding, scopeKey, wanted);
  if (content === null) return false;
  const before = bindingsSnapshot(io);
  const answer = await sendBotConnectorCall(
    io.client,
    { op: "bindings.update", binding: content },
    io.origin,
  );
  holdBindings(io, before, (list) => withAnswer(list, answer.binding));
  return true;
}

/** A trigger whose edit landed closes its form. */
function retireTouch(bindingId: string): (current: Held) => Held {
  return (current) => {
    const retired = dropTouch(current, bindingId);
    return retired.editing === bindingId
      ? { ...retired, editing: null }
      : retired;
  };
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
      newDrafts: withoutId(current.newDrafts, key),
      adding: openDraftKey(current) === key ? null : current.adding,
    };
  };
}

function sameNewDraft(left: NewTriggerDraft, right: NewTriggerDraft): boolean {
  return (
    left.provider === right.provider &&
    left.installKey === right.installKey &&
    left.scopeKey === right.scopeKey &&
    sameTriggers(left.triggers, right.triggers)
  );
}

function withoutPause(current: Held, id: string): Held {
  const touch = current.touches[id];
  if (!Object.hasOwn(current.touches, id) || touch.removed) return current;
  return {
    ...current,
    touches: { ...current.touches, [id]: { ...touch, paused: null } },
  };
}
