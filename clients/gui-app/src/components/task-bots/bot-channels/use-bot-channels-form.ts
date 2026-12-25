import { useTelegramClaimMutation } from "@/hooks/bot-connectors/use-telegram-claim-mutation";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import type { BotBindingsList } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { bindingWrite } from "@/hooks/bot-triggers/bot-trigger-model";
import { useEffect, useState } from "react";
import {
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  BotChannel,
  BotChannelProvider,
  ConnectedBotChannel,
  ConnectorBindingDetails,
  ConnectorBotKey,
  SlackConnectedChannel,
  SlackChannelRefusal,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { TeamsAppResponse } from "@traycer/protocol/environment/connector-teams-app";
import {
  useBotSlackApp,
  type BotSlackApp,
} from "@/hooks/bot-connectors/use-bot-slack-app";
import {
  useBotTeamsApp,
  type BotTeamsApp,
} from "@/hooks/bot-connectors/use-bot-teams-app";
import {
  BotConnectorSettingsError,
  botConnectorReadsOf,
  refreshBotConnectorReads,
  sendBotConnectorCall,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import {
  liveSignIn,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  sendBotPicture,
  type SavedBotLook,
} from "@/hooks/bot-connectors/bot-picture-upload";
import {
  withChannel,
  useBotChannelUpdateMutation,
  type BotChannelUpdate,
} from "@/hooks/bot-connectors/use-bot-channel-update-mutation";
import {
  useBotChannelsQuery,
  useMayChangeBotChannels,
  type BotChannelsRead,
} from "@/hooks/bot-connectors/use-bot-channels-query";
import { isKnownOnGitlab } from "@/hooks/bot-connectors/use-bot-gitlab";
import { useSlackChannelBindingsQuery } from "@/hooks/bot-connectors/use-slack-channel-bindings-query";
import {
  useSlackChannelOptionsQuery,
  type SlackChannelOptions,
} from "@/hooks/bot-connectors/use-slack-channel-options-query";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
} from "@/lib/query-keys";
import type { BotMentionsForm } from "./use-bot-mentions";
import {
  DEFAULT_SLACK_CHANNEL_SELECTION,
  handleOfInput,
  isValidHandle,
  prefillHandle,
  sameTriggers,
  selectionOfTriggers,
  triggersOfSelection,
  type SlackChannelSelection,
} from "@/components/task-bots/bot-channels/slack-channel-model";

/** One field's write in the Edit bot window; answers whether it landed. */
export interface BotSettingsFieldWrite {
  readonly field: string;
  readonly phase?: "trigger" | "mention-name" | "mentions" | "install";
  readonly write: () => Promise<boolean>;
}

/** A channel row as the form shows it: stored, or added and not yet saved. */
export interface SlackChannelRow {
  readonly id: string;
  readonly scopeKey: string;
  readonly selection: SlackChannelSelection;
}

/**
 * A read the section draws from: drawn only once it has answered; an outage
 * offers a retry, and a refusal draws nothing.
 */
export type ReadStatus = "pending" | "ready" | "outage" | "refused";

interface AddedChannel {
  /** Minted once, so a create sent twice returns the row it stored. */
  readonly id: string;
  readonly scopeKey: string;
  readonly installKey: string;
}

/** A pick the person changed, and what the row showed when they first did. */
interface TouchedPick<T> {
  readonly value: T;
  readonly base: T;
}

/**
 * The picks the person changed on a row. Every other pick follows the
 * stored row, so a newer row read after a conflict keeps another writer's
 * changes; a pick set back to what it was is no change at all.
 */
interface TouchedPicks {
  readonly mention: TouchedPick<boolean> | null;
  readonly everyMessage: TouchedPick<boolean> | null;
  readonly emoji: TouchedPick<boolean> | null;
  readonly emojiName: TouchedPick<string> | null;
}
type HandleEdit = {
  readonly installKey: string | null;
  readonly text: string;
};

type ChannelEdit = TouchedPicks | "removed";
type ChannelEdits = Readonly<Record<string, ChannelEdit>>;

/**
 * What the person changed, for one bot under one sign-in: the stamp names the
 * bot, the viewer and the client's session, and `client` the client itself.
 * Only changes that have not landed are held.
 */
interface Draft {
  readonly panel: {
    readonly provider: BotChannelProvider;
    readonly installKey: string | null;
  } | null;
  readonly unavailable: readonly BotChannelProvider[];
  readonly rulesInstallKey: string | null;
  readonly installs: Partial<Record<BotChannelProvider, BotChannelUpdate>>;
  readonly stamp: string;
  readonly client: BotConnectorSettingsClient;
  readonly handleEdit: HandleEdit | null;
  readonly handleUnsavedNotice: string | null;
  readonly renameRefusal: {
    readonly installKey: string;
    readonly handle: string;
    readonly code: SlackChannelRefusal;
  } | null;
  readonly edits: ChannelEdits;
  readonly added: ReadonlyArray<AddedChannel>;
}

export interface BotChannelsForm {
  readonly unavailable: readonly BotChannelProvider[];
  readonly discardUnavailable: () => void;
  readonly panel: BotChannelProvider | null;
  readonly setPanel: (panel: BotChannelProvider | null) => void;
  readonly installs: Draft["installs"];
  readonly setInstall: (
    entry: ConnectedBotChannel,
    edit: BotChannelUpdate | null,
  ) => void;
  readonly claimUrl: string | null;
  readonly bot: ConnectorBotKey;
  readonly canEdit: boolean;
  /** The bot is the person's to edit, whatever the server lets them connect. */
  readonly editsBot: boolean;
  /** The chat apps, without Slack where the bot has a Slack app of its own. */
  readonly channels: UseQueryResult<ReadonlyArray<BotChannel>>;
  readonly slackApp: BotSlackApp;
  readonly teamsApp: BotTeamsApp;
  /** The bot as saved, which is what it is called in Teams. */
  readonly named: {
    readonly name: string;
    readonly description: string | null;
  };
  /**
   * Telegram's Connect was pressed in this window for this bot and sign-in:
   * the channels read is sent again every few seconds until Telegram reads
   * connected, or the settings close.
   */
  readonly pressTelegram: () => void;
  readonly claimPending: boolean;
  readonly claimFailed: boolean;
  readonly options: UseQueryResult<SlackChannelOptions>;
  /** The handle field's text: the person's edit, else Slack's, else the prefill. */
  readonly handleText: string;
  readonly setHandleText: (text: string) => void;
  /** The refusal that still applies to the displayed Slack handle. */
  readonly slackRefusal: SlackChannelRefusal | null;
  readonly handleUnsavedNotice: string | null;
  readonly channelList: ReadStatus;
  /** A read of the bound channels is in flight, a retry's included. */
  readonly channelListFetching: boolean;
  readonly retryChannelList: () => void;
  readonly rows: ReadonlyArray<SlackChannelRow>;
  readonly addChannel: (scopeKey: string) => void;
  readonly removeChannel: (id: string) => void;
  readonly setSelection: (id: string, selection: SlackChannelSelection) => void;
  /** What the held edits send, in the order they are listed. */
  readonly writes: ReadonlyArray<BotSettingsFieldWrite>;
  /**
   * An edit that cannot be sent yet: it rests on a read still under way, on a
   * connection that changed, or on another write.
   */
  readonly saveBlocked: boolean;
  /**
   * Puts the stored values back after a write that did not land. A handle
   * Slack refused stays in its field, beside the reason.
   */
  readonly revert: () => void;
  /**
   * The picture Profile's Save sends once the host holds the look as `saved`:
   * while the bot is on Slack or GitLab or has its own app in Teams, the saved
   * look's when the stored one does not show it.
   */
  readonly sendPicture: (saved: SavedBotLook) => Promise<void>;
}

export const HANDLE_FIELD = "Handle";
const CHANNELS_FIELD = "Channels";

/** An edit whose read has failed cannot be sent. */
const UNSENDABLE_WRITE: BotSettingsFieldWrite = {
  field: CHANNELS_FIELD,
  write: () => Promise.resolve(false),
};

function emptyDraft(stamp: string, client: BotConnectorSettingsClient): Draft {
  return {
    stamp,
    client,
    panel: null,
    unavailable: [],
    rulesInstallKey: null,
    installs: {},
    handleEdit: null,
    handleUnsavedNotice: null,
    renameRefusal: null,
    edits: {},
    added: [],
  };
}

function onlyRemovals(draft: Draft): Draft {
  return {
    ...draft,
    installs: Object.fromEntries(
      Object.entries(draft.installs).filter(([, edit]) => !edit.enabled),
    ),
    edits: Object.fromEntries(
      Object.entries(draft.edits).filter(([, edit]) => edit === "removed"),
    ),
    added: [],
    handleEdit: null,
  };
}

/** What the held edits send, and whether that has to wait. */
function channelsFormSave(args: {
  readonly canEdit: boolean;
  readonly channels: UseQueryResult<ReadonlyArray<BotChannel>>;
  readonly bindings: UseQueryResult<ReadonlyArray<ConnectorBindingDetails>>;
  readonly context: WriteContext;
  readonly slack: SlackConnectedChannel | null;
  readonly rename: string | null;
  readonly draft: Draft;
  readonly installs: BotSettingsFieldWrite[];
  /** Another write of these settings is under way. */
  readonly writing: boolean;
}): Pick<BotChannelsForm, "writes" | "saveBlocked"> {
  const { canEdit, channels, bindings, context, slack, rename, draft } = args;
  const channelList = readStatusOf(bindings);
  const unread = editsAwaitingReads({
    context,
    slack,
    rename,
    channels: readStatusOf(channels),
    channelList,
    stored: bindings.data ?? null,
    draft,
  });
  if (unread && (channels.isError || bindings.isError))
    return { writes: [UNSENDABLE_WRITE], saveBlocked: false };
  const writes =
    canEdit && !channels.isError
      ? sectionWrites({
          context,
          slack,
          rename: args.writing ? null : rename,
          stored: channelList === "ready" ? (bindings.data ?? []) : null,
          draft,
        })
      : [];
  if (canEdit && channels.isSuccess)
    appendInstalls(writes, draft.installs, args.installs);
  return {
    writes,
    saveBlocked: unread || draft.unavailable.length > 0 || args.writing,
  };
}

/** The list names a bot's own Slack app as a handle, for older apps. */
function withoutOwnSlack(
  channels: UseQueryResult<ReadonlyArray<BotChannel>>,
  slackApp: BotSlackApp,
): UseQueryResult<ReadonlyArray<BotChannel>> {
  if (!slackApp.own) return channels;
  const others = (all: ReadonlyArray<BotChannel>) =>
    all.filter((entry) => entry.provider !== "slack");
  if (channels.isSuccess) return { ...channels, data: others(channels.data) };
  if (channels.isRefetchError)
    return { ...channels, data: others(channels.data) };
  return channels;
}

/**
 * The bot's Channels section: available providers and Slack settings. Server
 * reads use the bot's full key. An edit is held only until its write lands.
 * Drafts belong to the bot and viewer they were made for: another bot or
 * account starts clean.
 */
export function useBotChannelsForm(args: {
  /** A mention submenu or sheet is open; it closes any channel panel. */
  readonly mentionOpen: boolean;
  readonly bot: ConnectorBotKey;
  readonly botName: string;
  readonly botDescription: string | null;
  /** The bot's look as saved, whose picture a Connect sends when needed. */
  readonly saved: SavedBotLook;
  readonly canEdit: boolean;
  /** Drops every held edit except turning a channel off or removing one. */
  readonly removalsOnly: boolean;
}): BotChannelsForm {
  const { bot } = args;
  const viewer = useBotConnectorViewer();
  const mayChange = useMayChangeBotChannels(bot);
  const editsBot = mayEdit(args.canEdit, viewer);
  const canEdit = editsBot && mayChange;
  const queryClient = useQueryClient();
  const stamp = botDraftStamp(bot, viewer);
  const claim = useClaimableChannels(bot, stamp, viewer, canEdit);
  const sendPicture = (
    saved: SavedBotLook,
    wanted: () => boolean,
  ): Promise<void> => sendBotPicture({ viewer, bot, saved, wanted });
  // Slack is turned on only after this, so the press alone decides that the
  // picture is wanted.
  const connectPicture = (): Promise<void> =>
    sendPicture(args.saved, () => true);
  const slackApp = useBotSlackApp({
    bot,
    botName: args.botName,
    stamp,
    canEdit,
    channels: claim.channels.data,
    connectPicture,
  });
  const teamsApp = useBotTeamsApp({
    bot,
    botName: args.botName,
    canEdit,
    connectPicture,
  });
  const channels = withoutOwnSlack(claim.channels, slackApp);
  const slack = connectedSlack(channels.data);
  const installKey = slack?.installKey ?? null;
  const bindings = useSlackChannelBindingsQuery(bot, installKey);
  const options = useSlackChannelOptionsQuery(bot, installKey);

  const {
    draft: held,
    update,
    updateLater,
    discardUnavailable,
  } = useChannelDraft(viewer, stamp, channels, args.mentionOpen);
  const draft = args.removalsOnly ? onlyRemovals(held) : held;
  const channelList = readStatusOf(bindings);
  const rows =
    channelList === "ready"
      ? channelRows(bindings.data ?? [], draft.edits, draft.added)
      : [];
  const { installs } = draft;
  const handle = handleDraft(slack, draft, args.botName);
  const rename = installs.slack === undefined ? handle.rename : null;
  const installMutation = useBotChannelUpdateMutation(bot, connectPicture);
  const context: WriteContext = {
    viewer,
    queryClient,
    bot,
    update: updateLater,
  };
  const channelUpdatePending =
    useIsMutatingOf({
      mutationKey: botConnectorMutationKeys.updateChannel(viewer, bot),
    }) > 0;
  const { writes, saveBlocked } = channelsFormSave({
    canEdit,
    channels,
    bindings,
    context,
    slack,
    rename,
    draft,
    installs: installWrites(
      context,
      installs,
      handleOfInput(handle.text),
      installMutation.mutateAsync,
    ),
    writing: claim.claimPending || channelUpdatePending,
  });

  return {
    bot,
    canEdit,
    editsBot,
    ...claim,
    channels,
    slackApp,
    teamsApp,
    named: { name: args.botName, description: args.botDescription },
    unavailable: draft.unavailable,
    discardUnavailable,
    panel: draft.panel?.provider ?? null,
    setPanel: (panel) =>
      updateLater((current) => ({
        ...current,
        panel: panel === null ? null : { provider: panel, installKey: null },
      })),
    installs,
    setInstall: (entry, edit) =>
      update((current) => {
        const next = { ...current.installs };
        if (edit === null || edit.enabled === entry.enabled)
          delete next[entry.provider];
        else next[entry.provider] = edit;
        if (entry.provider === "slack" && edit?.enabled === false) {
          return {
            ...current,
            installs: next,
            edits: {},
            added: [],
            handleEdit: null,
            renameRefusal: null,
          };
        }
        return {
          ...current,
          installs: next,
          unavailable: current.unavailable.filter(
            (provider) => provider !== entry.provider,
          ),
        };
      }),
    options,
    handleText: handle.text,
    setHandleText: (text) =>
      update((current) => ({
        ...current,
        handleEdit: { installKey, text },
        handleUnsavedNotice: null,
        renameRefusal: null,
      })),
    slackRefusal: handle.refusal,
    handleUnsavedNotice: draft.handleUnsavedNotice,
    channelList,
    channelListFetching: bindings.isFetching,
    retryChannelList: () => void bindings.refetch(),
    rows,
    addChannel: (scopeKey) => {
      if (channelList !== "ready") return;
      if (rows.some((row) => row.scopeKey === scopeKey)) return;
      const id = crypto.randomUUID();
      if (slack === null) return;
      update((current) => {
        const installs = { ...current.installs };
        if (slack.enabled) delete installs.slack;
        else
          installs.slack = {
            provider: "slack",
            installKey: slack.installKey,
            enabled: true,
            handle: handleOfInput(handle.text),
          };
        const removed = bindings.data?.find(
          (item) =>
            item.scopeKey === scopeKey && current.edits[item.id] === "removed",
        );
        if (removed !== undefined)
          return {
            ...current,
            installs,
            edits: withoutKey(current.edits, removed.id),
          };
        return {
          ...current,
          installs,
          added: [
            ...current.added,
            { id, scopeKey, installKey: slack.installKey },
          ],
        };
      });
    },
    removeChannel: (id) =>
      update((current) => {
        const installs = { ...current.installs };
        if (rows.length === 1 && !slack?.enabled) delete installs.slack;
        // A lost create response leaves the minted id in both the draft
        // and the recovered list. A stored rule still needs a delete.
        const next = retireChannel(id)({ ...current, installs });
        if (!bindings.data?.some((binding) => binding.id === id)) return next;
        return {
          ...next,
          rulesInstallKey: installKey,
          edits: { ...next.edits, [id]: "removed" },
        };
      }),
    setSelection: (id, selection) => {
      const shown = rows.find((row) => row.id === id);
      if (shown === undefined) return;
      update((current) => {
        const edit = editOf(current.edits, id);
        if (edit === "removed") return current;
        const touched = touchPicks(edit, shown.selection, selection);
        return {
          ...current,
          rulesInstallKey: installKey,
          edits:
            touched === null
              ? withoutKey(current.edits, id)
              : { ...current.edits, [id]: touched },
        };
      });
    },
    writes,
    saveBlocked,
    revert: () =>
      updateLater((current) => ({
        ...emptyDraft(stamp, viewer.client),
        panel: current.panel,
        handleEdit: current.renameRefusal === null ? null : current.handleEdit,
        handleUnsavedNotice: current.handleUnsavedNotice,
        renameRefusal: current.renameRefusal,
      })),
    sendPicture: async (saved) => {
      const isShown = (): boolean =>
        slackIsOn(queryClient, viewer, bot) ||
        hasTeamsApp(queryClient, viewer, bot) ||
        isKnownOnGitlab(queryClient, viewer, bot) ||
        // An add under way took the look the bot had when it was pressed.
        queryClient.isMutating({
          mutationKey: botConnectorMutationKeys.writeGitlab(viewer, bot),
        }) > 0;
      if (canEdit && isShown()) await sendPicture(saved, isShown);
    },
  };
}

/** Whether the bot can be messaged in a chat service. */
export function inChatService(
  channels: ReadonlyArray<BotChannel>,
  mentions: BotMentionsForm,
): boolean {
  return (
    channels.some(
      (entry) =>
        entry.state === "connected" &&
        entry.enabled &&
        // Once the mentions list a service, they say whether the bot is in it.
        !mentions.services.some(
          (service) => service.provider === entry.provider,
        ),
    ) ||
    mentions.services.some(
      (service) =>
        service.answers &&
        (service.provider === "discord" || service.provider === "teams"),
    )
  );
}

/** Whether Slack is on as the last channels read answers; false if it failed. */
function slackIsOn(
  queryClient: QueryClient,
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
): boolean {
  const read = queryClient.getQueryState<BotChannelsRead>(
    botConnectorQueryKeys.channels(viewer, bot),
  );
  return (
    read?.status === "success" &&
    connectedSlack(read.data?.channels)?.enabled === true
  );
}

/** Whether the bot has its own Teams app as the last read answers; false if it failed. */
function hasTeamsApp(
  queryClient: QueryClient,
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
): boolean {
  const app = queryClient.getQueryState<TeamsAppResponse>(
    botConnectorQueryKeys.teamsApp(viewer, bot),
  );
  return (
    app?.status === "success" &&
    app.data !== undefined &&
    "installKey" in app.data.teamsApp
  );
}

/**
 * Edits wait for a sign-in the client and the signed-in viewer agree on, so
 * none is made for one account while the other is drawn.
 */
function mayEdit(canEdit: boolean, viewer: BotConnectorViewer): boolean {
  return canEdit && viewer.ready;
}

/** Names the bot, the viewer and the client's session a draft belongs to. */
export function botDraftStamp(
  bot: ConnectorBotKey,
  viewer: BotConnectorViewer,
): string {
  return JSON.stringify([
    bot.taskId,
    bot.botOwnerKey,
    bot.botChatId,
    viewer.userId,
    viewer.signIn === null ? null : viewer.signIn.session,
  ]);
}

/** A pick after the person set it to `next` while the row showed `shown`. */
function touchPick<T>(
  held: TouchedPick<T> | null,
  shown: T,
  next: T,
): TouchedPick<T> | null {
  if (next === shown) return held;
  const base = held === null ? shown : held.base;
  return next === base ? null : { value: next, base };
}

/** The row's touched picks after a change; null once none differs. */
function touchPicks(
  held: TouchedPicks | null,
  shown: SlackChannelSelection,
  next: SlackChannelSelection,
): TouchedPicks | null {
  const touched: TouchedPicks = {
    mention: touchPick(held?.mention ?? null, shown.mention, next.mention),
    everyMessage: touchPick(
      held?.everyMessage ?? null,
      shown.everyMessage,
      next.everyMessage,
    ),
    emoji: touchPick(held?.emoji ?? null, shown.emoji, next.emoji),
    emojiName: touchPick(
      held?.emojiName ?? null,
      shown.emojiName,
      next.emojiName,
    ),
  };
  return Object.values(touched).every((pick) => pick === null) ? null : touched;
}

function valueOf<T>(pick: TouchedPick<T> | null, base: T): T {
  return pick === null ? base : pick.value;
}

/** A row's picks: the stored (or default) ones under the ones touched. */
function selectionOf(
  base: SlackChannelSelection,
  edit: TouchedPicks | null,
): SlackChannelSelection {
  if (edit === null) return base;
  return {
    mention: valueOf(edit.mention, base.mention),
    everyMessage: valueOf(edit.everyMessage, base.everyMessage),
    emoji: valueOf(edit.emoji, base.emoji),
    emojiName: valueOf(edit.emojiName, base.emojiName),
  };
}

function withoutKey<V>(
  record: Readonly<Record<string, V>>,
  key: string,
): Record<string, V> {
  return Object.fromEntries(
    Object.entries(record).filter(([entry]) => entry !== key),
  );
}

function isAwaited(status: ReadStatus): boolean {
  return status !== "ready";
}

/** Whether a held edit rests on a read that has not answered, or has failed. */
function editsAwaitingReads(args: {
  readonly context: WriteContext;
  readonly slack: SlackConnectedChannel | null;
  /** The rename held, as far as the last channels read tells. */
  readonly rename: string | null;
  readonly channels: ReadStatus;
  readonly channelList: ReadStatus;
  readonly stored: ReadonlyArray<ConnectorBindingDetails> | null;
  readonly draft: Draft;
}): boolean {
  const { draft, slack, stored } = args;
  const channelsAwaited = isAwaited(args.channels);
  const renameHeld =
    args.rename !== null || (slack === null && draft.handleEdit !== null);
  const channelEditsHeld =
    slack === null || stored === null
      ? Object.keys(draft.edits).length > 0 || draft.added.length > 0
      : channelWrites(args.context, {
          installKey: slack.installKey,
          stored,
          edits: draft.edits,
          added: draft.added,
        }).length > 0;
  return (
    (Object.keys(draft.installs).length > 0 && channelsAwaited) ||
    (draft.installs.slack?.enabled === true &&
      !slackRulesReady(args.context, draft.installs.slack.installKey)) ||
    (renameHeld && channelsAwaited) ||
    (channelEditsHeld && (channelsAwaited || isAwaited(args.channelList)))
  );
}

/** The one connected Slack install the list names; null for any other answer. */
function connectedSlack(
  channels: ReadonlyArray<BotChannel> | undefined,
): SlackConnectedChannel | null {
  for (const entry of channels ?? []) {
    if (entry.provider === "slack" && entry.state === "connected") {
      return entry;
    }
  }
  return null;
}

function readStatusOf(read: UseQueryResult): ReadStatus {
  if (read.isError) {
    return read.error instanceof BotConnectorSettingsError &&
      read.error.failure.kind !== "unavailable"
      ? "refused"
      : "outage";
  }
  return read.isSuccess ? "ready" : "pending";
}

/**
 * Editing clears a stored taken mark on this install even before Connect.
 * Only a live handle can be renamed, and one Slack refused is not sent again.
 */
function handleDraft(
  slack: SlackConnectedChannel | null,
  draft: Draft,
  botName: string,
): {
  readonly text: string;
  readonly rename: string | null;
  readonly refusal: SlackChannelRefusal | null;
} {
  if (slack === null)
    return { text: prefillHandle(botName), rename: null, refusal: null };
  const edit = draft.handleEdit;
  const edited = edit?.installKey === slack.installKey;
  const text = edited ? edit.text : (slack.handle ?? prefillHandle(botName));
  const handle = handleOfInput(text);
  const held = draft.renameRefusal;
  const refused =
    held?.installKey === slack.installKey && held.handle === handle
      ? held
      : null;
  let refusal = slack.refusal;
  if (refused !== null) {
    refusal = refused.code;
  } else if (edited && refusal === "handle_taken") {
    refusal = null;
  }
  return {
    text,
    rename:
      edited && slack.enabled && refused === null && handle !== slack.handle
        ? handle
        : null,
    refusal,
  };
}

function editOf(edits: ChannelEdits, id: string): ChannelEdit | null {
  return Object.hasOwn(edits, id) ? edits[id] : null;
}

/** The stored rows with the person's edits, then the rows they added. */
function channelRows(
  stored: ReadonlyArray<ConnectorBindingDetails>,
  edits: ChannelEdits,
  added: ReadonlyArray<AddedChannel>,
): SlackChannelRow[] {
  const storedIds = new Set(stored.map((binding) => binding.id));
  const rows: SlackChannelRow[] = [];
  for (const binding of stored) {
    const edit = editOf(edits, binding.id);
    if (edit === "removed") continue;
    rows.push({
      id: binding.id,
      scopeKey: binding.scopeKey,
      selection: selectionOf(selectionOfTriggers(binding.triggers), edit),
    });
  }
  for (const channel of added) {
    const edit = editOf(edits, channel.id);
    if (storedIds.has(channel.id) || edit === "removed") continue;
    rows.push({
      id: channel.id,
      scopeKey: channel.scopeKey,
      selection: selectionOf(DEFAULT_SLACK_CHANNEL_SELECTION, edit),
    });
  }
  return rows;
}

interface WriteContext {
  readonly viewer: BotConnectorViewer;
  readonly queryClient: QueryClient;
  readonly bot: ConnectorBotKey;
  /** Changes the draft these writes were made from, and no later one. */
  readonly update: (change: (current: Draft) => Draft) => void;
}

function sectionWrites(args: {
  readonly context: WriteContext;
  readonly slack: SlackConnectedChannel | null;
  readonly rename: string | null;
  readonly stored: ReadonlyArray<ConnectorBindingDetails> | null;
  readonly draft: Draft;
}): BotSettingsFieldWrite[] {
  const { context, slack, draft } = args;
  return [
    ...handleWrites(context, slack, args.rename),
    ...channelWrites(context, {
      installKey: slack === null ? null : slack.installKey,
      stored: args.stored,
      edits: draft.edits,
      added: draft.added,
    }),
  ];
}

function channelsKey(context: WriteContext): readonly unknown[] {
  return botConnectorQueryKeys.channels(context.viewer, context.bot);
}

/** Asks the read a landed write answered into again, for the server's view. */
function refreshRead(
  context: WriteContext,
  queryKey: readonly unknown[],
): Promise<void> {
  return refreshBotConnectorReads(context.queryClient, { queryKey });
}

/**
 * A write that did not land may mean any of the bot's settings moved (another
 * writer, or the workspace the bot is connected to), so every read the next
 * write draws from is asked again.
 */
function refreshEveryRead(context: WriteContext): Promise<void> {
  return refreshBotConnectorReads(
    context.queryClient,
    botConnectorReadsOf(context.viewer, context.bot),
  );
}

/** A rename of the live handle. */
function handleWrites(
  context: WriteContext,
  slack: SlackConnectedChannel | null,
  handle: string | null,
): BotSettingsFieldWrite[] {
  if (slack === null || handle === null || !isValidHandle(handle)) return [];
  return [
    {
      field: HANDLE_FIELD,
      write: () => writeHandle(context, slack.installKey, handle),
    },
  ];
}

function pendingChannelUpdates(
  queryClient: WriteContext["queryClient"],
  mutationKey: readonly unknown[],
): number {
  return queryClient
    .getMutationCache()
    .findAll({ mutationKey, status: "pending" }).length;
}

function handleRenameMatchesRead(
  queryClient: QueryClient,
  key: readonly unknown[],
  installKey: string,
  handle: string,
): boolean {
  const readback = connectedSlackRead(queryClient, key);
  if (readback === undefined || readback === null || !readback.enabled) {
    return false;
  }
  return readback.installKey === installKey && readback.handle === handle;
}

async function slackLiveForHandleWrite(
  context: WriteContext,
  mutationKey: readonly unknown[],
): Promise<SlackConnectedChannel | null | "blocked"> {
  const key = channelsKey(context);
  const live = connectedSlackRead(context.queryClient, key);
  if (live !== undefined) {
    return live;
  }
  await refreshRead(context, key);
  if (pendingChannelUpdates(context.queryClient, mutationKey) > 0) {
    return "blocked";
  }
  return connectedSlackRead(context.queryClient, key) ?? null;
}

function markSlackWorkspaceChanged(context: WriteContext): void {
  context.update((current) => ({
    ...current,
    handleUnsavedNotice: "The Slack workspace changed. Check the handle.",
    renameRefusal: null,
  }));
}

async function settleHandleRenameReadback(args: {
  readonly context: WriteContext;
  readonly mutationKey: readonly unknown[];
  readonly installKey: string;
  readonly handle: string;
}): Promise<boolean> {
  const { context, mutationKey, installKey, handle } = args;
  const key = channelsKey(context);
  const { queryClient } = context;
  await refreshRead(context, key);
  // A closed window has no reader left, and a refresh skips a read without one.
  await queryClient.refetchQueries({ queryKey: key, type: "inactive" });
  const readback = connectedSlackRead(queryClient, key);
  if (handleRenameMatchesRead(queryClient, key, installKey, handle)) {
    context.update((current) => ({
      ...current,
      handleEdit: null,
      handleUnsavedNotice: null,
      renameRefusal: null,
    }));
    return true;
  }
  if (
    readback !== undefined &&
    readback !== null &&
    readback.installKey !== installKey
  ) {
    markSlackWorkspaceChanged(context);
  } else if (pendingChannelUpdates(queryClient, mutationKey) === 0) {
    await refreshEveryRead(context);
  }
  return false;
}

async function handleChannelUpdateRefusal(
  context: WriteContext,
  installKey: string,
  handle: string,
  error: unknown,
): Promise<boolean> {
  const refusal =
    error instanceof BotConnectorSettingsError &&
    error.failure.kind === "channel_refused"
      ? error.failure.code
      : null;
  if (refusal === null) {
    await refreshEveryRead(context);
    return false;
  }
  // The reason and the field it is about are in Slack's menu.
  context.update((current) => ({
    ...current,
    panel: { provider: "slack", installKey },
    renameRefusal: { installKey, handle, code: refusal },
  }));
  return false;
}

async function writeHandle(
  context: WriteContext,
  installKey: string,
  handle: string,
): Promise<boolean> {
  const { viewer, queryClient, bot } = context;
  const mutationKey = botConnectorMutationKeys.updateChannel(viewer, bot);
  if (pendingChannelUpdates(queryClient, mutationKey) > 0) {
    return false;
  }
  const live = await slackLiveForHandleWrite(context, mutationKey);
  if (live === "blocked" || live === null) {
    return false;
  }
  if (live.installKey !== installKey) {
    markSlackWorkspaceChanged(context);
    return false;
  }
  if (!live.enabled || pendingChannelUpdates(queryClient, mutationKey) > 0) {
    return false;
  }
  const origin = liveSignIn(viewer.client, viewer.signIn);
  if (origin === null) return false;
  try {
    const answer = await sendBotConnectorCall(
      viewer.client,
      {
        op: "channels.update",
        write: { ...bot, provider: "slack", installKey, enabled: true, handle },
      },
      origin,
    );
    if (
      !holdChannelsAnswer(context, (current) =>
        withChannel(current, answer.channel),
      )
    ) {
      await refreshEveryRead(context);
      return false;
    }
    return await settleHandleRenameReadback({
      context,
      mutationKey,
      installKey,
      handle,
    });
  } catch (error: unknown) {
    return handleChannelUpdateRefusal(context, installKey, handle, error);
  }
}

/**
 * One binding call under the sign-in the write started with. Retire an
 * acknowledged edit even when the binding list needs a fresh read, so it is
 * never replayed.
 */
interface ChannelCall {
  readonly send: (origin: BotConnectorSignIn) => Promise<void>;
}

/**
 * Every binding write as one field: they land or fail as "Channels".
 * Removals go first, so a channel removed and added again is free before it
 * is bound again. After a write that lost to a newer row, the rows read again
 * carry the other writer's changes and the current version. Every call is sent
 * only under the sign-in the write started with: one that outlives it stops.
 */
function channelWrites(
  context: WriteContext,
  draft: {
    readonly installKey: string | null;
    readonly stored: ReadonlyArray<ConnectorBindingDetails> | null;
    readonly edits: ChannelEdits;
    readonly added: ReadonlyArray<AddedChannel>;
  },
): BotSettingsFieldWrite[] {
  if (draft.installKey === null || draft.stored === null) return [];
  const stored = storedChannelCalls(context, draft.stored, draft.edits);
  const created = addedChannelCalls(context, {
    installKey: draft.installKey,
    stored: draft.stored,
    edits: draft.edits,
    added: draft.added,
  });
  const later = [...stored.updates, ...created];
  if (stored.removals.length + later.length === 0) return [];
  const { viewer, bot } = context;
  return [
    {
      field: CHANNELS_FIELD,
      write: async () => {
        const origin = liveSignIn(viewer.client, viewer.signIn);
        if (origin === null) return false;
        const live = context.queryClient.getQueryData<BotChannelsRead>(
          channelsKey(context),
        );
        if (connectedSlack(live?.channels)?.installKey !== draft.installKey)
          return false;
        const removed = await Promise.all(
          stored.removals.map((call) => landed(call, origin)),
        );
        const rest = await Promise.all(
          later.map((call) => landed(call, origin)),
        );
        const allLanded = [...removed, ...rest].every(Boolean);
        await (allLanded
          ? refreshRead(context, botConnectorQueryKeys.bindings(viewer, bot))
          : refreshEveryRead(context));
        return allLanded;
      },
    },
  ];
}

async function landed(
  call: ChannelCall,
  origin: BotConnectorSignIn,
): Promise<boolean> {
  try {
    await call.send(origin);
    return true;
  } catch {
    return false;
  }
}

function connectedSlackRead(
  queryClient: QueryClient,
  key: readonly unknown[],
): SlackConnectedChannel | null | undefined {
  const state = queryClient.getQueryState(key);
  if (
    state?.status !== "success" ||
    state.isInvalidated ||
    state.fetchStatus !== "idle"
  ) {
    return undefined;
  }
  return connectedSlack(
    queryClient.getQueryData<BotChannelsRead>(key)?.channels,
  );
}

function holdChannelsAnswer(
  context: WriteContext,
  change: (list: ReadonlyArray<BotChannel>) => ReadonlyArray<BotChannel>,
): boolean {
  const key = channelsKey(context);
  const state = context.queryClient.getQueryState(key);
  if (state?.status !== "success" || state.isInvalidated) return false;
  context.queryClient.setQueryData<BotChannelsRead>(key, (current) =>
    current === undefined
      ? current
      : { ...current, channels: change(current.channels) },
  );
  return true;
}

/** Patching a failed or invalidated list would let Triggers write against it. */
function holdAnswer(
  context: WriteContext,
  change: (
    list: ReadonlyArray<ConnectorBindingDetails>,
  ) => ReadonlyArray<ConnectorBindingDetails>,
): void {
  const { viewer, queryClient, bot } = context;
  const key = botConnectorQueryKeys.bindings(viewer, bot);
  const state = queryClient.getQueryState(key);
  if (state?.status !== "success" || state.isInvalidated) return;
  queryClient.setQueryData<BotBindingsList>(key, (current) =>
    current === undefined
      ? current
      : { ...current, bindings: change(current.bindings) },
  );
}

/** A landed change of a row leaves the draft: its edit and its addition. */
function retireChannel(id: string): (current: Draft) => Draft {
  return (current) => ({
    ...current,
    edits: withoutKey(current.edits, id),
    added: current.added.filter((channel) => channel.id !== id),
  });
}

function landedBinding(
  context: WriteContext,
  binding: ConnectorBindingDetails,
): void {
  holdAnswer(context, (list) =>
    list.some((stored) => stored.id === binding.id)
      ? list.map((stored) => (stored.id === binding.id ? binding : stored))
      : [...list, binding],
  );
  context.update(retireChannel(binding.id));
}

/** Updates and removals of rows the server holds. */
function storedChannelCalls(
  context: WriteContext,
  stored: ReadonlyArray<ConnectorBindingDetails>,
  edits: ChannelEdits,
): { readonly removals: ChannelCall[]; readonly updates: ChannelCall[] } {
  const { viewer, bot } = context;
  const removals: ChannelCall[] = [];
  const updates: ChannelCall[] = [];
  for (const binding of stored) {
    const edit = editOf(edits, binding.id);
    if (edit === null) continue;
    if (edit === "removed") {
      removals.push({
        send: async (origin) => {
          await sendBotConnectorCall(
            viewer.client,
            {
              op: "bindings.remove",
              query: { ...bot, bindingId: binding.id },
            },
            origin,
          );
          holdAnswer(context, (list) =>
            list.filter((stored) => stored.id !== binding.id),
          );
          context.update(retireChannel(binding.id));
        },
      });
      continue;
    }
    const triggers = triggersOfSelection(
      selectionOf(selectionOfTriggers(binding.triggers), edit),
      binding.triggers,
    );
    if (sameTriggers(triggers, binding.triggers)) continue;
    // `updatedAt` stays the version read: the server's compare-and-set
    // token.
    updates.push({
      send: async (origin) => {
        const write = bindingWrite(binding, binding.scopeKey, triggers);
        if (write === null) throw new Error("Invalid Slack channel");
        const answer = await sendBotConnectorCall(
          viewer.client,
          { op: "bindings.update", binding: write },
          origin,
        );
        landedBinding(context, answer.binding);
      },
    });
  }
  return { removals, updates };
}

/** Creates of rows the person added and the server does not hold yet. */
function addedChannelCalls(
  context: WriteContext,
  draft: {
    readonly installKey: string;
    readonly stored: ReadonlyArray<ConnectorBindingDetails>;
    readonly edits: ChannelEdits;
    readonly added: ReadonlyArray<AddedChannel>;
  },
): ChannelCall[] {
  const { viewer, bot } = context;
  const storedIds = new Set(draft.stored.map((binding) => binding.id));
  const calls: ChannelCall[] = [];
  for (const channel of draft.added) {
    const edit = editOf(draft.edits, channel.id);
    if (storedIds.has(channel.id) || edit === "removed") continue;
    const triggers = triggersOfSelection(
      selectionOf(DEFAULT_SLACK_CHANNEL_SELECTION, edit),
      [],
    );
    calls.push({
      send: async (origin) => {
        // The server sets the creator and both times itself; the strict
        // wire still names them.
        const now = new Date().toISOString();
        const answer = await sendBotConnectorCall(
          viewer.client,
          {
            op: "bindings.create",
            binding: {
              id: channel.id,
              provider: "slack",
              installKey: draft.installKey,
              ...bot,
              scopeKey: channel.scopeKey,
              triggers,
              createdByUserId: origin.identity,
              createdAt: now,
              updatedAt: now,
            },
          },
          origin,
        );
        landedBinding(context, answer.binding);
      },
    });
  }
  return calls;
}

const TELEGRAM_CLAIM_LIFETIME_MS = 10 * 60 * 1000;

function useClaimableChannels(
  bot: ConnectorBotKey,
  stamp: string,
  viewer: BotConnectorViewer,
  canEdit: boolean,
) {
  const [telegram, setTelegram] = useState<{
    stamp: string;
    client: BotConnectorSettingsClient;
    url: string;
    expiresAt: number;
  } | null>(null);
  useEffect(() => {
    if (telegram === null) return;
    const timer = window.setTimeout(
      () => setTelegram((current) => (current === telegram ? null : current)),
      Math.max(0, telegram.expiresAt - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [telegram]);
  const claimUrl =
    telegram?.stamp === stamp && telegram.client === viewer.client
      ? telegram.url
      : null;
  if (telegram !== null && claimUrl === null) setTelegram(null);
  const channels = useBotChannelsQuery(bot, claimUrl !== null);
  if (
    claimUrl !== null &&
    channels.data?.some(
      (entry) => entry.provider === "telegram" && entry.state === "connected",
    )
  )
    setTelegram(null);
  const mayClaim = useLiveFlag(
    canEdit &&
      claimUrl === null &&
      channels.isSuccess &&
      channels.data.some(
        (entry) =>
          entry.provider === "telegram" && entry.state === "not_connected",
      ),
  );
  const claim = useTelegramClaimMutation(
    bot,
    (url, startedAt) =>
      setTelegram({
        stamp,
        client: viewer.client,
        url,
        expiresAt: startedAt + TELEGRAM_CLAIM_LIFETIME_MS,
      }),
    mayClaim,
  );
  const slot = useWriteSlot<"claim">();
  return {
    channels,
    claimUrl,
    claimPending: slot.holder !== null,
    claimFailed: claim.isError,
    pressTelegram: () => {
      if (!mayClaim()) return;
      const release = slot.take("claim");
      if (release === null) return;
      void claim
        .mutateAsync(undefined)
        .catch(() => undefined)
        .finally(release);
    },
  };
}

// A disabled install can retain active rules. A previous workspace's
// cached list cannot tell us what re-enabling this one would start.
function slackRulesReady(context: WriteContext, installKey: string): boolean {
  const state = context.queryClient.getQueryState<BotBindingsList>(
    botConnectorQueryKeys.bindings(context.viewer, context.bot),
  );
  return (
    state?.status === "success" &&
    !state.isInvalidated &&
    state.fetchStatus === "idle" &&
    state.data !== undefined &&
    state.data.bindings.every(
      (row) => row.provider !== "slack" || row.installKey === installKey,
    )
  );
}

function installWrites(
  context: WriteContext,
  installs: Draft["installs"],
  handle: string,
  mutate: (change: BotChannelUpdate) => Promise<ConnectedBotChannel>,
): BotSettingsFieldWrite[] {
  const edits = Object.values(installs);
  if (edits.length === 0) return [];
  // Each update refreshes the entire bot, so wait for that read before starting the next.
  const send = async (index: number): Promise<boolean> => {
    const change = edits[index];
    const { viewer, queryClient } = context;
    if (liveSignIn(viewer.client, viewer.signIn) === null) return false;
    const current = queryClient.getQueryData<BotChannelsRead>(
      channelsKey(context),
    );
    if (
      !current?.channels.some(
        (entry) =>
          entry.provider === change.provider &&
          entry.state === "connected" &&
          entry.installKey === change.installKey,
      )
    )
      return false;
    const slack = change.provider === "slack" && change.enabled;
    if (slack && !slackRulesReady(context, change.installKey)) return false;
    try {
      await mutate(slack ? { ...change, handle } : change);
      context.update((current) => {
        const next = { ...current.installs };
        delete next[change.provider];
        return {
          ...current,
          installs: next,
        };
      });
    } catch (error) {
      if (slack)
        return handleChannelUpdateRefusal(
          context,
          change.installKey,
          handle,
          error,
        );
      return false;
    }
    return index + 1 === edits.length || send(index + 1);
  };
  return [
    {
      field: CHANNELS_FIELD,
      phase: "install",
      write: () => send(0),
    },
  ];
}

function useChannelDraft(
  viewer: BotConnectorViewer,
  stamp: string,
  channels: UseQueryResult<readonly BotChannel[]>,
  mentionOpen: boolean,
) {
  const { client } = viewer;
  const owns = (candidate: Draft): boolean =>
    candidate.stamp === stamp && candidate.client === client;
  const [held, setHeld] = useState<Draft>(() => emptyDraft(stamp, client));
  // Another bot, viewer or sign-in drops the held draft for good, so
  // switching back does not bring it back.
  if (!owns(held)) setHeld(emptyDraft(stamp, client));
  const draft = owns(held) ? held : emptyDraft(stamp, client);
  // A change lands on the draft of the bot and sign-in it was made for; one
  // answered after a switch to another changes nothing.
  const update = (change: (current: Draft) => Draft): void =>
    setHeld((current) =>
      change(owns(current) ? current : emptyDraft(stamp, client)),
    );
  const updateLater = (change: (current: Draft) => Draft): void =>
    setHeld((current) => (owns(current) ? change(current) : current));

  const checked = reconcilePanel(
    channels.isSuccess ? markUnavailable(draft, channels.data) : draft,
    channels,
    mentionOpen,
  );
  if (checked !== draft) setHeld(checked);
  // Keep unavailable choices in the held draft. Never apply them to the
  // new install, even if it advertises the same scope or binding keys.
  const visible = withoutUnavailable(checked);
  return {
    draft: { ...visible, unavailable: checked.unavailable },
    update,
    updateLater,
    discardUnavailable: () => update(withoutUnavailable),
  };
}

// A menu belongs to the install it opened on. Retire it independently of
// any edits, including when a failed refresh leaves old data in the cache.
// The editor shows one menu at a time: an open mention menu, including one a
// refresh restored for a held name edit, retires the channel menu.
function reconcilePanel(
  draft: Draft,
  channels: UseQueryResult<readonly BotChannel[]>,
  mentionOpen: boolean,
): Draft {
  const { panel } = draft;
  if (panel === null) return draft;
  if (mentionOpen) return { ...draft, panel: null };
  if (channels.isPending) return draft;
  if (channels.isError) return { ...draft, panel: null };
  const { provider, installKey } = panel;
  const entry = channels.data.find((item) => item.provider === provider);
  if (
    entry === undefined ||
    (provider === "slack" && draft.unavailable.includes(provider))
  )
    return { ...draft, panel: null };
  if (entry.state === "not_connected")
    return provider === "telegram" && installKey === null
      ? draft
      : { ...draft, panel: null };
  if (installKey === null)
    return { ...draft, panel: { provider, installKey: entry.installKey } };
  return installKey === entry.installKey ? draft : { ...draft, panel: null };
}

function markUnavailable(draft: Draft, channels: readonly BotChannel[]): Draft {
  const missing = new Set(draft.unavailable);
  for (const edit of Object.values(draft.installs)) {
    if (
      !channels.some(
        (item) =>
          item.state === "connected" &&
          item.provider === edit.provider &&
          item.installKey === edit.installKey,
      )
    )
      missing.add(edit.provider);
  }
  const key = connectedSlack(channels)?.installKey;
  if (
    draft.added.some((item) => item.installKey !== key) ||
    (Object.keys(draft.edits).length > 0 && draft.rulesInstallKey !== key) ||
    (draft.handleEdit !== null && draft.handleEdit.installKey !== key)
  )
    missing.add("slack");
  return missing.size === draft.unavailable.length
    ? draft
    : { ...draft, panel: null, unavailable: [...missing] };
}

function withoutUnavailable(draft: Draft): Draft {
  if (draft.unavailable.length === 0) return draft;
  const installs = { ...draft.installs };
  for (const provider of draft.unavailable) delete installs[provider];
  const clean: Draft = { ...draft, installs, unavailable: [] };
  if (!draft.unavailable.includes("slack")) return clean;
  return {
    ...clean,
    edits: {},
    added: [],
    rulesInstallKey: null,
    handleEdit: null,
    renameRefusal: null,
    handleUnsavedNotice: null,
  };
}

// A disabled Slack install may still hold live rules for the old channels.
// Only re-enable it once every removal, edit and addition has landed.
function appendInstalls(
  writes: BotSettingsFieldWrite[],
  installs: Draft["installs"],
  changes: BotSettingsFieldWrite[],
): void {
  const index = writes.findIndex((write) => write.field === CHANNELS_FIELD);
  if (!installs.slack?.enabled || index < 0) {
    writes.push(...changes);
    return;
  }
  const rules = writes[index];
  const activation = changes[0];
  writes[index] = {
    ...activation,
    write: async () => (await rules.write()) && activation.write(),
  };
}
