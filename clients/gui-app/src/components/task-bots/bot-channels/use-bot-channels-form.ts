import { useContext, useState } from "react";
import {
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  ConnectorBotAudience,
  ConnectorBotAudienceResponse,
} from "@traycer/protocol/environment/connector-bot-audience";
import type {
  BotChannel,
  ConnectorBindingRead,
  ConnectorBotKey,
  SlackConnectedChannel,
  SlackChannelRefusal,
} from "@traycer/protocol/environment/connector-bot-settings";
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
  BotPictureRoutesContext,
  connectPicture,
  publishSavedLook,
  type SavedBotLook,
} from "@/hooks/bot-connectors/bot-picture-upload";
import { useBotAudienceQuery } from "@/hooks/bot-connectors/use-bot-audience-query";
import { withChannel } from "@/hooks/bot-connectors/use-bot-channel-update-mutation";
import { useBotChannelsQuery } from "@/hooks/bot-connectors/use-bot-channels-query";
import { useBotPictureQuery } from "@/hooks/bot-connectors/use-bot-picture-query";
import { useSlackChannelBindingsQuery } from "@/hooks/bot-connectors/use-slack-channel-bindings-query";
import {
  useSlackChannelOptionsQuery,
  type SlackChannelOptions,
} from "@/hooks/bot-connectors/use-slack-channel-options-query";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
} from "@/lib/query-keys";
import {
  DEFAULT_SLACK_CHANNEL_SELECTION,
  handleOfInput,
  isValidHandle,
  isValidSelection,
  prefillHandle,
  sameTriggers,
  selectionOfTriggers,
  triggersOfSelection,
  type SlackChannelSelection,
} from "@/components/task-bots/bot-channels/slack-channel-model";

