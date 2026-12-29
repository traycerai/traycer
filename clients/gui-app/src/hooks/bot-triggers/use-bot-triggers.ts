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
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  connectorCatalogueIdForProvider,
  connectorOffered,
} from "@traycer/protocol/environment/connector-catalogue";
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
  isBotConnectorDuplicate,
  isBotConnectorOutage,
  refreshBotConnectorReads,
  sendBotConnectorCall,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import { useBotTriggerDescriptorsQuery } from "@/hooks/bot-connectors/use-bot-trigger-descriptors-query";
import {
  bindingsSnapshot,
  holdBindings,
  refreshBindings,
  refreshBotReads,
  settledBindingList,
  triggerServiceUnread,
  withAnswer,
  type BindingsWrite,
} from "@/hooks/bot-triggers/bindings-cache";
import {
  botBindingsQueryOptions,
  type BotBindingsList,
} from "@/hooks/bot-triggers/use-bot-connector-bindings";
import {
  sameChoices,
  sharedValues,
  shownDraft,
  withFiltersShared,
} from "@/hooks/bot-triggers/shared-trigger-filters";
import { chosenPlaces } from "@/hooks/bot-triggers/shared-trigger-places";
import {
  everyListPicked,
  pagerDutyTriggers,
  triggerServiceForm,
} from "@/hooks/bot-triggers/trigger-form-services";
import {
  botConnectorQueryKeys,
  isGitlabProjectCount,
  isGitlabProjectRead,
} from "@/lib/query-keys";
import {
  ALL_SCOPE,
  advertisementsFromDescriptors,
  bindingBelongsToCard,
  contentDirty,
  bindingWrite,
  createBindingWrite,
  draftFromBinding,
  draftTriggers,
  eventBindings,
  installReady,
  isBotKey,
  isIdentifier,
  isMention,
  retouch,
  touchFromEdit,
  sameTriggers,
  selectionComplete,
  showsStoredTriggers,
  touchAt,
  setByHand,
  triggerProvider,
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
  readonly unread: (provider: string) => boolean;
  /** The services a person can add a trigger of, or edit one. */
  readonly available: readonly BotTriggerServiceAdvertisement[];
  /** The server refused this person the list itself. */
  readonly refused: boolean;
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
  /** Whether a service lost its approval, as advertised or as it last answered. */
  readonly accessEnded: (service: BotTriggerServiceAdvertisement) => boolean;
  readonly bindings: readonly ConnectorBindingDetails[];
  /** Whether `bindings` is what the server last answered, with no read due. */
  readonly bindingsSettled: boolean;
  readonly newDrafts: Readonly<Record<string, NewTriggerDraft>>;
  readonly saving: boolean;
  /** An edit has not been sent, whether or not it can be yet. */
  readonly held: boolean;
  readonly canSave: boolean;
  /**
   * An edit is incomplete or waiting on a read.
   */
  readonly saveBlocked: boolean;
  readonly discardUnavailableEdits: (() => void) | null;
  readonly saveFailed: boolean;
  /** Why it failed: the bot already has the trigger that was sent. */
  readonly saveDuplicate: boolean;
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
   * Adds the chosen PagerDuty service or all services. A failure or an
   * existing trigger opens the form with the same choice.
   */
  readonly addAtOnce: (
    installKey: string,
    serviceId: string | null,
  ) => Promise<void>;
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

type HeldTouch = BindingTouch & {
  /** The stored trigger as it was when it was last edited. */
  readonly row: ConnectorBindingDetails;
};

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

function isRefused(error: unknown): boolean {
  return (
    error instanceof BotConnectorSettingsError &&
    error.failure.kind === "forbidden"
  );
}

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
  /** Closes every form, dropping what it holds: only the list still works. */
  readonly removalsOnly: boolean;
}): BotTriggersController {
  const { bot, services, now, newId } = input;
  const viewer = useBotConnectorViewer();
  const allowed = mayEdit(input.canEdit ?? true, viewer);
  const queryClient = useQueryClient();
  const keyed = bot !== null && isBotKey(bot);
  const queryBot = bot ?? UNKEYED_BOT;
  const descriptors = useBotTriggerDescriptorsQuery(queryBot, keyed);
  const offered = offeredTriggerServices(services, descriptors);
  const unread = (provider: string) =>
    serviceUnread(descriptors.data, provider);
  const partial = hasFailedTriggers(descriptors.data);
  useConnectionRefresh(offered.services, descriptors.data, bot, viewer);
  // The bot can have changed its triggers since the list was read, so the
  // settings read it as they open. The rows it has stay until the answer.
  const bindingsQuery = useQuery({
    ...botBindingsQueryOptions(viewer, queryBot, keyed),
    staleTime: 0,
  });
  const read = triggerRead({
    bot,
    viewerReady: viewer.ready,
    services: offered.services,
    partial,
    unread,
    descriptorOutage: offered.outage,
    descriptorFetching: descriptors.isFetching,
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
  const available = read.visible.filter(
    ({ provider, connected }) =>
      !unread(provider) &&
      setByHand(provider) &&
      (connected ||
        connectorOffered(
          connectorCatalogueIdForProvider(provider) ?? provider,
        )),
  );
  const planned = servicesForWrites(available, closed);
  const stamp = heldStamp(bot, viewer);
  const [held, setHeld] = useState<Held>(() => emptyHeld(stamp, viewer.client));
  const [saveFailure, setSaveFailure] = useState<SaveFailure | null>(null);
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
    if (saveFailure !== null) setSaveFailure(null);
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
    unread,
    descriptorsFetching: descriptors.isFetching,
    planned,
  });
  const draft = input.removalsOnly ? withoutForms(reconciled) : reconciled;
  if (draft !== held) setHeld(draft);
  const { touches, open, heldEdit, failedEdit, unreadEdit } = openEdits(
    draft,
    read,
    unread,
    saveFailure,
  );
  const shown = shownDrafts(read.owned, touches, draft.pruned);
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
    owned: read.owned,
    touches,
    newDrafts: open,
    shown,
    planned,
    scopeUnavailable,
    unreadEdit,
    placesHoldSave: placesHoldSave(form, scopeUnavailable),
  });
  const update = (change: (current: Held) => Held): void => {
    // What is in the form now is another trigger.
    if (saveFailure === "duplicate") setSaveFailure(null);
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
      setSaveFailure,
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
      now,
      newId,
    });
  const save = async (): Promise<BotTriggerSaveResult> => {
    const result = await send(touches, open, false);
    void rereadGitlabProjects(queryClient, touches, open);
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
    if (made) setSaveFailure(null);
    return made;
  };
  const addAtOnce = async (
    installKey: string,
    serviceId: string | null,
  ): Promise<void> => {
    if (savingRef.current) return;
    const key = serviceDraftKey("pagerduty", installKey);
    // A retained draft may carry an earlier proposal's receiver or replacement.
    // A manual choice always creates its own trigger.
    const start: NewTriggerDraft = {
      provider: "pagerduty",
      installKey,
      scopeKey: ALL_SCOPE,
      triggers: pagerDutyTriggers(serviceId),
      start: pagerDutyTriggers(null),
    };
    if (newDraftService(planned, start) === undefined) return;
    setSaveFailure(null);
    const landed =
      !hasSameTrigger(read.owned, start) && (await makeAtOnce(key, start));
    setHeld((current) => {
      if (
        current.stamp !== stamp ||
        current.client !== viewer.client ||
        current.adding !== "choose"
      )
        return current;
      return landed
        ? withoutForms(current)
        : {
            ...current,
            adding: { provider: "pagerduty", installKey },
            newDrafts: { ...current.newDrafts, [key]: start },
          };
    });
  };
  const reopen = (change: (closed: Held) => Held): void => {
    setSaveFailure(null);
    setHeld((current) =>
      current.stamp === stamp && current.client === viewer.client
        ? change(closeForm(current, unread))
        : current,
    );
  };

  return {
    phase: read.phase,
    unread,
    available,
    canEdit:
      allowed && (read.phase === "ready" || discardUnavailableEdits !== null),
    supportsPause: bindingsQuery.data?.supportsPause === true,
    refused: isRefused(bindingsQuery.error),
    adding: openedOn(draft.adding, read.visible),
    setAdding: (adding) => reopen((closed) => ({ ...closed, adding })),
    editProposed: (picked, proposed) => {
      const triggers = withFiltersShared(
        picked.provider,
        draftTriggers(picked.provider, proposed.triggers),
      );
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
    accessEnded: (service) =>
      servicesForWrites([service], closed).some(({ connected }) => !connected),
    bindings: read.owned,
    bindingsSettled: settled,
    newDrafts: read.phase === "ready" ? draft.newDrafts : {},
    saving,
    // A draft kept for Retry must not block saving the rest of the dialog.
    held: heldEdit,
    canSave,
    saveBlocked,
    discardUnavailableEdits,
    saveFailed: failedEdit,
    saveDuplicate: saveFailure === "duplicate",
    loadFailed: read.loadFailed,
    loadFetching: read.loadFetching,
    retryLoad: () => {
      if (!partial || bindingsQuery.isError) void bindingsQuery.refetch();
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
  descriptors: ConnectorTriggerDescriptors | undefined,
  bot: ConnectorBotKey | null,
  viewer: BotConnectorViewer,
): void {
  const queryClient = useQueryClient();
  const connectionRef = useRef<{
    services: readonly BotTriggerServiceAdvertisement[];
    descriptors: ConnectorTriggerDescriptors | undefined;
  } | null>(null);
  const { ready, client, userId, signIn } = viewer;
  const identity = signIn === null ? null : signIn.identity;
  const session = signIn === null ? null : signIn.session;
  useEffect(() => {
    const previous = connectionRef.current;
    connectionRef.current = { services, descriptors };
    if (previous === null) return;
    // A first answer after a failure is not a new connection.
    const known = ({ provider }: BotTriggerServiceAdvertisement) =>
      !serviceUnread(descriptors, provider) &&
      (!serviceUnread(previous.descriptors, provider) ||
        previous.services.some((entry) => entry.provider === provider));
    if (
      serviceConnectionKey(previous.services.filter(known)) ===
      serviceConnectionKey(services.filter(known))
    )
      return;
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
    void refreshBotConnectorReads(
      queryClient,
      botConnectorReadsOf({ client, signIn: { identity, session } }, bot),
    );
  }, [
    services,
    descriptors,
    bot,
    ready,
    client,
    userId,
    identity,
    session,
    queryClient,
  ]);
}

type SaveOwner = {
  readonly stamp: string;
  readonly client: BotConnectorSettingsClient;
};

type SaveFailure = "duplicate" | "other";

type SaveRun = {
  /** Reads the triggers again when nobody can say whether the write landed. */
  readonly rereadsLost: boolean;
  readonly savingRef: { current: boolean };
  readonly saveOwnerRef: { current: SaveOwner };
  readonly saveGenerationRef: { current: number };
  readonly setSaving: Dispatch<SetStateAction<boolean>>;
  readonly setSaveFailure: Dispatch<SetStateAction<SaveFailure | null>>;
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

function hasFailedTriggers(
  descriptors: ConnectorTriggerDescriptors | undefined,
): boolean {
  return descriptors?.failed?.some(triggerProvider) === true;
}

function closeForm(current: Held, unread: (provider: string) => boolean): Held {
  const { adding, editing } = current;
  const provider =
    editing === null ? undefined : current.touches[editing]?.row.provider;
  const active = adding && adding !== "choose" ? adding.provider : provider;
  if (active !== undefined && unread(active))
    return { ...current, adding: null, editing: null };
  return withoutForms(current);
}

function openEdits(
  draft: Held,
  read: TriggerRead,
  unread: (provider: string) => boolean,
  saveFailure: SaveFailure | null,
) {
  // Switching to a working service leaves the other edits in Held. Only
  // the form being edited can contribute to this press of Save.
  const editing = draft.editing;
  const touches =
    editing !== null && Object.hasOwn(draft.touches, editing)
      ? { [editing]: draft.touches[editing] }
      : {};
  const open = openDrafts(draft);
  const unreadEdit =
    Object.values(touches).some(({ row }) => unread(row.provider)) ||
    Object.values(open).some(
      (entry) => unread(entry.provider) && newDraftChanged(entry),
    );
  return {
    touches,
    open,
    unreadEdit,
    // Closing would lose every edit, even those parked for another service.
    heldEdit: holdsEdit(draft.touches, draft.newDrafts, read.owned),
    failedEdit: saveFailure !== null || unreadEdit,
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
  return held.editing === null ? closed : dropTouch(closed, held.editing);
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
    if (binding === undefined || draft === undefined) return null;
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
    readonly unread: (provider: string) => boolean;
    readonly descriptorsFetching: boolean;
    readonly planned: readonly BotTriggerServiceAdvertisement[];
  },
): Held {
  const owned = ownsHeld(held, context.stamp, context.client);
  const settled = context.settled && !context.descriptorsFetching;
  const stopped = owned.staleConfirm && settled && read.phase === "ready";
  const confirmed = stopped
    ? pruneConfirmed(owned, read.owned, context.planned)
    : owned;
  const drafts = settleNewDrafts(
    confirmed.newDrafts,
    read,
    context.unread,
    settled,
  );
  const newDrafts = stopped
    ? replacingAsRead(drafts, context.unread, read.owned)
    : drafts;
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
} {
  const outage = descriptors.isError && isBotConnectorOutage(descriptors.error);
  if (!descriptors.isSuccess && !outage) {
    return { services: injected, outage: false };
  }
  return {
    services:
      descriptors.data === undefined
        ? []
        : advertisementsFromDescriptors(descriptors.data.providers),
    outage,
  };
}

function triggerRead(input: {
  readonly bot: ConnectorBotKey | null;
  readonly viewerReady: boolean;
  readonly services: readonly BotTriggerServiceAdvertisement[];
  readonly partial: boolean;
  readonly unread: (provider: string) => boolean;
  readonly descriptorOutage: boolean;
  readonly descriptorFetching: boolean;
  readonly bindings: UseQueryResult<BotBindingsList>;
}): TriggerRead {
  if (!input.viewerReady || input.bot === null || !isBotKey(input.bot)) {
    return idleRead();
  }
  // Triggers reports a bindings outage only when a card is advertised.
  const visible = visibleTriggerServices(input.services);
  if (!input.partial && !input.descriptorOutage && visible.length === 0)
    return idleRead();
  const { bindings } = input;
  if (input.descriptorOutage || bindings.isError) {
    const refused = listRefused(bindings);
    const loadFailed = input.partial || input.descriptorOutage || !refused;
    return {
      ...idleRead(),
      loadFailed,
      loadFetching:
        loadFailed && (input.descriptorFetching || bindings.isFetching),
      ...rowsReadBefore(bindings, visible, input.unread),
    };
  }
  if (bindings.isPending) return { ...idleRead(), phase: "loading" };
  return {
    phase: "ready",
    loadFailed: input.partial,
    loadFetching: input.partial && input.descriptorFetching,
    visible,
    owned: ownedBindings(bindings.data.bindings, visible, input.unread),
  };
}

function listRefused(bindings: UseQueryResult<BotBindingsList>): boolean {
  return bindings.isError && !isBotConnectorOutage(bindings.error);
}

/** Rows read before an outage: they can be looked at, not changed. */
function rowsReadBefore(
  bindings: UseQueryResult<BotBindingsList>,
  visible: readonly BotTriggerServiceAdvertisement[],
  unread: (provider: string) => boolean,
): Partial<Pick<TriggerRead, "visible" | "owned">> {
  const list = bindings.data;
  if (list === undefined || listRefused(bindings)) return {};
  return { visible, owned: ownedBindings(list.bindings, visible, unread) };
}

function ownedBindings(
  data: readonly ConnectorBindingDetails[],
  visible: readonly BotTriggerServiceAdvertisement[],
  unread: (provider: string) => boolean,
): readonly ConnectorBindingDetails[] {
  return data.filter(
    (binding) =>
      (triggerProvider(binding.provider) && unread(binding.provider)) ||
      visible.some(
        (service) =>
          bindingBelongsToCard(binding, service) &&
          showsStoredTriggers(service),
      ),
  );
}

function settleNewDrafts(
  current: Readonly<Record<string, NewTriggerDraft>>,
  { visible: services, phase }: TriggerRead,
  unread: (provider: string) => boolean,
  settled: boolean,
): Readonly<Record<string, NewTriggerDraft>> {
  const filled = fillNewDrafts(current, phase === "ready" ? services : []);
  if (phase !== "ready" || !settled) return filled;
  let next: Record<string, NewTriggerDraft> | null = null;
  for (const key of Object.keys(filled)) {
    const draft = filled[key];
    if (
      unread(draft.provider) ||
      newDraftService(services, draft) !== undefined
    )
      continue;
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

/**
 * An absent row confirms deletion only while its own card is connected. A
 * trigger removed in another window can leave its mentions behind in the row.
 */
function pruneConfirmed(
  held: Held,
  owned: readonly ConnectorBindingDetails[],
  services: readonly BotTriggerServiceAdvertisement[],
): Held {
  let next: Held = { ...held, staleConfirm: false };
  for (const [id, touch] of Object.entries(held.touches)) {
    const service = connectedService(services, touch.row);
    if (service === undefined) continue;
    if (eventBindings([service], owned).some((row) => row.id === id)) continue;
    next = {
      ...dropTouch(next, id),
      pruned: { ...next.pruned, [id]: true },
    };
    if (next.editing === id) next = asNewTrigger(next, touch, service);
  }
  return next;
}

/** What the person set in the form of a trigger that is gone makes a new one. */
function asNewTrigger(
  held: Held,
  touch: HeldTouch,
  { provider, installKey, descriptor }: BotTriggerServiceAdvertisement,
): Held {
  if (installKey === null) return held;
  const { scopeKey, triggers } = shownDraft(touch.row, touch);
  const draft: NewTriggerDraft = {
    provider,
    installKey,
    scopeKey,
    triggers: triggers.filter(({ kind }) => !isMention(descriptor, kind)),
    start: [],
  };
  return {
    ...held,
    adding: { provider, installKey },
    editing: null,
    newDrafts: {
      ...held.newDrafts,
      [serviceDraftKey(provider, installKey)]: draft,
    },
  };
}

/**
 * After a refused save, the open form of a proposal that takes a trigger's
 * place is about that trigger as it is now. An event it got meanwhile joins
 * the form, so that the next save drops nothing the form didn't show.
 */
function replacingAsRead(
  drafts: Readonly<Record<string, NewTriggerDraft>>,
  unread: (provider: string) => boolean,
  owned: readonly ConnectorBindingDetails[],
): Readonly<Record<string, NewTriggerDraft>> {
  return Object.fromEntries(
    Object.entries(drafts).map(([key, draft]) => {
      const { provider, proposed, start, triggers } = draft;
      const replaces = proposed?.proposal.replaces;
      if (unread(provider) || proposed === undefined || replaces === undefined)
        return [key, draft];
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
  readonly owned: readonly ConnectorBindingDetails[];
  readonly touches: Held["touches"];
  /** The open form's draft alone. */
  readonly newDrafts: Held["newDrafts"];
  readonly shown: readonly ExistingBindingDraft[];
  readonly planned: readonly BotTriggerServiceAdvertisement[];
  readonly scopeUnavailable: Readonly<Record<string, true>>;
  /** Whether the places of the stored trigger being edited hold Save. */
  readonly unreadEdit: boolean;
  readonly placesHoldSave: boolean;
}): Pick<BotTriggersController, "canSave" | "saveBlocked"> & {
  /** Whether Save would send something a person set, not only what was laid. */
  readonly unsaved: boolean;
} {
  const { ready, owned, touches, newDrafts, shown, planned } = input;
  if (input.unreadEdit)
    return { canSave: false, saveBlocked: false, unsaved: false };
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
        contentDirty(shownDraft(binding, touch), binding)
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
  const {
    settled,
    descriptors: query,
    read,
    draft: held,
    planned: services,
    setHeld,
  } = input;
  if (!settled || query.fetchStatus !== "idle") return null;
  if (read.phase !== "ready" && !query.isSuccess) return null;
  const descriptors = query.data;
  const owned = read.owned;
  // A missing row may still exist on a disconnected account. Only discard
  // the unavailable edits the user saw, leaving editable drafts intact.
  const bindingIds = Object.keys(held.touches).filter((id) => {
    if (serviceUnread(descriptors, held.touches[id].row.provider)) return false;
    const binding = owned.find((row) => row.id === id);
    if (binding === undefined) return true;
    const service = connectedService(services, binding);
    return (
      service === undefined &&
      contentDirty(shownDraft(binding, held.touches[id]), binding)
    );
  });
  const open = openDrafts(held);
  const draftKeys = Object.keys(open).filter(
    (key) =>
      !serviceUnread(descriptors, open[key].provider) &&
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
  const { id } = binding;
  return {
    ...current,
    touches: { ...current.touches, [id]: { ...touch, row: binding } },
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
  const { shared } = triggerServiceForm(provider);
  if (shared === undefined) return false;
  const wanted = sharedValues(shared, triggers);
  return owned.some(
    (row) =>
      row.provider === provider &&
      row.installKey === installKey &&
      row.triggers.some((trigger) => {
        if (!triggers.some(({ kind }) => kind === trigger.kind)) return false;
        const existing = sharedValues(shared, [trigger]);
        // Older bindings can name their one service in the scope itself.
        return (
          sameChoices(
            chosenPlaces(shared, row.scopeKey, existing),
            chosenPlaces(shared, scopeKey, wanted),
          ) &&
          shared.groups.every(({ parameter }) =>
            sameChoices(existing[parameter], wanted[parameter]),
          )
        );
      }),
  );
}

/** Whether a person set something in it, beyond what the form opens with. */
function newDraftChanged(draft: NewTriggerDraft): boolean {
  return (
    hasNewDraftEdit(draft) &&
    (!sameTriggers(draft.triggers, draft.start) ||
      (draft.scopeKey !== null &&
        draft.scopeKey !== (draft.proposed?.scopeKey ?? ALL_SCOPE)))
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

/** Whether a trigger's draft says enough to be saved. */
function readyToStore(
  triggers: readonly TriggerDraft[],
  service: BotTriggerServiceAdvertisement,
): boolean {
  return (
    selectionComplete(triggers, service.descriptor) &&
    everyListPicked(service.provider, triggers)
  );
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
    if (binding === undefined || !contentDirty(draft, binding)) continue;
    const service = connectedService(services, binding);
    if (service === undefined) continue;
    if (!readyToStore(draft.triggers, service)) return false;
    dirty = true;
  }
  for (const draft of Object.values(newDrafts)) {
    if (!hasNewDraftEdit(draft)) continue;
    const service = newDraftService(services, draft);
    if (service === undefined) continue;
    if (draft.scopeKey === null || !readyToStore(draft.triggers, service)) {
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
    input.setSaveFailure("other");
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
    if (mine())
      input.setSaveFailure(
        isBotConnectorDuplicate(error) ? "duplicate" : "other",
      );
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
  if (mine() && outcome !== "idle")
    input.setSaveFailure(outcome === "saved" ? null : "other");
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
    ...Object.values(touches).map(({ row }) => row),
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
  const creates = planCreates(input);
  if (creates === "unavailable") return "unavailable";
  const updated = await sendUpdates(input.io, planned.updates);
  if (updated === "idle") return updated;
  const created = await sendCreates(input.io, creates.creates);
  if (created !== "saved") return created;
  return updated === "partial" || planned.heldBack || creates.heldBack
    ? "partial"
    : "saved";
}

type PlannedUpdate = {
  readonly base: ConnectorBindingDetails;
  readonly content: ConnectorBindingWrite;
};

function planDraftWrites(input: {
  readonly drafts: readonly ExistingBindingDraft[];
  readonly owned: readonly ConnectorBindingDetails[];
  readonly touches: Readonly<Record<string, BindingTouch>>;
  readonly services: readonly BotTriggerServiceAdvertisement[];
}):
  | {
      readonly updates: readonly PlannedUpdate[];
      readonly heldBack: boolean;
    }
  | "unavailable" {
  const updates: PlannedUpdate[] = [];
  let heldBack = hasUnlistedTouch(input.touches, input.owned);
  for (const draft of input.drafts) {
    const binding = input.owned.find((item) => item.id === draft.bindingId);
    if (binding === undefined || !contentDirty(draft, binding)) continue;
    const service = connectedService(input.services, binding);
    if (service === undefined) {
      heldBack = true;
      continue;
    }
    // The list used for planning may be newer than the one that enabled Save.
    if (!readyToStore(draft.triggers, service)) return "unavailable";
    const content = bindingWrite(binding, draft.scopeKey, draft.triggers);
    if (content === null) return "unavailable";
    updates.push({ base: binding, content });
  }
  return { updates, heldBack };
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

async function sendUpdates(
  io: WriteIO,
  updates: readonly PlannedUpdate[],
): Promise<"saved" | "partial" | "idle"> {
  let result: "saved" | "partial" = "saved";
  for (const { base: binding, content } of updates) {
    const listed = settledBindingList(io);
    if (listed === null) return "idle";
    // A refresh can hide a disconnected install while an earlier write runs.
    // Keep the original version for listed rows so the server detects conflicts.
    if (
      !listed.some((row) => row.id === binding.id) ||
      triggerServiceUnread(io.queryClient, io.scope, io.bot, binding.provider)
    ) {
      result = "partial";
      continue;
    }
    const seen = bindingsSnapshot(io);
    const answer = await sendBotConnectorCall(
      io.client,
      { op: "bindings.update", binding: content },
      io.origin,
    );
    holdBindings(io, seen, (list) => withAnswer(list, answer.binding));
    io.setHeld(retireTouch(binding.id));
  }
  return result;
}

async function sendCreates(
  io: WriteIO,
  creates: readonly PlannedCreate[],
): Promise<DraftWriteResult> {
  let result: DraftWriteResult = "saved";
  for (const created of creates) {
    if (
      triggerServiceUnread(
        io.queryClient,
        io.scope,
        io.bot,
        created.draft.provider,
      )
    ) {
      result = "partial";
      continue;
    }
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
  return result;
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
  if (
    content === null ||
    triggerServiceUnread(io.queryClient, io.scope, io.bot, provider)
  )
    return false;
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
