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
import {
  connectorBotWhoCanMessageSchema,
  type ConnectorBotAudienceResponse,
  type ConnectorBotWhoCanMessage,
} from "@traycer/protocol/environment/connector-bot-audience";
import type {
  BotChannel,
  BotChannelProvider,
  ConnectedBotChannel,
  ConnectorBindingDetails,
  ConnectorBotKey,
  SlackConnectedChannel,
  SlackChannelRefusal,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  useBotSlackApp,
  type BotSlackApp,
} from "@/hooks/bot-connectors/use-bot-slack-app";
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
import { useBotAudienceQuery } from "@/hooks/bot-connectors/use-bot-audience-query";
import {
  withChannel,
  useBotChannelUpdateMutation,
  type BotChannelUpdate,
} from "@/hooks/bot-connectors/use-bot-channel-update-mutation";
import { useBotChannelsQuery } from "@/hooks/bot-connectors/use-bot-channels-query";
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
  readonly phase?:
    | "trigger"
    | "restriction"
    | "mention-name"
    | "mentions"
    | "install";
  readonly activatesDestination?: boolean;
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

type ChannelPanel = "add" | BotChannelProvider | null;
type ChannelEdit = TouchedPicks | "removed";
type ChannelEdits = Readonly<Record<string, ChannelEdit>>;

/**
 * What the person changed, for one bot under one sign-in: the stamp names the
 * bot, the viewer and the client's session, and `client` the client itself.
 * Only changes Save has not landed are held.
 */
interface Draft {
  readonly panel:
    | "add"
    | null
    | {
        readonly provider: BotChannelProvider;
        readonly installKey: string | null;
      };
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
  readonly audienceEdit: ConnectorBotWhoCanMessage | null;
}

export interface BotChannelsForm {
  readonly unavailable: readonly BotChannelProvider[];
  readonly discardUnavailable: () => void;
  readonly panel: ChannelPanel;
  readonly setPanel: (panel: ChannelPanel) => void;
  readonly installs: Draft["installs"];
  readonly setInstall: (
    entry: ConnectedBotChannel,
    edit: BotChannelUpdate | null,
  ) => void;
  readonly claimUrl: string | null;
  readonly bot: ConnectorBotKey;
  readonly canEdit: boolean;
  /** The chat apps, without Slack where the bot has a Slack app of its own. */
  readonly channels: UseQueryResult<ReadonlyArray<BotChannel>>;
  readonly slackApp: BotSlackApp;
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
  readonly audienceRead: ReadStatus;
  readonly audienceFetching: boolean;
  readonly retryAudience: () => void;
  readonly rows: ReadonlyArray<SlackChannelRow>;
  readonly addChannel: (scopeKey: string) => void;
  readonly removeChannel: (id: string) => void;
  readonly setSelection: (id: string, selection: SlackChannelSelection) => void;
  readonly audienceValue: ConnectorBotWhoCanMessage | null;
  /** What the person may pick, the value shown always among them. */
  readonly audienceChoices: ReadonlyArray<ConnectorBotWhoCanMessage>;
  readonly setAudience: (audience: ConnectorBotWhoCanMessage) => void;
  /** What Save writes for this section, in the order they are listed. */
  readonly writes: ReadonlyArray<BotSettingsFieldWrite>;
  /**
   * A pick Save cannot send, or an edit whose read has not answered (Save
   * would drop it); Save stays off until it is fixed or the read recovers.
   */
  readonly saveBlocked: boolean;
  /**
   * The picture a Save sends once the host holds the look as `saved`: while
   * the bot is live on Slack, the saved look's when the stored one does not
   * show it. It reads the bot's settings version itself, so it runs after the
   * Save's own audience write, which moves that version.
   */
  readonly sendPicture: (saved: SavedBotLook) => Promise<void>;
}

export const HANDLE_FIELD = "Handle";
const CHANNELS_FIELD = "Channels";
const AUDIENCE_FIELD = "Who can message";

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
    audienceEdit: null,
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
  readonly bindings: ReadonlyArray<ConnectorBindingDetails> | undefined;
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
 * The bot's Channels section: available providers, Slack settings and who
 * may message the bot. Server reads use the bot's full key. Edits wait for
 * Save. Telegram creation is immediate. Drafts belong to the bot and
 * viewer they were made for: another bot or account starts clean.
 */