/** One field's write on the bot settings Save; answers whether it landed. */
export interface BotSettingsFieldWrite {
  readonly field: string;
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
  /** Minted once, so a Save that is retried returns the row it stored. */
  readonly id: string;
  readonly scopeKey: string;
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
 * Only changes Save has not landed are held.
 */
interface Draft {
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
  readonly audienceEdit: ConnectorBotAudience | null;
}

export interface BotChannelsForm {
  readonly bot: ConnectorBotKey;
  readonly canEdit: boolean;
  readonly channels: UseQueryResult<ReadonlyArray<BotChannel>>;
  /** The connected Slack install, when the server reported one. */
  readonly slack: SlackConnectedChannel | null;
  /**
   * Telegram's Connect was pressed in this window for this bot and sign-in:
   * the channels read is sent again every few seconds until Telegram reads
   * connected, or the settings close.
   */
  readonly pressTelegram: () => void;
  readonly options: UseQueryResult<SlackChannelOptions>;
  /** The handle field's text: the person's edit, else Slack's, else the prefill. */
  readonly handleText: string;
  readonly setHandleText: (text: string) => void;
  /** Whether Slack refused the handle the field shows as taken. */
  readonly handleTaken: boolean;
  readonly handleUnsavedNotice: string | null;
  readonly channelList: ReadStatus;
  /** A read of the bound channels is in flight, a retry's included. */
  readonly channelListFetching: boolean;
  readonly retryChannelList: () => void;
  readonly audienceRead: ReadStatus;
  readonly audienceFetching: boolean;
  readonly retryAudience: () => void;
  readonly rows: ReadonlyArray<SlackChannelRow>;
  readonly addChannel: (scopeKey: string) => void;
  readonly removeChannel: (id: string) => void;
  readonly setSelection: (id: string, selection: SlackChannelSelection) => void;
  readonly audienceValue: ConnectorBotAudience | null;
  readonly setAudience: (audience: ConnectorBotAudience) => void;
  /** What Save writes for this section, in the order they are listed. */
  readonly writes: ReadonlyArray<BotSettingsFieldWrite>;
  /**
   * A pick Save cannot send, or an edit whose read has not answered (Save
   * would drop it); Save stays off until it is fixed or the read recovers.
   */
  readonly saveBlocked: boolean;
  /**
   * The picture step of a Save, run once the host holds the look as `saved`:
   * while the bot is live on Slack, it sends the saved look's picture when
   * the stored one does not show it, against the picture read as the Save
   * is pressed. Null while the bot is not live: a Save then sends or clears
   * no picture.
   */
  readonly pictureStep: (
    saved: SavedBotLook,
  ) => (() => Promise<boolean>) | null;
  /**
   * What a Connect runs before Slack is turned on: it reads the bot's
   * picture afresh and sends the saved look's when the stored one does not
   * show it. Null while the server serves no picture routes.
   */
  readonly connectPicture: (() => Promise<boolean>) | null;
}

const HANDLE_FIELD = "Handle";
const CHANNELS_FIELD = "Channels";
const AUDIENCE_FIELD = "Who can message";

function emptyDraft(stamp: string, client: BotConnectorSettingsClient): Draft {
  return {
    stamp,
    client,
    handleEdit: null,
    handleUnsavedNotice: null,
    renameRefusal: null,
    edits: {},
    added: [],
    audienceEdit: null,
  };
}
function channelsFormSave(args: {
  readonly canEdit: boolean;
  readonly channelsErrored: boolean;
  readonly context: WriteContext;
  readonly slack: SlackConnectedChannel | null;
  readonly rename: string | null;
  readonly channelList: ReadStatus;
  readonly bindings: ReadonlyArray<ConnectorBindingRead> | undefined;
  readonly draft: Draft;
  readonly audience: ConnectorBotAudienceResponse | undefined;
  readonly channelUpdatePending: boolean;
}): BotSettingsFieldWrite[] {
  const renameForWrites = args.channelUpdatePending ? null : args.rename;
  const writes =
    args.canEdit && !args.channelsErrored
      ? sectionWrites({
          context: args.context,
          slack: args.slack,
          rename: renameForWrites,
          stored: args.channelList === "ready" ? (args.bindings ?? []) : null,
          draft: args.draft,
          audience: args.audience,
        })
      : [];
  return writes;
}

/**
 * The bot's Channels section: available providers, Slack settings and who
 * may message the bot. Server reads use the bot's full key. Edits wait for
 * Save; Connect and Disconnect act at once. Drafts belong to the bot and
 * viewer they were made for: another bot or account starts clean.
 */
export function useBotChannelsForm(args: {
  readonly bot: ConnectorBotKey;
  readonly botName: string;
  /** The bot's look as saved, whose picture a Connect sends when needed. */
  readonly saved: SavedBotLook;
  readonly canEdit: boolean;
}): BotChannelsForm {
  const { bot } = args;
  const viewer = useBotConnectorViewer();
  const canEdit = mayEdit(args.canEdit, viewer);
  const queryClient = useQueryClient();
  const stamp = draftStamp(bot, viewer);
  const [telegramPressed, setTelegramPressed] = useState<string | null>(null);
  const channels = useBotChannelsQuery(bot, telegramPressed === stamp);
  const slack = connectedSlack(channels.data);
  const installKey = slack === null ? null : slack.installKey;
  const bindings = useSlackChannelBindingsQuery(bot, installKey !== null);
  const options = useSlackChannelOptionsQuery(bot, installKey);
  const offered = (channels.data ?? []).length > 0;
  const audience = useBotAudienceQuery(bot, offered);
  const pictures = useBotPictures({
    bot,
    saved: args.saved,
    viewer,
    canEdit,
    channels,
    slack,
    offered,
  });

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

  const channelList = readStatusOf(bindings);
  const audienceRead = readStatusOf(audience);
  const rows =
    channelList === "ready"
      ? channelRows(bindings.data ?? [], draft.edits, draft.added)
      : [];
  const handle = handleDraft(slack, draft.handleEdit, args.botName);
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
  const unread = editsAwaitingReads({
    context,
    slack,
    rename: handle.rename,
    channels: readStatusOf(channels),
    channelList,
    stored: bindings.data ?? null,
    audience: { status: audienceRead, read: audience.data },
    draft,
  });

  const writes = channelsFormSave({
    canEdit,
    channelsErrored: channels.isError,
    context,
    slack,
    rename: handle.rename,
    channelList,
    bindings: bindings.data,
    draft,
    audience: audience.data,
    channelUpdatePending,
  });
  const saveBlocked =
    unread || hasInvalidPick(handle.rename, rows) || channelUpdatePending;

  return {
    bot,
    canEdit,
    channels,
    slack: slackWithRenameRefusal(slack, draft.renameRefusal, handle.text),
    pressTelegram: () => setTelegramPressed(stamp),
    options,
    handleText: handle.text,
    setHandleText: (text) =>
      update((current) => ({
        ...current,
        handleEdit: {
          installKey: slack === null ? null : slack.installKey,
          text,
        },
        handleUnsavedNotice: null,
        renameRefusal: null,
      })),
    handleTaken: isHandleTaken(slack, draft, handle.text),
    handleUnsavedNotice: draft.handleUnsavedNotice,
    channelList,
    channelListFetching: bindings.isFetching,
    retryChannelList: () => void bindings.refetch(),
    audienceRead,
    audienceFetching: audience.isFetching,
    retryAudience: () => void audience.refetch(),
    rows,
    addChannel: (scopeKey) => {
      if (channelList !== "ready") return;
      if (rows.some((row) => row.scopeKey === scopeKey)) return;
      const id = crypto.randomUUID();
      update((current) => ({
        ...current,
        added: [...current.added, { id, scopeKey }],
      }));
    },
    removeChannel: (id) =>
      update((current) => ({
        ...current,
        edits: { ...current.edits, [id]: "removed" },
      })),
    setSelection: (id, selection) => {
      const shown = rows.find((row) => row.id === id);
      if (shown === undefined) return;
      update((current) => {
        const edit = editOf(current.edits, id);
        if (edit === "removed") return current;
        const touched = touchPicks(edit, shown.selection, selection);
        return {
          ...current,
          edits:
            touched === null
              ? withoutKey(current.edits, id)
              : { ...current.edits, [id]: touched },
        };
      });
    },
    audienceValue: draft.audienceEdit ?? audience.data?.audience ?? null,
    setAudience: (audienceEdit) =>
      update((current) => ({ ...current, audienceEdit })),
    writes,
    saveBlocked,
    ...pictures,
  };
}

/** The pictures a Save and a Connect send, while the server serves them. */
function useBotPictures(args: {
  readonly bot: ConnectorBotKey;
  readonly saved: SavedBotLook;
  readonly viewer: BotConnectorViewer;
  readonly canEdit: boolean;
  readonly channels: UseQueryResult<ReadonlyArray<BotChannel>>;
  /** The connected Slack the last channels answer named. */
  readonly slack: SlackConnectedChannel | null;
  /** The server offers the bot a chat platform. */
  readonly offered: boolean;
}): Pick<BotChannelsForm, "pictureStep" | "connectPicture"> {
  const { bot, viewer } = args;
  const queryClient = useQueryClient();
  const routes = useContext(BotPictureRoutesContext);
  const picture = useBotPictureQuery(bot, routes && args.offered);
  const live = args.slack !== null && args.slack.enabled;
  const channelsKey = botConnectorQueryKeys.channels(viewer, bot);
  /**
   * Whether Slack is on as the channels read answers now, asked as the step
   * runs after the host write and again before its picture is named; null,
   * with the read sent again, while it has no successful answer, including
   * one kept through a failed refetch.
   */
  const liveNow = (): boolean | null => {
    if (queryClient.getQueryState(channelsKey)?.status !== "success") {
      void args.channels.refetch();
      return null;
    }
    const now = connectedSlack(
      queryClient.getQueryData<ReadonlyArray<BotChannel>>(channelsKey),
    );
    return now !== null && now.enabled;
  };
  return {
    pictureStep: (saved) => {
      if (!routes || !args.canEdit || !live) return null;
      // The version token is the one the press read.
      const read = picture.isSuccess ? picture.data : null;
      return () => {
        const now = liveNow();
        if (now !== true) return Promise.resolve(now === false);
        // An unread picture is not a known one: the step fails, and the
        // next Save reads it again.
        if (read === null) {
          void picture.refetch();
          return Promise.resolve(false);
        }
        return publishSavedLook({
          queryClient,
          viewer,
          bot,
          saved,
          read,
          wanted: liveNow,
        });
      };
    },
    connectPicture: routes
      ? () => connectPicture({ queryClient, viewer, bot, saved: args.saved })
      : null,
  };
}

/**
 * Edits wait for a sign-in the client and the signed-in viewer agree on, so
 * none is made for one account while the other is drawn.
 */
function mayEdit(canEdit: boolean, viewer: BotConnectorViewer): boolean {
  return canEdit && viewer.ready;
}

/** Names the bot, the viewer and the client's session a draft belongs to. */
function draftStamp(bot: ConnectorBotKey, viewer: BotConnectorViewer): string {
  return JSON.stringify([
    bot.taskId,
    bot.botOwnerKey,
    bot.botChatId,
    viewer.userId,
    viewer.signIn === null ? null : viewer.signIn.session,
  ]);
}

function hasInvalidPick(
  rename: string | null,
  rows: ReadonlyArray<SlackChannelRow>,
): boolean {
  return (
    (rename !== null && !isValidHandle(rename)) ||
    rows.some((row) => !isValidSelection(row.selection))
  );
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

/**
 * Whether an edit Save would send rests on a read that has not answered (or
 * failed), so Save would drop it. Save waits for the read instead; the held
 * edit is never discarded for it.
 */
function editsAwaitingReads(args: {
  readonly context: WriteContext;
  readonly slack: SlackConnectedChannel | null;
  /** The rename Save would send, as far as the last channels read tells. */
  readonly rename: string | null;
  readonly channels: ReadStatus;
  readonly channelList: ReadStatus;
  readonly stored: ReadonlyArray<ConnectorBindingRead> | null;
  readonly audience: {
    readonly status: ReadStatus;
    readonly read: ConnectorBotAudienceResponse | undefined;
  };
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
  const audienceEditHeld =
    draft.audienceEdit !== null &&
    draft.audienceEdit !== args.audience.read?.audience;
  return (
    (renameHeld && channelsAwaited) ||
    (channelEditsHeld && (channelsAwaited || isAwaited(args.channelList))) ||
    (audienceEditHeld && (channelsAwaited || isAwaited(args.audience.status)))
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

function handleEditApplies(
  slack: SlackConnectedChannel | null,
  edit: HandleEdit | null,
): edit is HandleEdit {
  if (edit === null) return false;
  if (slack === null || !slack.enabled) return false;
  if (edit.installKey !== null && edit.installKey !== slack.installKey) {
    return false;
  }
  return true;
}

function handleFieldText(
  slack: SlackConnectedChannel | null,
  edit: HandleEdit | null,
  botName: string,
): string {
  if (edit === null) {
    return slack?.handle ?? prefillHandle(botName);
  }
  if (
    slack !== null &&
    edit.installKey !== null &&
    edit.installKey !== slack.installKey
  ) {
    return slack.handle ?? prefillHandle(botName);
  }
  return edit.text;
}

/**
 * The handle field's text (the person's edit, else Slack's, else the
 * prefill) and, while the handle is live, the rename it asks for.
 */
function handleDraft(
  slack: SlackConnectedChannel | null,
  edit: HandleEdit | null,
  botName: string,
): { readonly text: string; readonly rename: string | null } {
  const text = handleFieldText(slack, edit, botName);
  if (!handleEditApplies(slack, edit)) {
    return { text, rename: null };
  }
  const connected = slack;
  if (connected === null || !connected.enabled) {
    return { text, rename: null };
  }
  const handle = handleOfInput(text);
  return { text, rename: handle === connected.handle ? null : handle };
}

/** Keeps a rename refusal with its install and attempted handle across reads. */
function slackWithRenameRefusal(
  slack: SlackConnectedChannel | null,
  refusal: Draft["renameRefusal"],
  text: string,
): SlackConnectedChannel | null {
  if (
    slack === null ||
    refusal === null ||
    slack.installKey !== refusal.installKey ||
    handleOfInput(text) !== refusal.handle
  )
    return slack;
  return { ...slack, refusal: refusal.code };
}

/**
 * A taken mark belongs to the handle it was given for: a refused rename while
 * the field still shows it, or the server's stored refusal until the person
 * edits the field.
 */
function isHandleTaken(
  slack: SlackConnectedChannel | null,
  draft: Draft,
  text: string,
): boolean {
  const refusal = draft.renameRefusal;
  if (
    refusal !== null &&
    refusal.code === "handle_taken" &&
    slack?.installKey === refusal.installKey &&
    handleOfInput(text) === refusal.handle
  )
    return true;
  return (
    slack?.refusal === "handle_taken" &&
    !handleEditApplies(slack, draft.handleEdit)
  );
}

function editOf(edits: ChannelEdits, id: string): ChannelEdit | null {
  return Object.hasOwn(edits, id) ? edits[id] : null;
}

/** The stored rows with the person's edits, then the rows they added. */
function channelRows(
  stored: ReadonlyArray<ConnectorBindingRead>,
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
  readonly stored: ReadonlyArray<ConnectorBindingRead> | null;
  readonly draft: Draft;
  readonly audience: ConnectorBotAudienceResponse | undefined;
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
    ...audienceWrites(context, args.audience, draft.audienceEdit),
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
 * Save draws from is asked again.
 */
function refreshEveryRead(context: WriteContext): Promise<void> {
  return refreshBotConnectorReads(
    context.queryClient,
    botConnectorReadsOf(context.viewer, context.bot),
  );
}

/** A rename of the live handle; Connect and Disconnect act outside Save. */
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
    handleEdit: null,
    handleUnsavedNotice:
      "The Slack workspace changed. Check the handle before saving.",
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
  context.update((current) => ({
    ...current,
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
  if (live === "blocked" || live === null || !live.enabled) {
    return false;
  }
  if (live.installKey !== installKey) {
    markSlackWorkspaceChanged(context);
    return false;
  }
  if (pendingChannelUpdates(queryClient, mutationKey) > 0) {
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

function audienceWrites(
  context: WriteContext,
  read: ConnectorBotAudienceResponse | undefined,
  audience: ConnectorBotAudience | null,
): BotSettingsFieldWrite[] {
  if (read === undefined || audience === null || audience === read.audience) {
    return [];
  }
  return [
    {
      field: AUDIENCE_FIELD,
      write: () => writeAudience(context, audience, read),
    },
  ];
}

async function writeAudience(
  context: WriteContext,
  audience: ConnectorBotAudience,
  read: ConnectorBotAudienceResponse,
): Promise<boolean> {
  const { viewer, queryClient, bot } = context;
  const key = botConnectorQueryKeys.audience(viewer, bot);
  const origin = liveSignIn(viewer.client, viewer.signIn);
  if (origin === null) return false;
  try {
    const answer = await sendBotConnectorCall(
      viewer.client,
      {
        op: "audience.update",
        write: { ...bot, audience, updatedAt: read.updatedAt },
      },
      origin,
    );
    queryClient.setQueryData(key, answer.audience);
    context.update((current) => ({ ...current, audienceEdit: null }));
    await refreshRead(context, key);
    return true;
  } catch {
    // A stale answer keeps the person's pick; the reads bring the current
    // version, which the next Save sends.
    await refreshEveryRead(context);
    return false;
  }
}

/**
 * One binding call under the sign-in Save started with. Retire an acknowledged
 * edit even when the binding list needs a fresh read, so Save never replays it.
 */
interface ChannelCall {
  readonly send: (origin: BotConnectorSignIn) => Promise<void>;
}

/**
 * Every binding write as one Save field: they land or fail as "Channels".
 * Removals go first, so a channel removed and added again in one Save is
 * free before it is bound again. A write that lost to a newer row keeps the
 * person's touched picks: the rows read again carry the other writer's
 * changes and the current version, and an edit of a row since removed
 * names nothing, so the next Save sends neither. Every call is sent only
 * under the sign-in Save started with: a Save that outlives it stops.
 */
function channelWrites(
  context: WriteContext,
  draft: {
    readonly installKey: string | null;
    readonly stored: ReadonlyArray<ConnectorBindingRead> | null;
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
    queryClient.getQueryData<ReadonlyArray<BotChannel>>(key),
  );
}

function holdChannelsAnswer(
  context: WriteContext,
  change: (list: ReadonlyArray<BotChannel>) => ReadonlyArray<BotChannel>,
): boolean {
  const key = channelsKey(context);
  const state = context.queryClient.getQueryState(key);
  if (state?.status !== "success" || state.isInvalidated) return false;
  context.queryClient.setQueryData<ReadonlyArray<BotChannel>>(key, (current) =>
    current === undefined ? current : change(current),
  );
  return true;
}

/** Patching a failed or invalidated list would let Triggers write against it. */
function holdAnswer(
  context: WriteContext,
  change: (
    list: ReadonlyArray<ConnectorBindingRead>,
  ) => ReadonlyArray<ConnectorBindingRead>,
): void {
  const { viewer, queryClient, bot } = context;
  const key = botConnectorQueryKeys.bindings(viewer, bot);
  const state = queryClient.getQueryState(key);
  if (state?.status !== "success" || state.isInvalidated) return;
  queryClient.setQueryData<ReadonlyArray<ConnectorBindingRead>>(
    key,
    (current) => (current === undefined ? current : change(current)),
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
  binding: ConnectorBindingRead,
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
  stored: ReadonlyArray<ConnectorBindingRead>,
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
        const answer = await sendBotConnectorCall(
          viewer.client,
          { op: "bindings.update", binding: { ...binding, triggers } },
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
    readonly stored: ReadonlyArray<ConnectorBindingRead>;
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
