import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import type {
  ConnectorBindingAllowRequest,
  ConnectorBindingRead,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { create } from "zustand";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useEpicCanvasStore,
  type EpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { botConfirmSkipped } from "@/stores/task-bots/bot-rules-list-store";
import { leaveBotUnasked } from "@/stores/task-bots/unasked-bot-leave-store";

export interface BotSettingsAnchorLease {
  readonly present: () => () => void;
  readonly close: () => void;
}

function anchorLease(release: (() => void) | null): BotSettingsAnchorLease {
  let pending = 0;
  let closed = false;
  let released = false;
  const releaseIfDone = (): void => {
    if (!closed || pending > 0 || released) return;
    released = true;
    release?.();
  };
  return {
    present: () => {
      pending += 1;
      let completed = false;
      return () => {
        if (completed) return;
        completed = true;
        pending -= 1;
        releaseIfDone();
      };
    },
    close: () => {
      closed = true;
      releaseIfDone();
    },
  };
}

/**
 * What the task surface draws for the bot: its settings, or one of the
 * confirms its settings open, opened alone from the bot's row menu.
 */
export type BotSettingsView = "settings" | "archive" | "delete";

/** The form the Triggers tab opens on. */
export type TriggersOpening =
  /** One the bot has. Where it is gone by now, the tab opens without a form. */
  | { readonly kind: "trigger"; readonly bindingId: string }
  /** Several GitHub accounts can be connected. Let the person choose. */
  | {
      readonly kind: "new";
      readonly provider: "github";
      readonly installKey: null;
      readonly start?: never;
    }
  /** A new one of a connected service. */
  | {
      readonly kind: "new";
      readonly provider: ConnectorProviderId;
      readonly installKey: string;
      /** What the form starts with, where a bot proposed the trigger. */
      readonly start?: ProposedStart;
    };

/** A trigger a bot proposed, which its first save allows. */
export interface ProposedStart {
  readonly scopeKey: string;
  /** The event the bot asked for, then those the trigger it replaces keeps. */
  readonly triggers: readonly ConnectorBindingRead["triggers"][number][];
  readonly proposal: Pick<
    ConnectorBindingAllowRequest,
    "proposalRef" | "installSnapshot" | "to" | "replaces"
  >;
}

/** Where in Triggers the settings open: at one webhook, or adding one. */
export type BotWebhookOpening =
  | { readonly kind: "add" }
  | { readonly kind: "edit" | "requests"; readonly bindingId: string };

export interface ChannelOpening {
  readonly provider: ConnectorProviderId;
  /** A bot can be in several Discord servers. */
  readonly installKey: string | null;
}

/** The bot whose settings are open, and the task it is in. */
export interface BotSettingsTarget {
  readonly taskId: string;
  readonly botChatId: string;
  readonly view: BotSettingsView;
  readonly initialTab?: "profile" | "channels" | "triggers";
  /** Null for the tab without a form. */
  readonly triggersOn: TriggersOpening | null;
  /** The service whose "Listening in" opens with Channels, until it has. */
  readonly listening?: ConnectorProviderId;
  readonly removeFrom?: ChannelOpening;
  /** The list of teams to add the bot with opens with Channels, until it has. */
  readonly pickTeams?: true;
  /** The service that Channels starts adding the bot to, until it has. */
  readonly adding?: ConnectorProviderId;
  readonly webhook?: BotWebhookOpening;
  readonly botOwnerKey?: string;
  readonly usageTabId?: string;
  /** Opened over Settings, which holds its task open under this id. */
  readonly holderId?: string;
  /** Off the screen, with all it holds, while its person is in Settings. */
  readonly aside?: true;
  /** The control that opened the settings, which closing returns focus to. */
  readonly opener: HTMLElement | null;
  readonly anchor: BotSettingsAnchorLease;
  readonly opening: number;
}

export interface PendingUsage {
  readonly bot: ConnectorBotKey;
  readonly initialTab: "channels" | "triggers";
  readonly adding: ConnectorProviderId | null;
  readonly webhook?: BotWebhookOpening;
  readonly opener: HTMLElement | null;
}

interface BotSettingsDialogState {
  readonly pendingUsage: PendingUsage | null;
  readonly target: BotSettingsTarget | null;
  /**
   * Asked for while the open window is aside, which has to come back and settle
   * what it holds before this one opens.
   */
  readonly waiting: BotViewRequest | null;
}

/**
 * Which bot's settings dialog is open. One per window: the task surface
 * showing `taskId` draws it.
 */
export const useBotSettingsDialogStore = create<BotSettingsDialogState>()(
  () => ({ target: null, pendingUsage: null, waiting: null }),
);

let nextSettingsOpening = 0;

export function openBotSettings(
  taskId: string,
  botChatId: string,
  opener: HTMLElement | null,
  releaseAnchor: (() => void) | null,
): void {
  openBotView({ taskId, botChatId, view: "settings", opener, releaseAnchor });
}

/** The task may still be opening. Its surface consumes this exact address. */
export function openUsageBotSettings(
  bot: ConnectorBotKey,
  initialTab: "channels" | "triggers",
  opener: HTMLElement | null,
): boolean {
  return requestUsage({ bot, initialTab, adding: null, opener });
}

/** {@link openBotWebhook} for a bot whose task may still be opening. */
export function openUsageBotWebhook(
  bot: ConnectorBotKey,
  webhook: BotWebhookOpening,
  opener: HTMLElement,
): boolean {
  return requestUsage({
    bot,
    initialTab: "triggers",
    webhook,
    adding: null,
    opener,
  });
}

/**
 * The bot's Channels, adding it to `provider` as they open. As with
 * `openUsageBotSettings` its task may still be opening. Null when settings are
 * open already.
 */
export function openBotAdding(
  bot: ConnectorBotKey,
  provider: ConnectorProviderId,
): PendingUsage | null {
  const request = {
    bot,
    initialTab: "channels",
    adding: provider,
    opener: null,
  } as const;
  return requestUsage(request) ? request : null;
}

/**
 * False while a window is up. One that is aside makes way first, and asks for
 * this again itself once it has.
 */
export function requestUsage(pendingUsage: PendingUsage): boolean {
  const { target } = useBotSettingsDialogStore.getState();
  if (target?.aside === true) {
    const { bot, opener } = pendingUsage;
    waitForAside({
      taskId: bot.taskId,
      botChatId: bot.botChatId,
      usage: pendingUsage,
      opener,
      view: "settings",
      releaseAnchor: null,
    });
  }
  if (target !== null) return false;
  useBotSettingsDialogStore.setState({ pendingUsage });
  return true;
}

// Closing a tab leaves its canvas in tabsById for a future reopen. A
// background tab still belongs to openTabOrder and keeps its editor draft.
function usageTabOpen(
  canvas: EpicCanvasStore,
  taskId: string,
  tabId: string,
): boolean {
  return (
    canvas.tabsById[tabId]?.epicId === taskId &&
    canvas.openTabOrder.includes(tabId)
  );
}

function watchUsageTab(
  taskId: string,
  tabId: string,
  opening: number,
): () => void {
  return useEpicCanvasStore.subscribe((current, previous) => {
    if (
      current.openTabOrder === previous.openTabOrder &&
      current.tabsById === previous.tabsById
    )
      return;
    if (
      !usageTabOpen(current, taskId, tabId) &&
      useBotSettingsDialogStore.getState().target?.opening === opening
    )
      closeBotSettings();
  });
}

/** Only the active destination can turn a request into an editor. Late
 * failures and superseded navigations cannot dismiss a newer opening. */
export function settleUsageBotSettings(
  request: PendingUsage,
  tabId: string | null,
): void {
  const state = useBotSettingsDialogStore.getState();
  if (state.pendingUsage !== request) return;
  if (
    tabId === null ||
    state.target !== null ||
    !usageTabOpen(useEpicCanvasStore.getState(), request.bot.taskId, tabId)
  ) {
    useBotSettingsDialogStore.setState({ pendingUsage: null });
    return;
  }
  const { bot, initialTab, adding, webhook, opener } = request;
  openBotView({
    taskId: bot.taskId,
    botChatId: bot.botChatId,
    botOwnerKey: bot.botOwnerKey,
    usageTabId: tabId,
    initialTab,
    ...(adding === null ? {} : { adding }),
    ...(webhook === undefined ? {} : { webhook }),
    opener,
    view: "settings",
    releaseAnchor: null,
  });
}

/**
 * The window that is on the screen, or about to be. One that stepped aside is
 * not: it keeps no other out and turns no control off, and is asked to come
 * back before another opens.
 */
export function botWindowUp(
  target: BotSettingsTarget | null,
): BotSettingsTarget | null {
  return target === null || target.aside === true ? null : target;
}

/** Whether the surface of this task's tab is the one that draws the window. */
export function drawsBotWindow(
  target: BotSettingsTarget,
  taskId: string,
  viewTabId: string,
): boolean {
  return (
    target.taskId === taskId &&
    (target.holderId ?? target.usageTabId ?? viewTabId) === viewTabId
  );
}

function heldByAnother(): boolean {
  return botWindowUp(useBotSettingsDialogStore.getState().target) !== null;
}

/** Keeps `request` until the window that is aside has made way for it. */
function waitForAside(request: BotViewRequest): void {
  useBotSettingsDialogStore.getState().waiting?.releaseAnchor?.();
  useBotSettingsDialogStore.setState({ waiting: request });
}

/** Hands the waiting request to the one window that answers it. */
export function takeWaitingBotView(): BotViewRequest | null {
  const { waiting } = useBotSettingsDialogStore.getState();
  if (waiting !== null) useBotSettingsDialogStore.setState({ waiting: null });
  return waiting;
}

/** The bot's settings on one of their tabs, from its chat. */
export function openBotTab(
  taskId: string,
  botChatId: string,
  tab: "profile" | "channels",
): void {
  openBotView({
    taskId,
    botChatId,
    view: "settings",
    initialTab: tab,
    opener: null,
    releaseAnchor: null,
  });
}

export function openBotTriggers(
  bot: ConnectorBotKey,
  opener: HTMLElement,
  on: TriggersOpening | null,
): void {
  if (heldByAnother()) return;
  openBotView({
    taskId: bot.taskId,
    botChatId: bot.botChatId,
    botOwnerKey: bot.botOwnerKey,
    view: "settings",
    initialTab: "triggers",
    triggersOn: on,
    opener,
    releaseAnchor: null,
  });
}

/** Opens the bot over the Settings page `opener` is on, without its task. */
export function openBotOverSettings(request: {
  readonly bot: ConnectorUsageBot;
  readonly removeFrom?: ChannelOpening;
  readonly initialTab: "channels" | "triggers";
  readonly triggersOn: TriggersOpening | null;
  readonly opener: HTMLElement | null;
  /** Called once the bot has closed and given focus back. */
  readonly releaseAnchor: (() => void) | null;
}): void {
  if (heldByAnother()) return;
  const { bot, initialTab, triggersOn, opener, releaseAnchor } = request;
  openBotView({
    taskId: bot.taskId,
    botChatId: bot.botChatId,
    botOwnerKey: bot.botOwnerKey,
    holderId: crypto.randomUUID(),
    view: "settings",
    initialTab,
    ...(request.removeFrom ? { removeFrom: request.removeFrom } : {}),
    triggersOn,
    opener,
    releaseAnchor,
  });
}

/** The bot's Channels, with what it hears in `provider` open beside them. */
export function openBotListening(
  taskId: string,
  botChatId: string,
  provider: ConnectorProviderId,
  opener: HTMLElement,
): void {
  if (heldByAnother()) return;
  openBotView({
    taskId,
    botChatId,
    view: "settings",
    initialTab: "channels",
    listening: provider,
    opener,
    releaseAnchor: null,
  });
}

/** Only the original opening can ask, even if the row mounts again. */
export function takeChannelOpening(opening: ChannelOpening): boolean {
  const { target } = useBotSettingsDialogStore.getState();
  if (target?.removeFrom !== opening) return false;
  const { removeFrom: _taken, ...rest } = target;
  useBotSettingsDialogStore.setState({ target: rest });
  return true;
}

/** Coming back to Channels later does not open the panel again. */
export function settleBotListening(): void {
  useBotSettingsDialogStore.setState(({ target }) => {
    if (target?.listening === undefined) return {};
    const { listening: _opened, ...rest } = target;
    return { target: rest };
  });
}

/** The bot's Channels, with the teams it can be added to beside its Teams row. */
export function openBotTeamsList(taskId: string, botChatId: string): void {
  openBotView({
    taskId,
    botChatId,
    view: "settings",
    initialTab: "channels",
    pickTeams: true,
    opener: null,
    releaseAnchor: null,
  });
}

/** Coming back to Channels later does not open the list again. */
export function settleBotTeamsList(): void {
  useBotSettingsDialogStore.setState(({ target }) => {
    if (target?.pickTeams === undefined) return {};
    const { pickTeams: _opened, ...rest } = target;
    return { target: rest };
  });
}

/** Opens Triggers at one webhook, at its recent requests, or adding one. */
export function openBotWebhook(
  bot: ConnectorBotKey,
  webhook: BotWebhookOpening,
  opener: HTMLElement | null,
): void {
  if (heldByAnother()) return;
  openBotView({
    taskId: bot.taskId,
    botChatId: bot.botChatId,
    botOwnerKey: bot.botOwnerKey,
    view: "settings",
    initialTab: "triggers",
    webhook,
    opener,
    releaseAnchor: null,
  });
}

/**
 * Takes what the open settings were opened for. It is carried out once, however
 * often the settings are drawn anew: true only for the first to take it.
 */
export function takeBotWebhookOpening(webhook: BotWebhookOpening): boolean {
  const { target } = useBotSettingsDialogStore.getState();
  if (target?.webhook !== webhook) return false;
  useBotSettingsDialogStore.setState({
    target: { ...target, webhook: undefined },
  });
  return true;
}

/** Takes this opening off the screen, or brings it back. */
export function setBotSettingsAside(opening: number, aside: boolean): void {
  useBotSettingsDialogStore.setState(({ target }) => {
    if (target?.opening !== opening) return {};
    const { aside: _was, ...rest } = target;
    return { target: aside ? { ...rest, aside: true } : rest };
  });
}

/** Claims the add these settings were opened for. Only the first claim gets it. */
export function takeBotAdding(): boolean {
  const { target } = useBotSettingsDialogStore.getState();
  if (target?.adding === undefined) return false;
  const { adding: _taken, ...rest } = target;
  useBotSettingsDialogStore.setState({ target: rest });
  return true;
}

/** An opening of the bot's settings, or of one of their confirms alone. */
export interface BotViewRequest {
  readonly taskId: string;
  readonly botChatId: string;
  readonly view: BotSettingsView;
  readonly initialTab?: "profile" | "channels" | "triggers";
  readonly triggersOn?: TriggersOpening | null;
  readonly listening?: ConnectorProviderId;
  readonly removeFrom?: ChannelOpening;
  readonly pickTeams?: true;
  readonly adding?: ConnectorProviderId;
  readonly webhook?: BotWebhookOpening;
  readonly botOwnerKey?: string;
  readonly usageTabId?: string;
  readonly holderId?: string;
  /** Asked for outside its task, which has to open for it. */
  readonly usage?: PendingUsage;
  /** The control that opened it, which closing returns focus to. */
  readonly opener: HTMLElement | null;
  /** Called once the opening has closed and given focus back. */
  readonly releaseAnchor: (() => void) | null;
}

/**
 * Archive bot's or Delete bot's confirm, without the settings around it. For a
 * person who ticked its "Don't ask again" the press itself confirms.
 */
export function openBotConfirm(
  request: BotViewRequest & { readonly view: "archive" | "delete" },
): void {
  const viewerId = useAuthStore.getState().contextMetadata?.userId ?? null;
  if (viewerId !== null && botConfirmSkipped(viewerId, request.view)) {
    leaveBotUnasked(request);
    request.releaseAnchor?.();
    return;
  }
  openBotView(request);
}

export function openBotView(request: BotViewRequest): void {
  const { taskId, botChatId, view, opener, releaseAnchor } = request;
  const previous = useBotSettingsDialogStore.getState().target;
  if (previous?.aside === true) {
    waitForAside(request);
    return;
  }
  previous?.anchor.close();
  nextSettingsOpening += 1;
  useBotSettingsDialogStore.setState({
    pendingUsage: null,
    target: {
      taskId,
      ...(request.usageTabId === undefined
        ? {}
        : { usageTabId: request.usageTabId }),
      ...(request.holderId === undefined ? {} : { holderId: request.holderId }),
      botChatId,
      view,
      ...(request.botOwnerKey === undefined
        ? {}
        : { botOwnerKey: request.botOwnerKey }),
      ...(request.initialTab === undefined
        ? {}
        : { initialTab: request.initialTab }),
      triggersOn: request.triggersOn ?? null,
      ...(request.webhook === undefined ? {} : { webhook: request.webhook }),
      ...(request.listening === undefined
        ? {}
        : { listening: request.listening }),
      ...(request.removeFrom ? { removeFrom: request.removeFrom } : {}),
      ...(request.pickTeams === undefined ? {} : { pickTeams: true }),
      ...(request.adding === undefined ? {} : { adding: request.adding }),
      opener,
      anchor: anchorLease(
        request.usageTabId === undefined
          ? releaseAnchor
          : watchUsageTab(taskId, request.usageTabId, nextSettingsOpening),
      ),
      opening: nextSettingsOpening,
    },
  });
}

export function closeBotSettings(): void {
  useBotSettingsDialogStore.getState().target?.anchor.close();
  useBotSettingsDialogStore.getState().waiting?.releaseAnchor?.();
  useBotSettingsDialogStore.setState({
    target: null,
    pendingUsage: null,
    waiting: null,
  });
}