export function useBotChannelsForm(args: {
  readonly mentionRows?: boolean;
  /** A mention submenu or sheet is open; it closes any channel panel. */
  readonly mentionOpen: boolean;
  readonly bot: ConnectorBotKey;
  readonly botName: string;
  /** The bot is on a team's computer, so it may be opened to anyone. */
  readonly teamBot: boolean;
  /** The bot's look as saved, whose picture a Connect sends when needed. */
  readonly saved: SavedBotLook;
  readonly canEdit: boolean;
  /** Drops every held edit except turning a channel off or removing one. */
  readonly removalsOnly: boolean;
}): BotChannelsForm {
  const { bot } = args;
  const viewer = useBotConnectorViewer();
  const canEdit = mayEdit(args.canEdit, viewer);
  const queryClient = useQueryClient();
  const stamp = draftStamp(bot, viewer);
  const claim = useClaimableChannels(bot, stamp, viewer, canEdit);
  const sendPicture = (
    saved: SavedBotLook,
    wanted: () => boolean,
  ): Promise<void> =>
    sendBotPicture({ queryClient, viewer, bot, saved, wanted });
  // Slack is turned on only after this, so the press alone decides that the
  // picture is wanted.
  const connectPicture = (): Promise<void> =>
    sendPicture(args.saved, () => true);
  const slackApp = useBotSlackApp({
    bot,
    stamp,
    canEdit,
    channels: claim.channels.data,
    connectPicture,
  });
  const channels = withoutOwnSlack(claim.channels, slackApp);
  const slack = connectedSlack(channels.data);
  const installKey = slack?.installKey ?? null;
  const bindings = useSlackChannelBindingsQuery(bot, installKey);
  const options = useSlackChannelOptionsQuery(bot, installKey);
  const audience = useBotAudienceQuery(
    bot,
    channelOffered(args.mentionRows, claim.channels.data),
  );

  const {
    draft: held,
    update,
    updateLater,
    discardUnavailable,
  } = useChannelDraft(viewer, stamp, channels, {
    rows: [args.mentionRows, slackApp.own].includes(true),
    open: args.mentionOpen,
  });
  const draft = args.removalsOnly ? onlyRemovals(held) : held;
  const channelList = readStatusOf(bindings);
  const audienceRead = readStatusOf(audience);
  const audienceValue =
    draft.audienceEdit ??
    (audience.data === undefined ? null : storedChoice(audience.data));
  const rows =
    channelList === "ready"
      ? channelRows(bindings.data ?? [], draft.edits, draft.added)
      : [];
  const { installs } = draft;
  const slackEdit = installs.slack;
  const handle = handleDraft(slack, draft, args.botName);
  const rename = slackEdit === undefined ? handle.rename : null;
  const installMutation = useBotChannelUpdateMutation(bot, connectPicture);
  const context: WriteContext = {
    viewer,
    queryClient,
    bot,
    update: updateLater,
    restriction: draft.audienceEdit === "anyone" ? null : draft.audienceEdit,
  };
  const channelUpdatePending =
    useIsMutatingOf({
      mutationKey: botConnectorMutationKeys.updateChannel(viewer, bot),
    }) > 0;
  const unread = editsAwaitingReads({
    context,
    slack,
    rename,
    channels: readStatusOf(channels),
    channelList,
    stored: bindings.data ?? null,
    audienceReady: audience.isSuccess && !audience.isFetching,
    draft,
  });

  const writes = channelsFormSave({
    canEdit,
    channelsErrored: channels.isError,
    context,
    slack,
    rename,
    channelList,
    bindings: bindings.data,
    draft,
    audience: audience.data,
    channelUpdatePending,
  });
  if (canEdit && channels.isSuccess)
    appendInstalls(
      writes,
      installs,
      installWrites(
        context,
        installs,
        handleOfInput(handle.text),
        installMutation.mutateAsync,
      ),
    );
  const saveBlocked = invalidChannelDraft({
    unread,
    channelUpdatePending,
    claimPending: claim.claimPending,
    draft,
    ready: channels.isSuccess,
    rows,
    slackEdit,
    text: handle.text,
    rename,
  });

  return {
    bot,
    canEdit,
    ...claim,
    channels,
    slackApp,
    unavailable: draft.unavailable,
    discardUnavailable,
    panel:
      draft.panel === null || draft.panel === "add"
        ? draft.panel
        : draft.panel.provider,
    setPanel: (panel) =>
      updateLater((current) => ({
        ...current,
        panel:
          panel === null || panel === "add"
            ? panel
            : { provider: panel, installKey: null },
      })),
    installs,
    setInstall: (entry, edit) =>
      update((current) => {
        const next = { ...current.installs };
        if (
          edit === null ||
          (edit.enabled === entry.enabled && !("scopeKey" in edit))
        )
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
    audienceRead,
    audienceFetching: audience.isFetching,
    retryAudience: () => void audience.refetch(),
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
    audienceValue,
    audienceChoices: connectorBotWhoCanMessageSchema.options.filter(
      (choice) =>
        choice !== "anyone" ||
        audienceValue === "anyone" ||
        (args.teamBot && audience.data?.whoCanMessage !== undefined),
    ),
    setAudience: (audienceEdit) =>
      update((current) => ({ ...current, audienceEdit })),
    writes,
    saveBlocked,
    sendPicture: async (saved) => {
      const onSlack = (): boolean => slackIsOn(queryClient, viewer, bot);
      if (canEdit && onSlack()) await sendPicture(saved, onSlack);
    },
  };
}

/** Whether Slack is on as the last channels read answers; false if it failed. */
function slackIsOn(
  queryClient: QueryClient,
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
): boolean {
  const channels = queryClient.getQueryState<ReadonlyArray<BotChannel>>(
    botConnectorQueryKeys.channels(viewer, bot),
  );
  return (
    channels?.status === "success" &&
    connectedSlack(channels.data)?.enabled === true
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
  readonly stored: ReadonlyArray<ConnectorBindingDetails> | null;
  readonly audienceReady: boolean;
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
  const audienceEditHeld = draft.audienceEdit !== null;
  return (
    (draft.installs.slack?.enabled === true &&
      !slackRulesReady(args.context, draft.installs.slack.installKey)) ||
    (renameHeld && channelsAwaited) ||
    (channelEditsHeld && (channelsAwaited || isAwaited(args.channelList))) ||
    (audienceEditHeld && (channelsAwaited || !args.audienceReady))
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
 * Only a live handle can be renamed by Save.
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
  const refused = draft.renameRefusal;
  let refusal = slack.refusal;
  if (
    refused !== null &&
    refused.installKey === slack.installKey &&
    refused.handle === handle
  ) {
    refusal = refused.code;
  } else if (edited && refusal === "handle_taken") {
    refusal = null;
  }
  return {
    text,
    rename: edited && slack.enabled && handle !== slack.handle ? handle : null,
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
  /**
   * The audience this Save sets, confirmed before it opens a channel. The one
   * shown may be out of date, so any pick but the widest may narrow it.
   */
  readonly restriction: ConnectorBotWhoCanMessage | null;
  /** Changes the draft these writes were made from, and no later one. */
  readonly update: (change: (current: Draft) => Draft) => void;
}

function sectionWrites(args: {
  readonly context: WriteContext;
  readonly slack: SlackConnectedChannel | null;
  readonly rename: string | null;
  readonly stored: ReadonlyArray<ConnectorBindingDetails> | null;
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

/** The stored choice; a server that knows only two answers it as `audience`. */
function storedChoice(
  read: ConnectorBotAudienceResponse,
): ConnectorBotWhoCanMessage {
  return read.whoCanMessage ?? read.audience;
}

function audienceWrites(
  context: WriteContext,
  read: ConnectorBotAudienceResponse | undefined,
  audience: ConnectorBotWhoCanMessage | null,
): BotSettingsFieldWrite[] {
  if (
    read === undefined ||
    audience === null ||
    audience === storedChoice(read)
  ) {
    return [];
  }
  return [
    {
      field: AUDIENCE_FIELD,
      ...(context.restriction === null
        ? {}
        : { phase: "restriction" as const }),
      write: () => writeAudience(context, audience, read),
    },
  ];
}

function pendingRestriction(
  context: WriteContext,
  installs: Draft["installs"],
): ConnectorBotWhoCanMessage | null {
  return Object.values(installs).some((edit) => edit.enabled)
    ? context.restriction
    : null;
}

function audienceConfirmed(
  context: WriteContext,
  audience: ConnectorBotWhoCanMessage,
): boolean {
  const saved = context.queryClient.getQueryState<ConnectorBotAudienceResponse>(
    botConnectorQueryKeys.audience(context.viewer, context.bot),
  );
  return (
    saved?.status === "success" &&
    !saved.isInvalidated &&
    saved.fetchStatus === "idle" &&
    saved.data !== undefined &&
    storedChoice(saved.data) === audience
  );
}

async function writeAudience(
  context: WriteContext,
  audience: ConnectorBotWhoCanMessage,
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
    await refreshRead(context, key);
    if (!audienceConfirmed(context, audience)) return false;
    // Each install refreshes the audience. Keep the intended restriction
    // until the last activation so a concurrent widening remains retryable.
    context.update((current) => ({
      ...current,
      audienceEdit: pendingRestriction(context, current.installs),
    }));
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
      activatesDestination: later.length > 0,
      write: async () => {
        const origin = liveSignIn(viewer.client, viewer.signIn);
        if (origin === null) return false;
        const live = context.queryClient.getQueryData<readonly BotChannel[]>(
          channelsKey(context),
        );
        if (connectedSlack(live)?.installKey !== draft.installKey) return false;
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
    const current = queryClient.getQueryData<readonly BotChannel[]>(
      channelsKey(context),
    );
    if (
      !current?.some(
        (entry) =>
          entry.provider === change.provider &&
          entry.state === "connected" &&
          entry.installKey === change.installKey,
      )
    )
      return false;
    if (
      change.enabled &&
      context.restriction !== null &&
      !audienceConfirmed(context, context.restriction)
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
          audienceEdit:
            context.restriction === null
              ? current.audienceEdit
              : pendingRestriction(context, next),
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
      activatesDestination: edits.some((change) => change.enabled),
      write: () => send(0),
    },
  ];
}

function invalidChannelDraft(args: {
  readonly unread: boolean;
  readonly claimPending: boolean;
  readonly channelUpdatePending: boolean;
  readonly draft: Draft;
  readonly ready: boolean;
  readonly rows: readonly SlackChannelRow[];
  readonly slackEdit: BotChannelUpdate | undefined;
  readonly text: string;
  readonly rename: string | null;
}): boolean {
  const { draft, ready, rows, slackEdit, text, rename } = args;
  return (
    args.unread ||
    draft.unavailable.length > 0 ||
    args.claimPending ||
    args.channelUpdatePending ||
    (Object.keys(draft.installs).length > 0 && !ready) ||
    hasInvalidPick(
      slackEdit?.enabled === true ? handleOfInput(text) : rename,
      rows,
    )
  );
}

function useChannelDraft(
  viewer: BotConnectorViewer,
  stamp: string,
  channels: UseQueryResult<readonly BotChannel[]>,
  mentions: MentionPanels,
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
    mentions,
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

/** Whether any destination is offered: a chat platform or a mention. */
function channelOffered(
  mentionRows: boolean | undefined,
  channels: readonly BotChannel[] | undefined,
): boolean {
  return Boolean(channels?.length) || mentionRows === true;
}

interface MentionPanels {
  /** Mention rows, or the bot's own Slack app, anchor Add channel. */
  readonly rows: boolean;
  readonly open: boolean;
}

export function hasInstalledRow(
  entry: BotChannel,
  installs: Draft["installs"],
): entry is ConnectedBotChannel {
  return (
    entry.state === "connected" &&
    (entry.provider === "telegram" ||
      (installs[entry.provider]?.enabled ?? entry.enabled))
  );
}

// A menu belongs to the install it opened on. Retire it independently of
// any edits, including when a failed refresh leaves old data in the cache.
// The editor shows one menu at a time: an open mention menu, including one a
// refresh restored for a held name edit, retires the channel menu.
function reconcilePanel(
  draft: Draft,
  channels: UseQueryResult<readonly BotChannel[]>,
  mentions: MentionPanels,
): Draft {
  const { panel } = draft;
  if (panel === null) return draft;
  if (mentions.open) return { ...draft, panel: null };
  if (channels.isPending) return draft;
  if (channels.isError) return { ...draft, panel: null };
  if (panel === "add") {
    const hasAnchor =
      mentions.rows ||
      channels.data.some((entry) => hasInstalledRow(entry, draft.installs));
    return hasAnchor ? draft : { ...draft, panel: null };
  }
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
