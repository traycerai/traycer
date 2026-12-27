import type { ConnectorMentionUpdate } from "@traycer/protocol/environment/connector-mentions";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useState } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import {
  botConnectorReadsOf,
  botConnectorRefusal,
  refreshBotConnectorReads,
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import type { ChatServices } from "@/hooks/bot-connectors/use-bot-chat-services";
import { useBotServiceRereads } from "@/hooks/bot-connectors/use-bot-service-rereads";
import { useBotTriggerDescriptorsQuery } from "@/hooks/bot-connectors/use-bot-trigger-descriptors-query";
import { useReadOnReturn } from "@/hooks/bot-connectors/use-read-on-return";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import {
  useRecentBotRename,
  type BotRename,
} from "@/stores/task-bots/bot-rename-store";
import {
  mentionListing,
  mergeMentionListing,
  mentionProviderOf,
  mentionServices,
  mentionWrite,
  nameFollowsTitle,
  sameChoice,
  type MentionDraft,
  type MentionListing,
  type MentionProvider,
  type MentionScope,
  type MentionService,
} from "./mention-model";
import type { BotSettingsFieldWrite } from "./use-bot-channels-form";
import { useMentionNames, type MentionNames } from "./use-mention-names";

interface Draft {
  readonly unsaved: boolean;
  readonly stamp: string;
  readonly open: string | null;
  readonly labels: ReadonlyMap<string, string>;
  readonly changes: ReadonlyMap<MentionProvider, MentionDraft>;
}

export interface BotMentionsForm {
  readonly services: readonly MentionService[];
  readonly installed: readonly MentionService[];
  /** The server answers Discord and Teams, connected or not. */
  readonly answersChats: boolean;
  /** False for a bot's owner who may not change what it is connected to. */
  readonly canEdit: boolean;
  /** The answer that says `canEdit` is still on its way. */
  readonly canEditUnread: boolean;
  readonly active: MentionService | null;
  readonly names: MentionNames;
  readonly failed: boolean;
  /** Even a service with no mention rows needs the full answer for edit rights. */
  readonly readFailed: boolean;
  readonly unread: (provider: string) => boolean;
  readonly retryService: (provider: string) => void;
  /** How the server turned the read down. Null where it did not. */
  readonly refusal: "forbidden" | "not_found" | null;
  readonly pending: boolean;
  readonly unavailable: boolean;
  readonly saveBlocked: boolean;
  readonly writes: readonly BotSettingsFieldWrite[];
  readonly retry: () => void;
  readonly discard: () => void;
  /**
   * Puts the stored values back after a write that did not land. A refused
   * name stays in its field, beside the reason.
   */
  readonly revert: () => void;
  readonly refreshNames: () => Promise<void>;
  readonly leave: (next: () => void) => void;
  readonly show: (service: MentionService) => void;
  /** Leaves an open name edit first. */
  readonly toggle: (service: MentionService, on: boolean) => void;
  readonly choose: (
    service: MentionService,
    state: MentionDraft["state"],
    scopes: MentionDraft["scopes"],
  ) => void;
}

function empty(stamp: string): Draft {
  return {
    stamp,
    unsaved: false,
    changes: new Map(),
    labels: new Map(),
    open: null,
  };
}

/** Hides the automatic names a rename has retired, whose new ones are still to
 * come. Custom names outlive it. */
function withoutRetiredNames(
  services: readonly MentionService[],
  rename: BotRename | null,
  readAt: number,
): readonly MentionService[] {
  if (rename === null) return services;
  return services.map((service) => {
    const workspaces = service.workspaces.filter(
      (workspace) =>
        workspace.followsDisplayName !== true ||
        (readAt >= rename.at &&
          nameFollowsTitle(workspace.mentionName, rename.title)),
    );
    return {
      ...service,
      workspaces,
      naming: service.naming || workspaces.length < service.workspaces.length,
    };
  });
}

function missingMentionName(listing: MentionListing | undefined): boolean {
  return [...(listing?.mentions ?? []), ...(listing?.chatMentions ?? [])].some(
    (choice) => !choice.names?.length,
  );
}

function configuredStaleTime(client: QueryClient): number {
  const configured = client.getDefaultOptions().queries?.staleTime;
  return typeof configured === "number" ? configured : 0;
}

/**
 * The services the reads name: `rows` while both stand, null where they can't
 * be told apart, and `lastKnown` from whatever was last read.
 */
function readServices(
  providers: ConnectorTriggerDescriptors | undefined,
  listing: MentionListing | undefined,
  stands: boolean,
) {
  const stored =
    providers === undefined || listing === undefined
      ? []
      : mentionServices(providers, listing);
  return { rows: stands ? stored : [], lastKnown: stored ?? [] };
}

/** What the answer says for the whole tab. Until it is here, nothing is refused. */
function factsOf(
  descriptors: UseQueryResult<ConnectorTriggerDescriptors>,
  mentions: UseQueryResult<MentionListing>,
  failed: boolean,
) {
  return {
    answersChats: Boolean(mentions.data?.chatMentions),
    canEdit: mentions.data?.canEdit !== false,
    // The mentions read follows the services', so both are waited for.
    canEditUnread:
      descriptors.isPending || (descriptors.isSuccess && mentions.isPending),
    readFailed:
      failed ||
      mentions.isError ||
      Boolean(
        descriptors.data?.failed?.length || mentions.data?.failed?.length,
      ),
  };
}

/** `GET /api/connector-bindings/mentions`: how the bot is named on each service. */
export function botMentionsQueryOptions(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
  enabled: boolean,
) {
  return queryOptions({
    queryKey: botConnectorQueryKeys.mentions(viewer, bot),
    meta: signInReadMeta(viewer.userId, null),
    enabled: viewer.ready && enabled,
    retry: retryBotConnectorRead,
    queryFn: async ({ client, queryKey }): Promise<MentionListing> => {
      const answer = await sendBotConnectorRead(viewer, {
        op: "mentions.list",
        bot,
      });
      return mergeMentionListing(
        mentionListing(answer),
        client.getQueryData<MentionListing>(queryKey),
      );
    },
  });
}

type BotConnectorRight = "unread" | "may" | "may_not";

/** A read that failed refuses nothing: the server still does, on the write. */
function connectorRight({
  canEditUnread,
  canEdit,
}: Pick<BotMentionsForm, "canEditUnread" | "canEdit">): BotConnectorRight {
  if (canEditUnread) return "unread";
  return canEdit ? "may" : "may_not";
}

/**
 * Whether the person may change what the bot is connected to, as Edit bot
 * reads it, for a surface that offers nothing until that has answered.
 */
export function useBotConnectorRight(bot: ConnectorBotKey): BotConnectorRight {
  return useMentionReads(bot, false).right;
}

/** Not found offers no Retry, so coming back is what makes the read again. */
function useNotFoundOnReturn(
  { refetch, error }: Pick<UseQueryResult, "refetch" | "error">,
  readsAgain: boolean,
): void {
  useReadOnReturn(
    refetch,
    readsAgain && botConnectorRefusal(error) === "not_found",
  );
}

/** What the server says about the bot's mentions, as stored. */
export function useMentionReads(
  bot: ConnectorBotKey,
  /** Whether a read that was not found is made again on return to the window. */
  readsAgain: boolean,
) {
  const viewer = useBotConnectorViewer();
  const client = useQueryClient();
  const descriptors = useBotTriggerDescriptorsQuery(bot, true);
  const descriptorKey = botConnectorQueryKeys.descriptors(viewer, bot);
  const queryKey = botConnectorQueryKeys.mentions(viewer, bot);
  const stamp = hashAppQueryKey(queryKey);
  const offered =
    descriptors.data?.providers.some(
      ({ provider, bindingSchema }) =>
        // GitLab has its own read, but whether it may be changed is read here.
        provider === "gitlab" ||
        (bindingSchema.mentionScope !== undefined &&
          mentionProviderOf(provider) !== null),
    ) === true;
  // Read whatever the services are: `canEdit` comes with it, and a viewer's
  // services may be ones that take no mentions.
  const mentions = useQuery({
    ...botMentionsQueryOptions(viewer, bot, descriptors.isSuccess),
    staleTime: (query) =>
      missingMentionName(query.state.data) ? 0 : configuredStaleTime(client),
  });
  useNotFoundOnReturn(descriptors, readsAgain);
  useNotFoundOnReturn(mentions, readsAgain);
  const unread = (provider: string) =>
    serviceUnread(descriptors.data, provider) ||
    serviceUnread(mentions.data, provider);
  const supported = [
    offered,
    Boolean(mentions.data?.chatMentions?.length),
    ["github", "linear", "jira", "teams", "gitlab"].some(unread),
  ].some(Boolean);
  const { rows, lastKnown } = readServices(
    supported ? descriptors.data : undefined,
    mentions.data,
    descriptors.isSuccess && mentions.isSuccess,
  );
  const rename = useRecentBotRename(bot.taskId, bot.botChatId);
  const pending =
    descriptors.isFetching ||
    (supported && (mentions.isPending || mentions.isFetching));
  // One read can know of a service just connected before the other does.
  const failed =
    descriptors.isError ||
    (supported && mentions.isError) ||
    (rows === null && !pending);
  const facts = factsOf(descriptors, mentions, failed);
  return {
    viewer,
    client,
    descriptorKey,
    queryKey,
    stamp,
    failed,
    unread,
    retryService: (provider: string) => {
      if (serviceUnread(descriptors.data, provider)) void descriptors.refetch();
      if (serviceUnread(mentions.data, provider)) void mentions.refetch();
    },
    right: connectorRight(facts),
    facts,
    refusal: botConnectorRefusal(descriptors.error ?? mentions.error),
    pending,
    live: withoutRetiredNames(rows ?? [], rename, mentions.dataUpdatedAt),
    /** What the last good read said, kept while a later one fails. */
    lastKnown,
    /** Reads both again. */
    retry: () => {
      void client.refetchQueries({ queryKey: descriptorKey });
      void client.refetchQueries({ queryKey });
    },
  };
}

function labelKey(service: MentionService, scope: MentionScope) {
  return JSON.stringify([
    service.provider,
    service.where?.optionsKind,
    scope.installKey,
    scope.scopeKey,
  ]);
}

/** The same draft when it holds nothing else, so a render settles on it. */
function onlyRemovals(draft: Draft): Draft {
  const changes = new Map(
    [...draft.changes].filter(([, change]) => change.state === "removed"),
  );
  return changes.size === draft.changes.size ? draft : { ...draft, changes };
}

function useMentionDraft(
  stamp: string,
  live: readonly MentionService[],
  unread: (provider: string) => boolean,
  removalsOnly: boolean,
) {
  const [held, setHeld] = useState(() => empty(stamp));
  const owned = held.stamp === stamp ? held : empty(stamp);
  const pending = removalsOnly ? onlyRemovals(owned) : owned;
  const changes = new Map(
    [...pending.changes].filter(([provider]) => !unread(provider)),
  );
  const draft =
    changes.size === pending.changes.size
      ? pending
      : { ...pending, changes, unsaved: true };
  const update = (change: (current: Draft) => Draft) =>
    setHeld((current) => (current.stamp === stamp ? change(current) : current));
  const valid = (change: MentionDraft) =>
    live.some((row) => row.identity === change.identity);
  const services = live.map((row) => {
    if (!row.choice) return row;
    const pending = draft.changes.get(row.provider);
    const change = pending?.identity === row.identity ? pending : row.choice;
    return {
      ...row,
      choice: {
        ...row.choice,
        state: change.state,
        scopes: change.scopes.map((scope) => ({
          ...scope,
          label: draft.labels.get(labelKey(row, scope)) ?? scope.label,
        })),
      },
    };
  });
  const installed = services.filter(
    (row) => row.choice && row.choice.state !== "removed",
  );
  const active = installed.find((row) => row.identity === draft.open) ?? null;
  if (draft.open !== null && active === null) setHeld({ ...draft, open: null });
  else if (draft !== held) setHeld(draft);
  return { draft, update, valid, services, installed, active };
}

// Re-read both cache entries at the point of use. A write may have awaited
// other writes, including writes that invalidate all connector reads.
export function currentMentionRows(
  client: QueryClient,
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
): MentionService[] {
  const descriptorKey = botConnectorQueryKeys.descriptors(viewer, bot);
  const queryKey = botConnectorQueryKeys.mentions(viewer, bot);
  for (const key of [descriptorKey, queryKey]) {
    const state = client.getQueryState(key);
    if (
      state?.status !== "success" ||
      state.isInvalidated ||
      state.fetchStatus !== "idle"
    )
      return [];
  }
  const current =
    client.getQueryData<ConnectorTriggerDescriptors>(descriptorKey);
  const listing = client.getQueryData<MentionListing>(queryKey);
  return current && listing?.canEdit
    ? (mentionServices(current, listing) ?? [])
    : [];
}

interface MentionWriter {
  readonly client: QueryClient;
  readonly viewer: BotConnectorViewer;
  readonly bot: ConnectorBotKey;
  readonly ready: () => boolean;
}

/** Save the same choices from Channels and a connector's Remove action.
 * Recheck the exact installations and the right to edit at the write. */
async function saveMentionChoices(
  { client, viewer, bot, ready }: MentionWriter,
  sendable: readonly {
    readonly change: MentionDraft;
    readonly write: ConnectorMentionUpdate;
  }[],
): Promise<boolean> {
  const saved = await Promise.all(
    sendable.map(async ({ change, write }) => {
      if (
        !ready() ||
        !currentMentionRows(client, viewer, bot).some(
          (row) => row.identity === change.identity,
        )
      )
        return false;
      if (
        write.provider === "linear" &&
        change.state !== "removed" &&
        linearStatusUnread(client, viewer, bot)
      )
        return false;
      try {
        await sendBotConnectorRead(viewer, {
          op: "mentions.update",
          write,
        });
        return true;
      } catch {
        return false;
      }
    }),
  );
  await Promise.all([
    refreshBotConnectorReads(client, {
      queryKey: botConnectorQueryKeys.mentions(viewer, bot),
    }),
    refreshBotConnectorReads(client, {
      queryKey: botConnectorQueryKeys.bindings(viewer, bot),
    }),
  ]);
  return saved.every(Boolean);
}

export function removeMentionService(
  writer: MentionWriter,
  service: MentionService,
): Promise<boolean> {
  const { bot } = writer;
  const installKey = firstInstall(service);
  if (!service.answers || !installKey) return Promise.resolve(false);
  const change: MentionDraft = {
    identity: service.identity,
    installKey,
    state: "removed",
    scopes: [],
  };
  const write = mentionWrite(bot, service.provider, change);
  if (!write) return Promise.resolve(false);
  return saveMentionChoices(writer, [{ change, write }]);
}

function firstInstall(service: MentionService): string | undefined {
  return service.installs.map((item) => item.installKey).sort()[0];
}

function linearStatusUnread(
  client: QueryClient,
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
): boolean {
  const status = client.getQueryState<ChatServices>(
    botConnectorQueryKeys.chatServices(viewer, bot),
  );
  return status?.status === "error" || serviceUnread(status?.data, "linear");
}

function mentionNameWrites(
  names: MentionNames,
  unsaved: boolean,
  reported: () => void,
): BotSettingsFieldWrite[] {
  const writes: BotSettingsFieldWrite[] = [];
  if (unsaved)
    writes.push({
      field: "Channels",
      write: () => {
        reported();
        return Promise.resolve(false);
      },
    });
  if (names.unsaved)
    writes.push({
      field: "Mention name",
      write: names.reportUnsaved,
    });
  if (names.dirty)
    writes.push({
      phase: "mention-name",
      field: "Mention name",
      write: names.save,
    });
  return writes;
}

export function useBotMentions(
  bot: ConnectorBotKey,
  canEdit: boolean,
  /** Drops every held edit except the removal of a service. */
  removalsOnly: boolean,
): BotMentionsForm {
  const {
    viewer,
    client,
    queryKey,
    stamp,
    failed,
    unread,
    retryService,
    facts,
    refusal,
    pending,
    live,
  } = useMentionReads(bot, canEdit);
  const editable = canEdit && viewer.ready && !failed && !pending;
  const ready = useLiveFlag(editable);
  const { draft, update, valid, services, installed, active } = useMentionDraft(
    stamp,
    live,
    unread,
    removalsOnly,
  );

  const currentRows = () => currentMentionRows(client, viewer, bot);
  const mayEdit = (identity: string) =>
    ready() && currentRows().some((row) => row.identity === identity);
  const names = useMentionNames({
    bot,
    viewer,
    // Another stamp starts the names clean, whichever edit is open or accepted.
    stamp: removalsOnly ? `${stamp}:removals-only` : stamp,
    services: installed,
    unread,
    unreadNow: (provider) =>
      serviceUnread(
        client.getQueryData<ConnectorTriggerDescriptors>(
          botConnectorQueryKeys.descriptors(viewer, bot),
        ),
        provider,
      ) ||
      serviceUnread(client.getQueryData<MentionListing>(queryKey), provider),
    ready,
    currentRows,
  });
  useBotServiceRereads(
    viewer,
    bot,
    [
      !viewer.ready,
      failed,
      pending,
      live.length === 0,
      names.editing !== null,
      names.pending,
      names.dirty,
      draft.changes.size > 0,
    ].includes(true),
  );
  // A conflict outlives a failed list refresh. Only the same installation
  // and still-covered workspace target can restore the editable surface.
  const restore = names.editingService?.identity;
  if (restore && restore !== draft.open) {
    update((current) => ({ ...current, open: restore }));
  }
  const unavailable =
    names.unavailable ||
    [...draft.changes.values()].some((change) => !valid(change));
  const refreshMentions = () => refreshBotConnectorReads(client, { queryKey });
  const refresh = () =>
    refreshBotConnectorReads(client, botConnectorReadsOf(viewer, bot));

  function keepChanges(keep: (change: MentionDraft) => boolean) {
    update((current) => ({
      ...current,
      changes: new Map([...current.changes].filter(([, item]) => keep(item))),
    }));
  }
  function close(next: () => void) {
    update((current) => ({ ...current, open: null }));
    // "Only in" left with no place picked is no choice.
    keepChanges(
      (change) => change.state !== "narrowed" || change.scopes.length > 0,
    );
    next();
  }
  function leave(next: () => void) {
    if (names.lostTarget || (!names.editing && !names.pending)) close(next);
    else if (!names.pending && names.editing?.error) {
      // It was refused and the reason is shown: leaving drops it.
      names.giveUp();
      close(next);
    } else
      void names.mayLeave().then((ok) => {
        if (ok) close(next);
      });
  }
  function choose(
    service: MentionService,
    state: MentionDraft["state"],
    scopes: MentionDraft["scopes"],
  ) {
    const { provider, identity } = service;
    const original = live.find((item) => item.identity === identity)?.choice;
    // All and Remove replace the provider's whole choice. Their install
    // witnesses connectivity only and never selects a workspace name.
    const installKey = firstInstall(service);
    if (!original || !installKey || !mayEdit(identity)) return;
    const change = { identity, state, scopes, installKey };
    if (state === "removed") names.discardProvider(provider);
    update((current) => {
      const changes = new Map(current.changes);
      const labels = new Map(current.labels);
      for (const scope of scopes)
        if (scope.label) labels.set(labelKey(service, scope), scope.label);
      if (sameChoice(original, change)) changes.delete(provider);
      else changes.set(provider, change);
      return { ...current, changes, labels };
    });
  }
  // Off and on again before the write gives back what is stored, places included.
  function toggle(service: MentionService, on: boolean) {
    const stored = live.find(
      (item) => item.identity === service.identity,
    )?.choice;
    const next = () => {
      if (on && stored && stored.state !== "removed")
        choose(service, stored.state, stored.scopes);
      else choose(service, on ? "everywhere" : "removed", []);
    };
    // Going off drops this service's name edit, refused or not. The check is
    // still awaited: its answer would bring the edit back.
    if (!on && names.editing?.provider === service.provider)
      void names.accept().then(() => close(next));
    else leave(next);
  }

  const writes = mentionNameWrites(names, draft.unsaved, () =>
    update((current) => ({ ...current, unsaved: false })),
  );
  // "Only in" with no place picked yet stays held and is not sent.
  const sendable = [...draft.changes].flatMap(([provider, change]) => {
    const write = mentionWrite(bot, provider, change);
    return write === null ? [] : [{ provider, change, write }];
  });
  if (sendable.length > 0)
    writes.push({
      phase: "mentions",
      field: "Channels",
      write: async () => {
        const saved = await saveMentionChoices(
          { client, viewer, bot, ready },
          sendable,
        );
        // Landed or not, each row now shows what is stored.
        update((current) => {
          const changes = new Map(current.changes);
          for (const { provider, change } of sendable)
            if (changes.get(provider) === change) changes.delete(provider);
          return { ...current, changes };
        });
        return saved;
      },
    });
  return {
    services,
    installed,
    ...facts,
    active,
    names,
    failed,
    unread,
    retryService,
    refusal,
    pending,
    unavailable,
    writes,
    saveBlocked:
      names.pending ||
      names.lostTarget ||
      // After a failed read the writes go through and answer that they failed.
      (writes.length > 0 && !failed && (!editable || unavailable)),
    retry: () => void refresh(),
    refreshNames: refreshMentions,
    discard: () => {
      names.discardUnavailable();
      keepChanges(valid);
    },
    revert: () => {
      names.revert();
      update((current) => ({ ...current, unsaved: false, changes: new Map() }));
    },
    leave,
    toggle,
    choose,
    show: (service) =>
      update((current) => ({ ...current, open: service.identity })),
  };
}
