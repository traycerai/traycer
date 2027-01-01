import { useEpicDraftGuard } from "@/lib/epics/use-epic-draft-guard";
import { useHeldEpicSurface } from "@/stores/tabs/held-top-level-surfaces";
import { LocalBotServices } from "./local-bot-services";
import { invalidateBotConnectorSettings } from "@/hooks/environment/use-direct-connector-action";
import {
  lazy,
  Suspense,
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import {
  useMutation,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { CHAT_DESCRIPTION_MAX_LENGTH } from "@traycer/protocol/host/epic/chat-description";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { ArchiveBotDialog } from "@/components/task-bots/archive-bot-dialog";
import { BotPrivacyField } from "@/components/task-bots/bot-privacy";
import {
  useBotVisibility,
  type BotVisibility,
} from "@/components/task-bots/use-bot-privacy-control";
import {
  LeaveBotSettingsContext,
  ShowBotTaskContext,
} from "@/components/task-bots/bot-settings-leave";
import { WindowKeptContext } from "@/components/task-bots/window-kept";
import { useChatSharingValue } from "@/components/epic-canvas/sidebar/chat-row-actions";
import {
  gitlabStartScope,
  isGitlabPlaceOff,
} from "./bot-channels/gitlab/gitlab-channel-model";
import {
  useGitlabChannel,
  type GitlabChannel,
} from "./bot-channels/gitlab/use-gitlab-channel";
import {
  useBotMentions,
  type BotMentionsForm,
} from "./bot-channels/use-bot-mentions";
import { BotChannelsSection } from "@/components/task-bots/bot-channels/bot-channels-section";
import {
  useGithubChannel,
  type GithubInChannels,
} from "@/components/task-bots/bot-channels/github/use-github-channel";
import {
  useDiscordRows,
  type DiscordRows,
} from "@/components/task-bots/bot-channels/discord/use-discord-rows";
import {
  useSlackRow,
  type SlackRow,
} from "@/components/task-bots/bot-channels/use-slack-row";
import {
  HANDLE_FIELD,
  inChatService,
  offersNoChatService,
  useBotChannelsForm,
  type BotChannelsForm,
  type BotSettingsFieldWrite as FieldWrite,
} from "@/components/task-bots/bot-channels/use-bot-channels-form";
import { BotTriggersSection } from "@/components/task-bots/bot-triggers/bot-triggers-section";
import { HostTeamPeopleProvider } from "@/hooks/identity/use-host-team-people";
import {
  WebhookDiscardQuestion,
  type LeaveSettings,
} from "@/components/task-bots/bot-triggers/webhook/bot-webhooks";
import {
  useBotWebhooksForm,
  type BotWebhooksForm,
} from "@/components/task-bots/bot-triggers/webhook/use-bot-webhooks-form";
import {
  useBotTriggers,
  type BotTriggersController,
} from "@/hooks/bot-triggers/use-bot-triggers";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  PortalConcealmentProvider,
  usePortalConcealed,
} from "@/components/ui/portal-concealment-context";
import { EnvironmentListRecoveryContext } from "@/hooks/environment/use-environment-list-query";
import { BotWindowPlaceContext } from "@/components/task-bots/bot-window-place";
import {
  ConnectorTrip,
  SettingsOverTask,
  type ConnectorTripLine,
} from "@/components/task-bots/connector-trip";
import {
  useConnectorTrip,
  type ConnectorTripControl,
} from "@/components/task-bots/use-connector-trip";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import {
  closeSystemOverlay,
  connectorSettingsIntent,
  navigateToSettingsSection,
  openSettingsSection,
} from "@/lib/settings-navigation";
import { settingsSectionFromPath } from "@/stores/tabs/kinds/settings";
import {
  activateTabIntent,
  existingEpicTabIntent,
  openEpicTabIntent,
} from "@/lib/tab-navigation";
import { useTabsStore } from "@/stores/tabs/store";
import type { ConnectorSettingsIntent } from "@/stores/tabs/settings-open-intent-store";
import { useTriggersOpening } from "@/hooks/bot-triggers/use-triggers-opening";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { useLeaveSettingsForTask } from "@/components/settings/environment/use-leave-settings-for-task";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { BotSkillsField } from "@/components/task-bots/bot-skills-field";
import { DeleteBotDialog } from "@/components/task-bots/delete-bot-dialog";
import { chatRow } from "@/components/task-bots/chat-rows";
import { BotAvatarSheetPicker } from "./bot-avatar-sheet-picker";
import { MascotEditor } from "@/components/task-bots/mascot-editor";
import {
  type BotWebhookOpening,
  closeBotSettings,
  openBotView,
  requestUsage,
  takeBotWebhookOpening,
  takeWaitingBotView,
  type BotViewRequest,
  settleUsageBotSettings,
  type PendingUsage,
  type TriggersOpening,
  useBotSettingsDialogStore,
  type BotSettingsAnchorLease,
} from "@/components/task-bots/bot-settings-dialog-store";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import { isProvisionalRecordRow } from "@/stores/epics/open-epic/record-stand-ins";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import {
  actingPermissionRole,
  taskRefusesAccess,
} from "@/stores/epics/open-epic/task-access";
import {
  endUnaskedLeave,
  useUnaskedBotLeaveStore,
  type UnaskedBotLeave,
} from "@/stores/task-bots/unasked-bot-leave-store";
import { useRenameCanvasTabCommit } from "@/components/epic-canvas/canvas/use-rename-canvas-tab";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { focusReturnTarget } from "@/components/ui/overlay-focus-return";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicSetChatAppearance } from "@/hooks/epic/use-epic-set-chat-appearance-mutation";
import { useEpicSetChatDescription } from "@/hooks/epic/use-epic-set-chat-description-mutation";
import { useTaskSandboxHost } from "@/hooks/epic/use-task-sandbox-end";
import { connectorBotKeyOf } from "@/hooks/bot-connectors/connector-bot-key";
import { useHostTakesConnectors } from "@/hooks/environment/use-host-takes-connectors";
import {
  useBotDiscordQuery,
  type DiscordRead,
} from "@/hooks/bot-connectors/use-bot-discord";
import {
  useHostSupportsMethod,
  useNegotiatedStreamMethodVersion,
} from "@/hooks/host/use-host-supports-method";
import { getNegotiatedStreamMethodVersion } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";

import { useEpicStore } from "@/hooks/use-epic-store";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useUsageBotStatus } from "./use-usage-bot-status";
import { taskChatRowOf } from "./task-panel/task-bots-model";
import { openBotWithDraft } from "./task-panel/task-panel-open";
import { botsForPane, classifiableChat } from "@/lib/bots-in-tasks";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import { epicMutationKeys } from "@/lib/query-keys";
import {
  readBotAppearance,
  useBotAppearance,
} from "@/lib/task-bots/bot-appearance";
import {
  MASCOT_DEFAULT_COLORS,
  chatMascotColor,
  drawsSameMascot,
  savedChatAppearance,
} from "@/lib/task-bots/mascot-mark";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";

function PendingUsageEditor({
  request,
  tabId,
}: {
  readonly request: PendingUsage;
  readonly tabId: string;
}): ReactNode {
  // Mounted only once the destination is focused. Retire the request on
  // departure, allowing Strict Mode's immediate effect replay to reclaim it.
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      queueMicrotask(() => {
        if (!active.current) settleUsageBotSettings(request, null);
      });
    };
  }, [request]);
  const status = useUsageBotStatus(request.bot);
  useEffect(() => {
    if (status !== "pending")
      settleUsageBotSettings(request, status === "ready" ? tabId : null);
  }, [request, tabId, status]);
  return null;
}

/**
 * The bot settings dialog for the task this surface shows, and beside it the
 * bots leaving the task with no window to ask. Mounted once per task surface.
 */
export function BotSettingsDialogMount(props: {
  readonly usageActive?: boolean;
  readonly epicId: string;
}): ReactNode {
  const { epicId } = props;
  const leaves = useUnaskedBotLeaveStore((state) => state.leaves);
  const mounted = useMaybeOpenEpicHandle() !== null;
  return (
    <>
      <OpenBotWindow {...props} />
      {leaves.map((leave) =>
        mounted && leave.taskId === epicId ? (
          <BotLeaveConfirm
            key={leave.id}
            epicId={epicId}
            botChatId={leave.botChatId}
            view={leave.view}
            unasked={leave}
            opener={null}
            anchor={null}
            onClose={() => endUnaskedLeave(leave.id)}
          />
        ) : null,
      )}
    </>
  );
}

/**
 * Draws while `openBotSettings` names a bot of this task, or Archive bot's or
 * Delete bot's confirm alone while `openBotConfirm` does.
 */
function OpenBotWindow(props: {
  readonly usageActive?: boolean;
  readonly epicId: string;
}): ReactNode {
  const target = useBotSettingsDialogStore((state) => state.target);
  const pendingUsage = useBotSettingsDialogStore((state) => state.pendingUsage);
  const viewTabId = useEpicViewTabId();
  const handle = useMaybeOpenEpicHandle();
  if (
    props.usageActive &&
    viewTabId !== null &&
    pendingUsage?.bot.taskId === props.epicId
  ) {
    return <PendingUsageEditor request={pendingUsage} tabId={viewTabId} />;
  }
  if (
    target === null ||
    (target.holderId ?? target.usageTabId ?? viewTabId) !== viewTabId ||
    target.taskId !== props.epicId ||
    viewTabId === null ||
    handle === null
  ) {
    return null;
  }
  if (target.view !== "settings") {
    return (
      <BotLeaveConfirm
        key={target.opening}
        epicId={props.epicId}
        botChatId={target.botChatId}
        view={target.view}
        unasked={null}
        opener={target.opener}
        anchor={target.anchor}
        onClose={() =>
          closeSettingsOf(props.epicId, target.botChatId, target.opening)
        }
      />
    );
  }
  return (
    <BotSettingsDialog
      key={target.opening}
      botOwnerKey={target.botOwnerKey}
      initialTab={target.initialTab ?? null}
      triggersOn={target.triggersOn}
      webhook={target.webhook ?? null}
      opening={target.opening}
      epicId={props.epicId}
      viewTabId={viewTabId}
      botChatId={target.botChatId}
      opener={target.opener}
      anchor={target.anchor}
    />
  );
}

function BotSettingsDialog(props: {
  readonly botOwnerKey: string | undefined;
  readonly initialTab: string | null;
  readonly triggersOn: TriggersOpening | null;
  readonly webhook: BotWebhookOpening | null;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly botChatId: string;
  readonly opening: number;
  readonly opener: HTMLElement | null;
  readonly anchor: BotSettingsAnchorLease;
}): ReactNode {
  const { viewTabId } = props;
  const sessionHostId = useEpicSessionHostId();
  const sheet = useBotEditorSheet();
  const chat = useEpicStore((state) =>
    chatRow(state.chats.byId, props.botChatId),
  );
  const unavailable = useEpicStore(chatRecordsKnown);
  const unavailableBot =
    chat === null
      ? unavailable
      : props.botOwnerKey !== undefined && props.botOwnerKey !== chat.userId;
  const { epicId, botChatId, opening } = props;
  useEffect(() => {
    if (unavailableBot) closeSettingsOf(epicId, botChatId, opening);
  }, [unavailableBot, epicId, botChatId, opening]);
  if (chat === null || unavailableBot) return null;
  const hostId = chat.hostId ?? sessionHostId;
  if (hostId === null) return null;
  return (
    <BotSettingsEditor
      {...props}
      chat={chat}
      hostId={hostId}
      sheet={sheet}
      viewTabId={viewTabId}
    />
  );
}
function BotSettingsEditor(props: {
  readonly initialTab: string | null;
  readonly triggersOn: TriggersOpening | null;
  readonly webhook: BotWebhookOpening | null;
  readonly epicId: string;
  readonly opening: number;
  readonly viewTabId: string;
  readonly chat: ChatProjection;
  readonly hostId: string;
  readonly opener: HTMLElement | null;
  readonly anchor: BotSettingsAnchorLease;
  readonly sheet: boolean;
}): ReactNode {
  const { chat, hostId, sheet, viewTabId } = props;
  const formProps: BotSettingsFormProps = {
    initialTab: chat.userId === null ? "profile" : props.initialTab,
    triggersOn: props.triggersOn,
    sheet,
    opener: props.opener,
    anchor: props.anchor,
    epicId: props.epicId,
    opening: props.opening,
    viewTabId,
    chat,
    hostId,
    boxes: sheet ? SHEET_FORM_BOXES : DIALOG_FORM_BOXES,
    connectors: null,
  };
  // A bot whose record names no owner has no key the server knows it by, so
  // it has no connector settings to draw.
  const bot = connectorBotKeyOf(props.epicId, chat);
  // Every host write here goes to the host that owns the chat.
  return bot === null ? (
    <BotSettingsForm key={props.opening} {...formProps} />
  ) : (
    <BotSettingsFormWithConnectors
      key={props.opening}
      {...formProps}
      bot={bot}
      webhook={props.webhook}
    />
  );
}

/** Whether a chat the task doesn't list isn't there, or is only not read yet. */
function chatRecordsKnown(state: OpenEpicState): boolean {
  return (
    state.chatRecordListFailed ||
    (state.snapshotLoaded && state.chatRecordListAuthoritative)
  );
}

/**
 * Archive bot's or Delete bot's confirm, opened from the bot's row: the same
 * confirm, with the same rules, its settings open, here without the settings.
 * It is drawn by the task's surface, so it outlives the row; it stays only
 * while the bot is one the person may still archive or delete (it is there,
 * not archived or set aside, theirs, and the task is theirs to edit), and
 * otherwise ends this opening, so a bot that comes back does not reopen it.
 * The surface that presents it holds the row it was opened from until focus
 * is back on its opener.
 */
function BotLeaveConfirm(props: {
  readonly epicId: string;
  readonly botChatId: string;
  readonly view: "archive" | "delete";
  /** The press that confirms by itself, for a person who skips this window. */
  readonly unasked: UnaskedBotLeave | null;
  readonly opener: HTMLElement | null;
  readonly anchor: BotSettingsAnchorLease | null;
  /** Ends this opening only. */
  readonly onClose: () => void;
}): ReactNode {
  const { epicId, botChatId, anchor, unasked, onClose } = props;
  const sessionHostId = useEpicSessionHostId();
  const chat = useEpicStore((state) => chatRow(state.chats.byId, botChatId));
  const canEditTask = isEditableRole(useEpicPermissionRole());
  // The host the bot is read on: a row with none is the session host's, and
  // only that host's migration says a bot is set aside.
  const hostId = chat?.hostId ?? sessionHostId;
  const powers = useChatRowPowers(botChatId, hostId);
  const eligible =
    chat !== null &&
    hostId !== null &&
    chat.archivedAt === null &&
    chat.ownedByViewer &&
    canEditTask &&
    powers !== "set-aside";
  // A press with no window outlives its task's surface, and a task opened
  // again says who may edit it, and which bots it has, a little later.
  const waits = useEpicStore(
    (state) =>
      unasked !== null &&
      ((actingPermissionRole(state) === null && !taskRefusesAccess(state)) ||
        (chat === null && !chatRecordsKnown(state))),
  );
  const over = !eligible && !waits;
  const closeNow = useEffectEvent(onClose);
  useEffect(() => {
    if (over) closeNow();
  }, [over]);
  const completion = useRef<(() => void) | null>(null);
  const present = (): void => {
    if (anchor === null || completion.current !== null) return;
    completion.current = anchor.present();
  };
  const completeFocusReturn = (): void => {
    completion.current?.();
    completion.current = null;
  };
  if (!eligible) return null;
  const onOpenChange = (open: boolean): void => {
    if (!open) onClose();
  };
  if (props.view === "delete") {
    return (
      <DeleteBotDialog
        epicId={epicId}
        bot={chat}
        unasked={unasked}
        returnFocusTo={props.opener}
        onPresent={present}
        onFocusReturnComplete={completeFocusReturn}
        onOpenChange={onOpenChange}
        onDeleted={onClose}
      />
    );
  }
  return (
    <ArchiveBotDialog
      epicId={epicId}
      bot={chat}
      hostId={hostId}
      unasked={unasked}
      returnFocusTo={props.opener}
      onPresent={present}
      onFocusReturnComplete={completeFocusReturn}
      onOpenChange={onOpenChange}
      onArchived={onClose}
    />
  );
}

/** One presented surface owns one independent hold through its focus return. */
function BotSettingsSurface(props: {
  readonly choosingTab: boolean;
  readonly sheet: boolean;
  readonly opener: HTMLElement | null;
  readonly anchor: BotSettingsAnchorLease;
  readonly form: ReactNode;
  /** Closes this opening only; a newer opening of the dialog stays. */
  readonly onClose: () => void;
}): ReactNode {
  const completion = useRef<(() => void) | null>(null);
  const surface = useRef<HTMLElement | null>(null);
  const markPresented = useCallback(
    (node: HTMLElement | null): void => {
      surface.current = node;
      if (node !== null && completion.current === null)
        completion.current = props.anchor.present();
    },
    [props.anchor],
  );
  const completeFocusReturn = useCallback((): void => {
    completion.current?.();
    completion.current = null;
  }, []);
  const onOpenChange = (open: boolean): void => {
    if (!open) props.onClose();
  };
  // Focus on the first tab would select it before the service reads finish.
  const onOpenAutoFocus = (event: Event): void => {
    if (!props.choosingTab) return;
    event.preventDefault();
    surface.current?.focus({ preventScroll: true });
  };
  if (props.sheet) {
    return (
      <Sheet open onOpenChange={onOpenChange}>
        <SheetContent
          ref={markPresented}
          onOpenAutoFocus={onOpenAutoFocus}
          onFocusReturnComplete={completeFocusReturn}
          returnFocusTo={props.opener}
          side="bottom"
          className="gap-0 pb-safe-bottom data-[side=bottom]:bottom-(--keyboard-inset) data-[side=bottom]:max-h-[calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)-1.75rem)]"
          aria-describedby={undefined}
        >
          <div className="flex min-h-0 flex-col gap-4 p-4">{props.form}</div>
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        ref={markPresented}
        onOpenAutoFocus={onOpenAutoFocus}
        onFocusReturnComplete={completeFocusReturn}
        returnFocusTo={props.opener}
        data-bot-editor=""
        layout="padded"
        className="max-h-[calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)-2rem)] min-h-[min(30.5rem,calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)-2rem))] grid-rows-[auto_minmax(0,1fr)] overflow-visible sm:max-w-154"
        onPointerDownOutside={(event) => {
          // A backdrop press dismisses just the visible submenu.
          if (surface.current?.querySelector("[data-channel-submenu]"))
            event.preventDefault();
        }}
        aria-describedby={undefined}
      >
        {props.form}
      </DialogContent>
    </Dialog>
  );
}

/** The classes of the form's heading, fields and footer, in their surface. */
interface FormBoxes {
  readonly header: string | undefined;
  readonly fields: string;
  readonly footer: string | undefined;
}

const DIALOG_FORM_BOXES: FormBoxes = {
  header: undefined,
  fields: "flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto",
  footer: undefined,
};

/**
 * In the phone's sheet the heading clears the sheet's close, the fields scroll
 * between the heading and the footer so the footer stays in reach, and the
 * footer stays one row: its two small buttons fit a phone's width.
 */
const SHEET_FORM_BOXES: FormBoxes = {
  header: "pe-8",
  fields: "-mx-4 flex min-h-0 flex-col gap-4 overflow-y-auto px-4",
  footer: "flex-row flex-wrap items-center justify-end",
};

/**
 * The bot's connector sections. A change on Channels is sent as it is made; a
 * trigger waits for the button in its own form.
 */
interface BotConnectorForms {
  readonly mentions: BotMentionsForm;
  readonly channels: BotChannelsForm;
  readonly discord: UseQueryResult<DiscordRead>;
  readonly mayChangeConnectors: boolean;
  readonly triggers: BotTriggersController;
  /** Written at once, or by a Save of their own: never by the window's. */
  readonly webhooks: BotWebhooksForm;
  /** The bot's sandbox was destroyed: only removing a connection still works. */
  readonly sandboxRemoved: boolean;
  /** Whether the bot's computer is known to take connectors. */
  readonly takesConnectors: boolean;
  readonly local: boolean;
}

interface BotSettingsFormProps {
  /** Null for a window opened on no tab in particular. */
  readonly initialTab: string | null;
  readonly triggersOn: TriggersOpening | null;
  readonly sheet: boolean;
  readonly opener: HTMLElement | null;
  readonly anchor: BotSettingsAnchorLease;
  readonly epicId: string;
  readonly opening: number;
  readonly viewTabId: string;
  readonly chat: ChatProjection;
  readonly hostId: string;
  readonly boxes: FormBoxes;
  /** Null for a bot the server has no key for. */
  readonly connectors: BotConnectorForms | null;
}

/** Whether a connector section holds an edit it has not sent. */
function connectorsHold(connectors: BotConnectorForms | null): boolean {
  if (connectors === null) return false;
  const { channels, mentions, triggers } = connectors;
  return (
    channels.saveBlocked ||
    mentions.saveBlocked ||
    triggers.saveBlocked ||
    channels.writes.length > 0 ||
    mentions.writes.length > 0 ||
    triggers.writes.length > 0
  );
}

/** The trigger edits not sent yet, and the Triggers tab's own save. */
function heldTriggers(connectors: BotConnectorForms | null) {
  const held = connectors?.triggers.held === true;
  return {
    saving: connectors?.triggers.saving === true,
    held,
    failed: held && connectors.triggers.saveFailed,
    sendable: held && connectors.triggers.writes.length > 0,
  };
}

/** What is typed in a webhook's row, which only that row's own Save sends. */
interface WebhookTyping {
  readonly held: boolean;
  /** The question before it is lost is open. */
  readonly asking: boolean;
  /** Runs `then` now, or once the person agreed to lose it. */
  readonly leave: LeaveSettings;
}

function webhookTyping(connectors: BotConnectorForms | null): WebhookTyping {
  if (connectors === null)
    return { held: false, asking: false, leave: (then) => then() };
  const { draft, question, leave } = connectors.webhooks;
  return { held: draft !== null, asking: question !== null, leave };
}

/** These connections prove membership even before the channel list arrives. */
function hasChatApp({ channels, discord }: BotConnectorForms): boolean {
  const { slackApp, teamsApp } = channels;
  const teams = teamsApp.query.data?.teamsApp;
  return (
    discord.data?.servers.some((server) => server.bots.length > 0) === true ||
    (slackApp.own && slackApp.query.data?.state === "connected") ||
    // Connected in no team yet, nobody there can reach the bot.
    (teams?.state === "connected" && teams.teams.length > 0)
  );
}

function membershipReads({
  channels: { channels, slackApp, teamsApp },
  discord,
  mentions,
}: BotConnectorForms): "failed" | "pending" | "complete" {
  const reads = [
    channels,
    discord,
    teamsApp.query,
    ...(slackApp.own ? [slackApp.query, slackApp.status] : []),
  ];
  if (
    mentions.readFailed ||
    reads.some((read) => read.isError) ||
    channels.data?.failed?.length ||
    (slackApp.own && slackApp.status.data?.failed?.length)
  )
    return "failed";
  // Cached answers are usable while their refresh is in flight.
  return mentions.canEditUnread || reads.some((read) => read.isPending)
    ? "pending"
    : "complete";
}

/**
 * Only a complete, editable offer for a bot in no chat service opens Channels.
 * Once that is impossible, Profile needn't wait for the remaining reads.
 */
function openingTab(
  connectors: BotConnectorForms,
): "profile" | "channels" | null {
  const { mentions, mayChangeConnectors, sandboxRemoved } = connectors;
  const { channels } = connectors.channels;
  const reads = membershipReads(connectors);
  const canOpenChannels =
    channels.isEnabled &&
    !sandboxRemoved &&
    mayChangeConnectors &&
    reads !== "failed" &&
    !offersNoChatService(connectors.channels) &&
    !hasChatApp(connectors) &&
    !inChatService(channels.data?.channels ?? [], mentions);
  if (!canOpenChannels) return "profile";
  return reads === "pending" ? null : "channels";
}

const ConnectorSettingsVisit = lazy(
  () => import("@/components/settings/environment/connector-settings-visit"),
);

interface EditorVisit {
  readonly intent: ConnectorSettingsIntent;
  readonly sheet: boolean;
  readonly onReturn: (connected: boolean) => void;
}

function useEditorVisit(props: BotSettingsFormProps) {
  const [visit, setVisit] = useState<EditorVisit | null>(null);
  const active = useRef<ConnectorSettingsIntent | null>(null);
  const connect = (
    provider: ConnectorProviderId,
    success: () => void,
  ): void => {
    const intent = connectorSettingsIntent(provider, {
      kind: "bot",
      hostId: props.hostId,
      opening: props.opening,
    });
    // A later Connect takes the place of the one still open.
    active.current = intent;
    setVisit({
      intent,
      sheet: props.sheet,
      onReturn: (connected) => {
        if (active.current !== intent) return;
        active.current = null;
        setVisit(null);
        if (connected) success();
      },
    });
  };
  // A breakpoint change must not tear down Settings' pending handoff.
  return { visit, connect, sheet: visit?.sheet ?? props.sheet };
}

/** The bot's services that hold more than their tab draws. */
interface ServiceRows {
  readonly slack: SlackRow;
  readonly github: GithubInChannels;
  readonly discord: DiscordRows;
  readonly gitlab: GitlabChannel;
}

/**
 * What the connector tabs hold that a window off the screen must keep: their
 * own contents go with it. A trip to a service's page is one such thing, and
 * that the form the window was opened on has been opened is another.
 */
function ConnectorsKept(props: {
  readonly hostId: string;
  readonly name: string;
  readonly tab: string;
  /** A write of this window is under way, so nothing else may start. */
  readonly busy: boolean;
  readonly connectors: BotConnectorForms;
  readonly triggersOn: TriggersOpening | null;
  readonly connect: (
    provider: ConnectorProviderId,
    success: () => void,
  ) => void;
  /** Closes the window, once what it holds unsaved is settled. */
  readonly onLeave: () => void;
  readonly onRename: () => void;
  readonly children: (rows: ServiceRows) => ReactNode;
}): ReactNode {
  const { channels, mentions, triggers, sandboxRemoved } = props.connectors;
  const { connect, tab } = props;
  const slack = useSlackRow({
    bot: channels.bot,
    botName: props.name,
    hostId: props.hostId,
    slackApp: channels.slackApp,
    canEdit: channels.canEdit,
    onRename: props.onRename,
    onHandle: () => channels.setPanel("slack"),
  });
  // Asked about from the first look at Channels on, and not of every window.
  const [channelsSeen, setChannelsSeen] = useState(tab === "channels");
  if (!channelsSeen && tab === "channels") setChannelsSeen(true);
  const github = useGithubChannel({
    bot: channels.bot,
    botName: props.name,
    hostId: props.hostId,
    service: channelsSeen
      ? (mentions.services.find(({ provider }) => provider === "github") ??
        null)
      : null,
    canEdit: channels.editsBot,
    canChange: mentions.canEdit,
    locked: props.busy,
    removalsOnly: sandboxRemoved,
    leave: (then) =>
      mentions.leave(() => {
        channels.setPanel(null);
        then();
      }),
    onConnect: (connected) =>
      connect("github", () => {
        mentions.retry();
        connected();
      }),
  });
  const discord = useDiscordRows({
    bot: channels.bot,
    botName: props.name,
    canEdit: channels.canEdit,
  });
  useTriggersOpening(props.triggersOn, triggers, props.onLeave);
  const gitlab = useGitlabChannel({
    bot: channels.bot,
    hostId: props.hostId,
    writable: channels.editsBot && !props.busy,
    mayChange: channels.canEdit && mentions.canEdit,
    sandboxRemoved,
    openConnectors: (connected) => props.connect("gitlab", connected),
  });
  const [owner] = useState(() => ({}));
  return (
    <WindowKeptContext value={owner}>
      {props.children({ slack, github, discord, gitlab })}
    </WindowKeptContext>
  );
}

function ConnectorSections(props: {
  readonly hostId: string;
  readonly onAsk: (() => void) | null | undefined;
  readonly tab: string;
  readonly connectors: BotConnectorForms;
  readonly rows: ServiceRows;
  /** A write of this window is under way, so nothing else may start. */
  readonly busy: boolean;
  readonly name: string;
  readonly onRename: () => void;
  readonly visit: EditorVisit | null;
  /** Runs `close` now, or once nothing unsaved is lost by it. */
  readonly leaveFor: LeaveSettings;
  readonly connect: (
    provider: ConnectorProviderId,
    success: () => void,
  ) => void;
}): ReactNode {
  const { channels, mentions, triggers, webhooks, sandboxRemoved } =
    props.connectors;
  const { visit, connect, tab, rows } = props;
  const visitAllowed = channels.editsBot;
  const concealed = usePortalConcealed();
  const localMove = props.connectors.local
    ? {
        hostId: props.hostId,
        taskId: channels.bot.taskId,
        disabled:
          props.busy ||
          !channels.canEdit ||
          !mentions.canEdit ||
          mentions.canEditUnread ||
          channels.channels.isPending,
      }
    : null;
  useEffect(() => {
    if (visit !== null && !visitAllowed) visit.onReturn(false);
  }, [visit, visitAllowed]);
  return (
    <>
      <TabsContent value="channels" className="min-w-0">
        <BotChannelsSection
          hostId={props.hostId}
          slack={rows.slack}
          github={rows.github}
          discord={rows.discord}
          gitlab={rows.gitlab}
          mentions={mentions}
          profile={props.name}
          sandboxRemoved={sandboxRemoved}
          takesConnectors={props.connectors.takesConnectors}
          localMove={localMove}
          form={channels}
          disabled={props.busy}
          onRename={props.onRename}
          onConnect={connect}
        />
      </TabsContent>
      <TabsContent
        value="triggers"
        hidden={tab !== "triggers"}
        forceMount
        className="min-w-0 data-[state=inactive]:hidden"
      >
        <EnvironmentListRecoveryContext
          value={!concealed && tab === "triggers"}
        >
          {/* A trigger names who made it, on a team's task one of its members. */}
          <HostTeamPeopleProvider hostId={props.hostId}>
            <BotTriggersSection
              localServices={
                tab === "triggers" && localMove !== null ? (
                  <LocalBotServices {...localMove} tab="triggers" />
                ) : null
              }
              {...(props.onAsk === undefined ? {} : { onAsk: props.onAsk })}
              controller={{
                ...triggers,
                saving: props.busy,
                canEdit: triggers.canEdit && !props.busy,
              }}
              webhooks={webhooks}
              onLeave={props.leaveFor}
              hostId={props.hostId}
              bot={channels.bot}
              sandboxRemoved={sandboxRemoved}
              noRight={!props.connectors.mayChangeConnectors}
              rightUnread={mentions.canEditUnread}
              shown={tab === "triggers"}
              projectOff={({ provider, scopeKey }) =>
                provider === "gitlab" &&
                isGitlabPlaceOff(
                  rows.gitlab.answer?.connection ?? null,
                  scopeKey,
                )
              }
              startScope={(provider) =>
                provider === "gitlab"
                  ? gitlabStartScope(rows.gitlab.answer?.bot ?? null)
                  : null
              }
              onConnectors={(provider) =>
                connect(provider, () =>
                  triggers.setAdding({ provider, installKey: null }),
                )
              }
              onReconnect={(provider) => connect(provider, () => undefined)}
            />
          </HostTeamPeopleProvider>
        </EnvironmentListRecoveryContext>
      </TabsContent>
      {rows.github.windows}
      <WebhookDiscardQuestion form={webhooks} />
      {visit !== null && visitAllowed ? (
        <Suspense
          fallback={
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          }
        >
          <ConnectorSettingsVisit
            key={JSON.stringify(visit.intent)}
            intent={visit.intent}
            onReturn={visit.onReturn}
          />
        </Suspense>
      ) : null}
    </>
  );
}

/** The owner-only writes also need an editor role on the task. */
function useCanWriteOwn(chat: ChatProjection): boolean {
  const canEditTask = isEditableRole(useEpicPermissionRole());
  return chat.ownedByViewer && canEditTask;
}

/** The form with the connector sections of a bot the server knows by `bot`. */
function BotSettingsFormWithConnectors(
  props: BotSettingsFormProps & {
    readonly bot: ConnectorBotKey;
    readonly webhook: BotWebhookOpening | null;
  },
): ReactNode {
  const { bot, webhook, ...formProps } = props;
  const canEdit = useCanWriteOwn(props.chat);
  // Only the task's own record proves a destroyed sandbox: a host list that is
  // still loading, or that lost another kind of computer, reads the same.
  // Edits left from before can no longer be saved or corrected, and one of
  // them could hold back a removal, so the sections drop all but removals.
  const host = useTaskSandboxHost(props.epicId, props.chat.hostId);
  const sandboxRemoved = props.chat.ownedByViewer && host.kind === "ended";
  const { takesConnectors, local } = useHostTakesConnectors(
    props.hostId,
    !sandboxRemoved,
  );
  const queries = useQueryClient();
  // An Add link may wait for placement, but must never create a webhook
  // as a side effect of moving a Local computer.
  useEffect(() => {
    if (local && webhook?.kind === "add") takeBotWebhookOpening(webhook);
  }, [local, webhook]);
  const movingFrom = useRef<string | null>(null);
  useEffect(() => {
    if (local) movingFrom.current = props.hostId;
    else if (takesConnectors && movingFrom.current === props.hostId) {
      movingFrom.current = null;
      void invalidateBotConnectorSettings(queries);
    }
  }, [local, takesConnectors, props.hostId, queries]);
  const mentions = useBotMentions(bot, canEdit, sandboxRemoved);
  const channels = useBotChannelsForm({
    mentionOpen: mentions.active !== null,
    bot,
    botName: props.chat.title,
    botDescription: props.chat.description ?? null,
    saved: { appearance: props.chat.appearance ?? null },
    canEdit,
    removalsOnly: sandboxRemoved,
  });
  const discord = useBotDiscordQuery(bot);
  // Both lists report the same write permission. Either can answer first.
  const mayChangeConnectors =
    mentions.canEdit && channels.channels.data?.mayChange !== false;
  const triggers = useBotTriggers({
    bot,
    services: [],
    now: () => new Date().toISOString(),
    newId: () => crypto.randomUUID(),
    canEdit: canEdit && mayChangeConnectors,
    removalsOnly: sandboxRemoved,
  });
  const choosing = useLiveFlag(triggers.adding === "choose");
  const webhooks = useBotWebhooksForm({
    bot,
    hostId: props.hostId,
    canEdit: canEdit && mayChangeConnectors,
    canEditUnread: mentions.canEditUnread,
    removalsOnly: sandboxRemoved,
    takesConnectors,
    opening: webhook,
    // The services to add stand in for the list it is in. A trigger's form
    // opened since the press stays, with what is typed in it.
    onListed: () => {
      if (choosing()) triggers.setAdding(null);
    },
  });
  return (
    <BotSettingsForm
      {...formProps}
      connectors={{
        channels,
        discord,
        mayChangeConnectors,
        triggers,
        webhooks,
        mentions,
        sandboxRemoved,
        takesConnectors,
        local,
      }}
    />
  );
}

/** Cancel puts back what is stored; the window stays open either way. */
function ProfileFooter(props: {
  readonly canEdit: boolean;
  readonly dirty: boolean;
  readonly saveDisabled: boolean;
  readonly saving: boolean;
  readonly onCancel: () => void;
  readonly onSave: () => void;
}): ReactNode {
  if (!props.canEdit) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={closeBotSettings}
      >
        Close
      </Button>
    );
  }
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={props.saving || !props.dirty}
        onClick={props.onCancel}
      >
        Cancel
      </Button>
      <Button
        type="button"
        size="sm"
        disabled={props.saveDisabled || !props.dirty}
        onClick={props.onSave}
      >
        Save
        {props.saving ? (
          <AgentSpinningDots
            className="ml-1"
            testId={undefined}
            variant={undefined}
          />
        ) : null}
      </Button>
    </>
  );
}

/** Asked once, over the window, when closing it would drop unsaved changes. */
function UnsavedChangesDialog(props: {
  readonly name: string;
  readonly saveDisabled: boolean;
  readonly saving: boolean;
  readonly onCancel: () => void;
  readonly onDiscard: () => void;
  readonly onSave: () => void;
}): ReactNode {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !props.saving) props.onCancel();
      }}
    >
      <DialogContent showCloseButton={false} aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">
            Save changes to {props.name}?
          </DialogTitle>
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={props.saving}
            onClick={props.onCancel}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={props.saving}
            onClick={props.onDiscard}
          >
            Discard
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={props.saveDisabled}
            onClick={props.onSave}
          >
            Save
            {props.saving ? (
              <AgentSpinningDots
                className="ml-1"
                testId={undefined}
                variant={undefined}
              />
            ) : null}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function supportsTriggerCards(line: SchemaVersion | null) {
  return (
    line?.major === 1 && line.minor >= CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR
  );
}

function useAskInChat(
  props: BotSettingsFormProps,
  take: (kind: "ask") => (() => void) | null,
  /** Nothing in the window waits to be saved, and nothing is being written. */
  settled: boolean,
) {
  const { chat, epicId } = props;
  const handle = useMaybeOpenEpicHandle();
  const line = useNegotiatedStreamMethodVersion(props.hostId, "chat.subscribe");
  const supported = supportsTriggerCards(line);
  const canWriteOwn = useCanWriteOwn(chat);
  const canAsk =
    canWriteOwn && settled && !chat.pendingMove && handle !== null && supported;
  const mayAsk = useLiveFlag(canAsk);
  const showTask = use(ShowBotTaskContext);
  function askInChat() {
    if (
      !mayAsk() ||
      handle === null ||
      useBotSettingsDialogStore.getState().target?.opening !== props.opening
    )
      return;
    const state = handle.store.getState();
    const current = chatRow(state.chats.byId, chat.id);
    if (
      !current?.ownedByViewer ||
      current.pendingMove ||
      current.archivedAt !== null
    )
      return;
    const hostId = current.hostId ?? handle.hostId;
    if (
      hostId !== props.hostId ||
      !supportsTriggerCards(
        getNegotiatedStreamMethodVersion(hostId, "chat.subscribe"),
      )
    )
      return;
    if (take("ask") === null) return;
    closeSettingsOf(epicId, chat.id, props.opening);
    showTask();
    openBotWithDraft(
      epicId,
      taskChatRowOf(current, state.chatRecordStarters),
      handle.hostId,
      "Add a trigger: ",
    );
  }
  if (!supported) return undefined;
  return canAsk ? askInChat : null;
}

interface ProfileValues {
  readonly name: string;
  readonly description: string;
  readonly mascot: ChatAppearance;
  /** `null` where the bot offers no privacy control. */
  readonly isPrivate: boolean | null;
}

type ProfileFlags = Readonly<Record<keyof ProfileValues, boolean>>;

interface SubmittedName {
  readonly name: string;
  readonly confirmed: (state: OpenEpicState) => boolean;
}

/** The title on chats can be our own optimistic write. Only a new manual
 * title on the same host record can stand in for a missing answer. */
function submittedName(
  handle: OpenEpicStoreHandle | null,
  chat: ChatProjection,
  name: string,
): SubmittedName {
  const { id, userId, hostId } = chat;
  const initial = handle?.store.getState();
  const unconfirmed = { name, confirmed: () => false };
  if (!handle || !initial || !userId || !hostId) return unconfirmed;
  const key = chatRecordKey(userId, hostId, id);
  const refs = initial.chatRecordRefs.byKey;
  if (!Object.hasOwn(refs, key)) return unconfirmed;
  const { ownerEpoch } = refs[key];
  const { epicId } = initial;
  const generation = currentViewerGeneration();
  const matches = (state: OpenEpicState) => {
    const row = chatRow(state.chatRecords.byId, id);
    return (
      row?.userId === userId &&
      row.hostId === hostId &&
      !row.pendingMove &&
      !isProvisionalRecordRow(state, id) &&
      !state.recordStandIns.pendingChatIds.includes(id) &&
      row.isTitleEditedByUser &&
      row.title === name
    );
  };
  if (
    matches(initial) ||
    isProvisionalRecordRow(initial, id) ||
    initial.recordStandIns.pendingChatIds.includes(id)
  )
    return unconfirmed;
  return {
    name,
    confirmed: (state) =>
      state.epicId === epicId &&
      handle.store.getState().beginRenameMutation ===
        state.beginRenameMutation &&
      generation === currentViewerGeneration() &&
      state.chatRecordRefs.byKey[key]?.ownerEpoch === ownerEpoch &&
      state.chatRecordRefs.byKey[key].title === name &&
      matches(state),
  };
}

interface ProfileState {
  readonly rename: SubmittedName | null;
  /** The bot's record as last followed. */
  readonly record: ProfileValues;
  /** What is stored: the record, or a landed Save it does not show yet. */
  readonly stored: ProfileValues;
  readonly values: ProfileValues;
  /** What the last Save could not write. */
  readonly failed: ProfileFlags;
}

interface ProfileDraft {
  readonly stored: ProfileValues;
  readonly values: ProfileValues;
  readonly changed: ProfileFlags;
  readonly failed: ProfileFlags;
  readonly dirty: boolean;
  /** The name was emptied, and a bot cannot go without one. */
  readonly nameMissing: boolean;
  /** The values as a Save sends them. */
  readonly sent: ProfileValues;
  readonly edit: (change: Partial<ProfileValues>) => void;
  readonly putBack: () => void;
  /** Returns the acknowledgement for this submission only. */
  readonly submitName: () => () => void;
  /** After a Save that sent `sent`: what landed is stored now. */
  readonly settle: (sent: ProfileValues, failed: ReadonlyArray<string>) => void;
}

function nameSaved(state: ProfileState, rename: SubmittedName): ProfileState {
  if (state.rename !== rename) return state;
  const { name } = rename;
  return {
    ...state,
    rename: null,
    stored: { ...state.stored, name },
    values:
      state.values.name.trim() === name
        ? { ...state.values, name }
        : state.values,
    failed: { ...state.failed, name: false },
  };
}

const NOTHING_FAILED: ProfileFlags = {
  name: false,
  description: false,
  mascot: false,
  isPrivate: false,
};

/** Text is stored trimmed, so spaces around it are no change. */
function textChanged(text: string, stored: string): boolean {
  return text !== stored && text.trim() !== stored;
}

function changesBetween(
  chatId: string,
  stored: ProfileValues,
  values: ProfileValues,
): ProfileFlags {
  return {
    name: textChanged(values.name, stored.name),
    description: textChanged(values.description, stored.description),
    mascot: !drawsSameMascot(chatId, stored.mascot, values.mascot),
    isPrivate: values.isPrivate !== stored.isPrivate,
  };
}

function anyOf(fields: ProfileFlags): boolean {
  return fields.name || fields.description || fields.mascot || fields.isPrivate;
}

function bothFields(left: ProfileFlags, right: ProfileFlags): ProfileFlags {
  return {
    name: left.name && right.name,
    description: left.description && right.description,
    mascot: left.mascot && right.mascot,
    isPrivate: left.isPrivate && right.isPrivate,
  };
}

/** `under`, with the `fields` that `over` replaces. */
function withFields(
  under: ProfileValues,
  over: ProfileValues,
  fields: ProfileFlags,
): ProfileValues {
  return {
    name: fields.name ? over.name : under.name,
    description: fields.description ? over.description : under.description,
    mascot: fields.mascot ? over.mascot : under.mascot,
    isPrivate: fields.isPrivate ? over.isPrivate : under.isPrivate,
  };
}

/**
 * What Profile holds until its Save. A field nobody touched follows the bot's
 * record. The stored values are kept beside it, because the record can show a
 * landed Save only a moment later.
 */
function useProfileDraft(
  epicId: string,
  chat: ChatProjection,
  isPrivate: boolean | null,
): ProfileDraft {
  const drawn = useBotAppearance(epicId, chat.appearance ?? null);
  const record: ProfileValues = {
    name: chat.title,
    description: chat.description ?? "",
    mascot: savedChatAppearance(chat.id, drawn),
    isPrivate,
  };
  const handle = useMaybeOpenEpicHandle();
  const [held, setHeld] = useState<ProfileState>(() => ({
    rename: null,
    record,
    stored: record,
    values: record,
    failed: NOTHING_FAILED,
  }));
  const changesOf = (stored: ProfileValues, values: ProfileValues) =>
    changesBetween(chat.id, stored, values);
  const news = changesOf(held.record, record);
  const confirmed = useEpicStore(
    (state) => held.rename?.confirmed(state) ?? false,
  );
  const moved: ProfileFlags = {
    name: news.name && held.rename === null,
    description: news.description && !held.failed.description,
    mascot: news.mascot && !held.failed.mascot,
    isPrivate: news.isPrivate && !held.failed.isPrivate,
  };
  let state = held;
  if (anyOf(moved)) {
    const stored = withFields(held.stored, record, moved);
    const touched = changesOf(held.stored, held.values);
    state = {
      ...held,
      record: withFields(held.record, record, moved),
      stored,
      values: withFields(stored, held.values, touched),
    };
  }
  if (confirmed && held.rename !== null) state = nameSaved(state, held.rename);
  if (state !== held) setHeld(state);
  const { stored, values } = state;
  const changed = changesOf(stored, values);
  const name = values.name.trim();
  return {
    stored,
    values,
    changed,
    failed: bothFields(state.failed, changed),
    dirty: anyOf(changed),
    nameMissing: changed.name && name.length === 0,
    sent: {
      name,
      description: values.description.trim(),
      mascot: values.mascot,
      isPrivate: values.isPrivate,
    },
    edit: (change) =>
      setHeld((current) => {
        const next = { ...current.values, ...change };
        return {
          ...current,
          values: next,
          failed: bothFields(current.failed, changesOf(current.stored, next)),
        };
      }),
    putBack: () =>
      setHeld((current) => ({
        ...current,
        rename: null,
        values: current.stored,
        failed: NOTHING_FAILED,
      })),
    submitName: () => {
      const rename = submittedName(handle, chat, name);
      setHeld((current) => ({ ...current, rename }));
      return () => setHeld((current) => nameSaved(current, rename));
    },
    settle: (written, unwritten) => {
      const failed: ProfileFlags = {
        name: false,
        description: unwritten.includes(DESCRIPTION_FIELD),
        mascot: unwritten.includes(MASCOT_FIELD),
        isPrivate: unwritten.includes(PRIVACY_FIELD),
      };
      const landed: ProfileFlags = {
        name: false,
        description: changed.description && !failed.description,
        mascot: changed.mascot && !failed.mascot,
        isPrivate: changed.isPrivate && !failed.isPrivate,
      };
      setHeld((current) => {
        // What failed goes back to before the Save, whatever the record showed
        // while it ran.
        const next = withFields(
          withFields(current.stored, written, landed),
          stored,
          failed,
        );
        return {
          // The rename can have settled before another write or a
          // connector read. Neither can undo it or replace a newer edit.
          rename: current.rename,
          record: withFields(current.record, state.record, failed),
          stored: next,
          values: {
            ...withFields(next, written, failed),
            name: current.values.name,
          },
          failed: {
            ...failed,
            name: current.rename !== null && unwritten.includes(NAME_FIELD),
          },
        };
      });
    },
  };
}

type WindowWrite = "save" | "apply" | "ask";

/**
 * Runs `send` once `ready`, but not in the middle of a mouse press: a write
 * turns the controls off, and the pressed one would miss its click.
 */
function useSendBetweenPresses(ready: boolean, send: () => void): void {
  const pressed = useRef(false);
  const attempt = useEffectEvent(() => {
    if (ready && !pressed.current) send();
  });
  useEffect(() => {
    if (ready) attempt();
  }, [ready]);
  useEffect(() => {
    let timer: number | undefined;
    const press = (event: MouseEvent): void => {
      if (event.button !== 0) return;
      window.clearTimeout(timer);
      pressed.current = true;
    };
    // A click comes right after its release, in the same task.
    const release = (): void => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        pressed.current = false;
        attempt();
      });
    };
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    for (const type of ["pointerdown", "mousedown"] as const)
      window.addEventListener(type, press, options);
    for (const type of ["pointerup", "pointercancel", "mouseup", "click"])
      window.addEventListener(type, release, options);
    // A system menu or another window can take the release for itself.
    window.addEventListener("contextmenu", release, options);
    // Not captured: a press blurs the field it leaves, which is no release.
    window.addEventListener("blur", release, { signal: listeners.signal });
    return () => {
      listeners.abort();
      window.clearTimeout(timer);
    };
  }, []);
}

/**
 * Sends a change on Channels as it is made, one at a time, and puts the stored
 * value back when it does not land.
 */
function useChannelsActAtOnce(input: {
  readonly connectors: BotConnectorForms | null;
  readonly canWriteOwn: boolean;
  readonly busy: boolean;
  readonly take: (kind: WindowWrite) => (() => void) | null;
  readonly onFailed: (
    failed: ReadonlyArray<string>,
    onlyRetiredName: boolean,
  ) => void;
}) {
  const { connectors, busy, take, onFailed } = input;
  const mayWrite = useLiveFlag(input.canWriteOwn);
  const apply = useMutation<
    { failed: readonly string[]; onlyRetiredName: boolean },
    Error,
    ReadonlyArray<FieldWrite>
  >({
    mutationKey: epicMutationKeys.saveBotSettings(),
    mutationFn: async (writes) => {
      const failed = mayWrite()
        ? await unsavedFields(writes, () => Promise.resolve())
        : writes.map((item) => item.field);
      // A retired name reports a loss without attempting a name write.
      const onlyRetiredName =
        failed.length === 1 &&
        failed[0] === MENTION_NAME_FIELD &&
        !writes.some(({ phase }) => phase === "mention-name");
      return { failed, onlyRetiredName };
    },
  });
  // A change whose connection is gone waits for the person to discard it.
  const sending =
    connectors !== null &&
    connectors.mentions.names.editing === null &&
    !connectors.mentions.unavailable &&
    connectors.channels.unavailable.length === 0 &&
    connectors.channels.writes.length + connectors.mentions.writes.length > 0;
  const ready =
    sending &&
    !busy &&
    !connectors.channels.saveBlocked &&
    !connectors.mentions.saveBlocked;
  useSendBetweenPresses(ready, () => {
    if (connectors === null) return;
    const { channels, mentions } = connectors;
    const release = take("apply");
    if (release === null) return;
    void apply
      .mutateAsync([...channels.writes, ...mentions.writes])
      .then(({ failed, onlyRetiredName }) => {
        if (failed.length === 0) return;
        // The press released by a retired name may already have opened another panel.
        if (!onlyRetiredName) {
          channels.revert();
          mentions.revert();
          if (failed.includes(MENTION_NAME_FIELD)) channels.setPanel(null);
        }
        onFailed(failed, onlyRetiredName);
      })
      .catch(() => undefined)
      .finally(release);
  });
  return {
    /** The fields the last change did not land. */
    failed: apply.data?.failed ?? [],
    onlyRetiredName: apply.data?.onlyRetiredName,
    /** A change is held that goes out by itself. */
    sending,
  };
}

type WindowTab = "profile" | "channels" | "triggers";

interface Closing {
  /** The question about unsaved changes is open. */
  readonly asking: boolean;
  /** The window closes once the write under way has landed. */
  readonly leaving: boolean;
  /** Where that write failed. */
  readonly failed: WindowTab | null;
  /** Closes the window, and goes where the person was going. */
  readonly close: () => void;
  /** What asked to close it, or null for the window's own X. */
  readonly opener: HTMLElement | null;
}

const NOT_CLOSING: Closing = {
  asking: false,
  leaving: false,
  failed: null,
  close: () => undefined,
  opener: null,
};

/**
 * Closing the window. It waits for a write under way, stays on the tab where
 * one failed, and asks once while something else would be lost.
 */
function useWindowClosing(input: {
  readonly writing: boolean;
  readonly held: boolean;
  /** Trigger edits are held that their last Save could not write. */
  readonly triggersFailed: boolean;
  readonly webhook: WebhookTyping;
  readonly showTab: (tab: WindowTab) => void;
}) {
  const { writing, held, webhook, showTab } = input;
  const [closing, setClosing] = useState(NOT_CLOSING);
  const written = closing.leaving && !writing;
  const failed = closing.failed ?? (input.triggersFailed ? "triggers" : null);
  const stay = (tab: WindowTab): void => {
    setClosing(NOT_CLOSING);
    showTab(tab);
  };
  if (written && failed !== null) stay(failed);
  else if (written && held)
    setClosing({ ...closing, asking: true, leaving: false });
  // Asked already, the person chose Save: the row still has its own to press.
  else if (written && closing.asking && webhook.held) stay("triggers");
  // The webhook's own question took over.
  else if (written && webhook.asking) setClosing(NOT_CLOSING);
  const landed = written && failed === null && !held;
  const leaveWritten = useEffectEvent(() =>
    webhook.leave(closing.close, closing.opener),
  );
  useEffect(() => {
    if (landed) leaveWritten();
  }, [landed]);
  return {
    asking: closing.asking,
    /** Asked to close, and neither closed nor staying yet. */
    unsettled: [closing.asking, closing.leaving, webhook.asking].includes(true),
    stay,
    /** Asked to close the window with `close`. */
    request: (close: () => void, opener: HTMLElement | null): void => {
      // A second press does not wait for a slow answer.
      if (writing && !closing.leaving)
        setClosing({ ...NOT_CLOSING, leaving: true, close, opener });
      else if (held)
        setClosing({ ...NOT_CLOSING, asking: true, close, opener });
      else webhook.leave(close, opener);
    },
    /** Closes now, and drops what is unsaved. */
    discard: (): void => {
      setClosing(NOT_CLOSING);
      closing.close();
    },
    /** Keeps the question open over the write that starts now. */
    leaveOnceWritten: (): void =>
      setClosing((current) => ({
        ...current,
        asking: true,
        leaving: true,
        failed: null,
      })),
    onFailed: (tab: WindowTab): void =>
      setClosing((current) =>
        current.leaving ? { ...current, failed: tab } : current,
      ),
    cancel: (): void => setClosing(NOT_CLOSING),
  };
}

function useWindowTab(
  initialTab: string | null,
  opening: () => "profile" | "channels" | null,
) {
  const [picked, setPicked] = useState(initialTab);
  // Settled once: by the first answer, or by the person before it came.
  const settled = picked ?? opening();
  if (settled !== picked) setPicked(settled);
  useEffect(() => {
    if (settled !== null) return;
    const timer = window.setTimeout(() => {
      setPicked((current) => current ?? "profile");
    }, 1_500);
    return () => window.clearTimeout(timer);
  }, [settled]);
  // An empty controlled value keeps all panels hidden and the tabs usable.
  return { tab: settled ?? "", setTab: setPicked };
}

/**
 * Gives the keyboard back to a pressed control that turned off, once nothing
 * is being written. A browser drops the focus of a disabled control.
 */
function useFocusKept(writing: boolean): void {
  const dropped = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused.matches(":disabled")) {
      dropped.current = focused;
    }
    if (writing || dropped.current === null) return;
    if (focused === dropped.current || focused === document.body) {
      focusReturnTarget(dropped.current)?.focus();
    }
    dropped.current = null;
  });
}

/** Sends what Profile holds. `closing` also sends the held trigger edits. */
function useProfileSave(input: {
  readonly props: BotSettingsFormProps;
  readonly profile: ProfileDraft;
  readonly visibility: BotVisibility;
  readonly canEditTask: boolean;
  readonly canWriteOwn: boolean;
  readonly take: (kind: WindowWrite) => (() => void) | null;
  readonly onFailed: (failed: ReadonlyArray<string>) => void;
}) {
  const { props, profile, canEditTask, canWriteOwn } = input;
  const { epicId, chat, hostId, connectors } = props;
  const { changed, sent } = profile;
  const looks = useHostSupportsMethod(hostId, "epic.setChatAppearance");
  const describes = useHostSupportsMethod(hostId, "epic.setChatDescription");
  const renameTab = useRenameCanvasTabCommit(epicId, props.viewTabId);
  const setAppearance = useEpicSetChatAppearance();
  const setDescription = useEpicSetChatDescription();
  const maySave = useLiveFlag(canEditTask);
  const maySaveOwn = useLiveFlag(canWriteOwn);
  const stored = chat.appearance ?? null;
  // A bot with no saved look has its generated one saved along the way. That
  // waits on the bot's computer, which a removed sandbox no longer has.
  const writesLook =
    canWriteOwn &&
    looks &&
    (changed.mascot ||
      (profile.dirty &&
        stored === null &&
        connectors?.sandboxRemoved !== true));
  // Answers the fields whose write did not land; the form keeps them.
  const saveFields = useMutation<
    ReadonlyArray<string>,
    Error,
    ReadonlyArray<FieldWrite>
  >({
    mutationKey: epicMutationKeys.saveBotSettings(),
    mutationFn: async (writes) => {
      if (!maySave() || (canWriteOwn && !maySaveOwn()))
        return writes.map((item) => item.field);
      const failed = await unsavedFields(writes, async () =>
        connectors?.channels.sendPicture({
          appearance: writesLook ? sent.mascot : stored,
        }),
      );
      if (changed.name) await connectors?.mentions.refreshNames();
      const profileLanded =
        (changed.name && !failed.includes(NAME_FIELD)) ||
        (writesLook && !failed.includes(MASCOT_FIELD)) ||
        (changed.description && !failed.includes(DESCRIPTION_FIELD));
      if (profileLanded) await connectors?.channels.teamsApp.refresh();
      // The first save of a generated look is no change the person made.
      return failed.filter((field) => field !== MASCOT_FIELD || changed.mascot);
    },
  });

  const profileWrites = (): FieldWrite[] => {
    const writes: FieldWrite[] = [];
    if (changed.name) {
      const tile = {
        id: chat.id,
        instanceId: chat.id,
        type: "chat" as const,
        name: chat.title,
        hostId,
      };
      const acknowledge = profile.submitName();
      writes.push({
        field: NAME_FIELD,
        write: async () => {
          const saved = await renameTab(tile, sent.name, null);
          if (saved) acknowledge();
          return saved;
        },
      });
    }
    const target = { epicId, chatId: chat.id, hostId };
    if (writesLook || changed.mascot) {
      writes.push({
        field: MASCOT_FIELD,
        write: () => {
          if (!writesLook) return Promise.resolve(false);
          return setAppearance
            .mutateAsync({ ...target, appearance: sent.mascot })
            .then((answer) => answer.updated);
        },
      });
    }
    if (changed.description) {
      const { description } = sent;
      writes.push({
        field: DESCRIPTION_FIELD,
        write: () => {
          if (!canWriteOwn || !describes) return Promise.resolve(false);
          return setDescription
            .mutateAsync({
              ...target,
              description: description.length === 0 ? null : description,
            })
            .then((answer) => answer.updated);
        },
      });
    }
    const { isPrivate } = sent;
    if (changed.isPrivate && isPrivate !== null)
      writes.push({
        field: PRIVACY_FIELD,
        write: () => input.visibility.write(isPrivate),
      });
    return writes;
  };
  const save = (closing: boolean): void => {
    if (!canEditTask) return;
    const release = input.take("save");
    if (release === null) return;
    const writes = profileWrites();
    if (closing && connectors !== null)
      writes.push(
        ...connectors.triggers.writes.map((item) => ({
          ...item,
          phase: "trigger" as const,
        })),
      );
    void saveFields
      .mutateAsync(writes)
      .then((failed) => {
        profile.settle(sent, failed);
        if (failed.length > 0) input.onFailed(failed);
      })
      .catch(() => undefined)
      .finally(release);
  };
  return { save, looks, describes };
}

/** The Profile tab: its fields wait for Save, Skills do not. */
function ProfileFields(props: {
  readonly form: BotSettingsFormProps;
  readonly profile: ProfileDraft;
  readonly visibility: BotVisibility;
  readonly nameTaken: boolean;
  readonly canEditTask: boolean;
  readonly canWriteOwn: boolean;
  /** What the bot's computer takes. */
  readonly looks: boolean;
  readonly describes: boolean;
  readonly nameRef: Ref<HTMLInputElement>;
  /** Locked while Save runs: it sent what the fields held. */
  readonly saving: boolean;
}): ReactNode {
  const { chat, epicId } = props.form;
  const ownLocked = !props.canWriteOwn || props.saving;
  const { visibility } = props;
  const { values, changed, edit, failed } = props.profile;
  const retry = [
    failed.mascot ? MASCOT_FIELD : null,
    failed.description ? DESCRIPTION_FIELD : null,
    failed.isPrivate ? PRIVACY_FIELD : null,
  ].filter((field) => field !== null);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <NameField
        inputRef={props.nameRef}
        name={values.name}
        taken={props.nameTaken}
        missing={props.profile.nameMissing}
        unsaved={failed.name}
        disabled={!props.canEditTask || props.saving}
        onChange={(name) => edit({ name })}
      />
      <DescriptionField
        description={values.description}
        disabled={ownLocked || !props.describes}
        onChange={(description) => edit({ description })}
      />
      <MascotField
        taskId={epicId}
        chatId={chat.id}
        mascot={values.mascot}
        disabled={ownLocked || !props.looks}
        onChange={(mascot) =>
          edit({ mascot: readBotAppearance(epicId, mascot) })
        }
      />
      {values.isPrivate === null ? null : (
        <BotPrivacyField
          isPrivate={values.isPrivate}
          becomingPrivate={
            changed.isPrivate && values.isPrivate
              ? visibility.becomingPrivate
              : null
          }
          disabled={ownLocked || visibility.disabled}
          onChange={(isPrivate) => edit({ isPrivate })}
        />
      )}
      <BotSkillsField taskId={epicId} chatId={chat.id} hostId={chat.hostId} />
      <FailedNotice
        text={
          retry.length === 0
            ? null
            : `Couldn't save ${retry.join(", ")}. Save again to retry.`
        }
      />
    </div>
  );
}

function WindowTabs(props: {
  readonly tab: string;
  readonly unsaved: boolean;
}): ReactNode {
  const list = useRef<HTMLDivElement>(null);
  // During the first read focus rests on the dialog. Move it to the chosen
  // tab once it exists, unless the person has already moved to another control.
  useLayoutEffect(() => {
    const tabs = list.current;
    if (!tabs || props.tab === "") return;
    const focused = document.activeElement;
    if (tabs.contains(focused) || tabs.closest('[role="dialog"]') === focused)
      tabs.querySelector<HTMLElement>("[data-state=active]")?.focus();
  }, [props.tab]);
  return (
    <TabsList
      ref={list}
      data-check-mention=""
      variant="line"
      className="w-full"
      aria-label="Edit bot"
    >
      <TabsTrigger value="profile">
        Profile
        {props.unsaved ? (
          <span
            role="img"
            aria-label="Unsaved"
            className="size-1.5 rounded-full bg-info"
          />
        ) : null}
      </TabsTrigger>
      <TabsTrigger value="channels">Channels</TabsTrigger>
      <TabsTrigger value="triggers">Triggers</TabsTrigger>
    </TabsList>
  );
}

// Creating a sheet opens another task. Keep the editor outside the portal
// alive even if the original tab falls out of the recent tabs while away.
function HoldProfileDraft(props: {
  readonly epicId: string;
  readonly viewTabId: string;
}): null {
  useHeldEpicSurface(props.viewTabId);
  useEpicDraftGuard(props.epicId, true);
  return null;
}

function BotSettingsForm(props: BotSettingsFormProps): ReactNode {
  const { epicId, chat, connectors } = props;
  const concealed = usePortalConcealed();
  const canEditTask = isEditableRole(useEpicPermissionRole());
  const canWriteOwn = useCanWriteOwn(chat);
  const visibility = useBotVisibility({
    epicId,
    sharing: useChatSharingValue(epicId),
    botId: chat.id,
    mayManage: chat.ownedByViewer && canEditTask,
  });
  const profile = useProfileDraft(epicId, chat, visibility.isPrivate);
  const { dirty } = profile;
  const { tab, setTab } = useWindowTab(props.initialTab, () =>
    connectors === null || !canWriteOwn || dirty
      ? "profile"
      : openingTab(connectors),
  );
  const { visit, connect: openVisit, sheet } = useEditorVisit(props);
  const trip = useConnectorTrip(props.opening);
  const connect: typeof openVisit = (provider, success) => {
    if (!trip.start(provider, success)) openVisit(provider, success);
  };
  const slot = useWriteSlot<WindowWrite>();
  const triggers = heldTriggers(connectors);
  const saving = slot.holder === "save";
  const busy = slot.holder !== null || triggers.saving;
  const channels = useChannelsActAtOnce({
    connectors,
    canWriteOwn,
    busy,
    take: slot.take,
    onFailed: (failed, onlyRetiredName) => {
      if (!settingsOpen(epicId, chat.id, props.opening)) {
        toast.error(couldNotSave(failed));
        return;
      }
      if (onlyRetiredName) return;
      // These two open their menu again, which draws on Channels.
      if (failed.includes(MENTION_NAME_FIELD) || failed.includes(HANDLE_FIELD))
        setTab("channels");
      closing.onFailed("channels");
    },
  });
  const closing = useWindowClosing({
    writing: busy || channels.sending,
    held: dirty || triggers.held,
    triggersFailed: triggers.failed,
    webhook: webhookTyping(connectors),
    showTab: setTab,
  });
  const { save, looks, describes } = useProfileSave({
    props,
    profile,
    visibility,
    canEditTask,
    canWriteOwn,
    take: slot.take,
    onFailed: (failed) =>
      closing.onFailed(
        failed.every((field) => field === TRIGGERS_FIELD)
          ? "triggers"
          : "profile",
      ),
  });
  const nameTaken = useNameTakenByOtherBot(chat, profile.values.name);
  useFocusKept(busy);
  const saveDisabled = busy || nameTaken || profile.nameMissing;
  const closeWindow = (): void =>
    closeSettingsOf(epicId, chat.id, props.opening);
  useLeaveWithSettings(() => {
    trip.comeBack();
    closing.request(closeWindow, null);
  });
  useMakeWay({
    form: props,
    trip,
    held: [
      busy,
      channels.sending,
      dirty,
      triggers.held,
      webhookTyping(connectors).held,
    ].includes(true),
    close: (then) =>
      closing.request(() => {
        closeWindow();
        then();
      }, null),
    unsettled: closing.unsettled,
  });
  const settled = !busy && !dirty && visit === null && !trip.on;
  const onAsk = useAskInChat(
    props,
    slot.take,
    settled && !connectorsHold(connectors),
  );
  const showTab = (next: string): void => {
    if (connectors) connectors.mentions.leave(() => setTab(next));
    else setTab(next);
  };
  const nameWanted = useRef(false);
  const requestClose = (): void => {
    if (connectors?.mentions.active) connectors.mentions.leave(() => {});
    else closing.request(closeWindow, null);
  };
  const showTask = use(ShowBotTaskContext);
  const leaveForTask = (then: () => void, opener: HTMLElement | null): void =>
    closing.request(() => {
      closeWindow();
      showTask();
      then();
    }, opener);
  // What a webhook leads to is a chat of the task, and `close` opens it.
  const leaveForChat: LeaveSettings = (close, opener) =>
    closing.request(() => {
      showTask();
      close();
    }, opener);
  const saveAndClose = (): void => {
    // An unfinished trigger cannot be sent: its form says what it needs.
    if (triggers.held && !triggers.sendable) {
      closing.stay("triggers");
      return;
    }
    closing.leaveOnceWritten();
    save(true);
  };

  const form = (rows: ServiceRows | null): ReactNode => (
    <>
      <DialogHeader className={props.boxes.header}>
        <DialogTitle className="flex min-w-0 items-center gap-2.5">
          <BotMascot
            chatId={chat.id}
            appearance={profile.stored.mascot}
            taskId={epicId}
            size="sm"
          />
          <span className="truncate">{chat.title}</span>
          <span className="sr-only">settings</span>
        </DialogTitle>
      </DialogHeader>
      <Tabs value={tab} onValueChange={showTab} className="min-h-0 min-w-0">
        {connectors !== null ? <WindowTabs tab={tab} unsaved={dirty} /> : null}
        <div className={props.boxes.fields}>
          {tab === "" ? (
            <div
              aria-busy="true"
              className="flex flex-1 items-center justify-center py-6"
            >
              <MutedAgentSpinner />
            </div>
          ) : null}
          <TabsContent value="profile" className="min-w-0">
            <ProfileFields
              form={props}
              profile={profile}
              visibility={visibility}
              nameTaken={nameTaken}
              canEditTask={canEditTask}
              canWriteOwn={canWriteOwn}
              looks={looks}
              nameRef={(node) => {
                if (node === null || !nameWanted.current) return;
                nameWanted.current = false;
                node.focus();
              }}
              describes={describes}
              saving={saving}
            />
          </TabsContent>
          {connectors !== null && rows !== null ? (
            <ConnectorSections
              hostId={props.hostId}
              onAsk={onAsk}
              tab={tab}
              name={chat.title}
              connectors={connectors}
              rows={rows}
              busy={busy}
              onRename={() => {
                nameWanted.current = true;
                showTab("profile");
              }}
              visit={visit}
              leaveFor={leaveForChat}
              connect={connect}
            />
          ) : null}
        </div>
      </Tabs>
      {tab === "channels" || channels.onlyRetiredName ? (
        <FailedNotice text={channelsFailure(channels.failed, connectors)} />
      ) : null}
      {tab === "triggers" ? <TripNotice line={trip.line} /> : null}
      {tab === "profile" ? (
        <DialogFooter className={props.boxes.footer}>
          <ProfileFooter
            canEdit={canEditTask}
            dirty={dirty}
            saveDisabled={saveDisabled}
            saving={saving}
            onCancel={profile.putBack}
            onSave={() => save(false)}
          />
        </DialogFooter>
      ) : null}
      {closing.asking ? (
        <UnsavedChangesDialog
          name={chat.title}
          saveDisabled={saveDisabled}
          saving={saving}
          onCancel={closing.cancel}
          onDiscard={closing.discard}
          onSave={saveAndClose}
        />
      ) : null}
    </>
  );
  const surface = (rows: ServiceRows | null): ReactNode => (
    <BotSettingsSurface
      choosingTab={tab === ""}
      key={sheet ? "sheet" : "dialog"}
      sheet={sheet}
      opener={props.opener}
      anchor={props.anchor}
      form={
        <LeaveBotSettingsContext value={leaveForTask}>
          {form(rows)}
        </LeaveBotSettingsContext>
      }
      onClose={requestClose}
    />
  );
  return (
    <>
      {dirty ? (
        <HoldProfileDraft epicId={epicId} viewTabId={props.viewTabId} />
      ) : null}
      <PortalConcealmentProvider value={concealed || trip.aside}>
        {connectors === null ? (
          surface(null)
        ) : (
          <EnvironmentListRecoveryContext
            value={!concealed && !trip.aside && tab === "channels"}
          >
            <ConnectorsKept
              hostId={props.hostId}
              name={chat.title}
              tab={tab}
              busy={busy}
              connectors={connectors}
              triggersOn={props.triggersOn}
              connect={connect}
              onLeave={requestClose}
              onRename={() => {
                nameWanted.current = true;
                showTab("profile");
              }}
            >
              {surface}
            </ConnectorsKept>
          </EnvironmentListRecoveryContext>
        )}
      </PortalConcealmentProvider>
      <TripUnderWay
        trip={trip}
        hostId={props.hostId}
        epicId={epicId}
        viewTabId={props.viewTabId}
      />
    </>
  );
}

/**
 * Another bot was asked for while this window is aside: it comes back, and
 * settles what it holds as at any close, before the other opens.
 */
function useMakeWay(input: {
  readonly form: BotSettingsFormProps;
  readonly trip: ConnectorTripControl;
  /** It holds, or is writing, what a close has to settle. */
  readonly held: boolean;
  readonly close: (then: () => void) => void;
  /** The person has yet to say whether this window closes. */
  readonly unsettled: boolean;
}): void {
  const { form, trip, held, close, unsettled } = input;
  const { epicId, opening, viewTabId } = form;
  const botChatId = form.chat.id;
  const place = use(BotWindowPlaceContext);
  const navigate = useNavigate();
  const leaveForTask = useLeaveSettingsForTask();
  const asked = useRef<BotViewRequest | null>(null);
  const waiting = useBotSettingsDialogStore((state) =>
    state.target?.opening === opening ? state.waiting : null,
  );
  /** Brings this window to where it can be seen. */
  const show = (): void => {
    if (place.over === "task") {
      closeSystemOverlay();
      activateTabIntent(
        navigate,
        existingEpicTabIntent({
          epicId,
          tabId: viewTabId,
          focus: undefined,
        }),
        undefined,
      );
    } else if (place.behind) {
      navigateToSettingsSection(
        settingsSectionFromPath(
          useTabsStore.getState().systemTabs.settings?.lastPath ?? null,
        ),
      );
    }
  };
  const answer = useEffectEvent((): void => {
    const next = takeWaitingBotView();
    if (next === null) return;
    const { usage } = next;
    const adds = usage !== undefined && startsAdding(usage);
    const same =
      next.botChatId === botChatId && next.view === "settings" && !adds;
    trip.comeBack();
    // The question, or the window itself, has to be seen to be answered.
    if (same || held) show();
    if (same) {
      next.releaseAnchor?.();
      return;
    }
    asked.current = next;
    close(() => {
      asked.current = null;
      if (usage !== undefined) {
        if (requestUsage(usage))
          leaveForTask(next.taskId, () => settleUsageBotSettings(usage, null));
        return;
      }
      // Nothing moved, or both were over Settings, which is still up.
      if (!held || (next.holderId !== undefined && place.over !== "task")) {
        openBotView(next);
        return;
      }
      // Picked in Settings, so it opens over Settings.
      if (next.holderId !== undefined) {
        openSettingsSection("mcp-servers", () => openBotView(next));
        return;
      }
      // Asked for in a task, so it opens in its own.
      closeSystemOverlay();
      activateTabIntent(
        navigate,
        openEpicTabIntent({ epicId: next.taskId, focus: undefined }),
        undefined,
      );
      openBotView(next);
    });
  });
  // Only the window that made the trip answers, where a task has two tabs.
  const mine = trip.on;
  useEffect(() => {
    if (waiting !== null && mine) answer();
  }, [waiting, mine]);
  // However the person came to keep this window, the other isn't coming.
  useEffect(() => {
    if (unsettled) return;
    asked.current?.releaseAnchor?.();
    asked.current = null;
  }, [unsettled]);
}

/** Whether it starts adding something, which the same bot's window would not. */
function startsAdding({ adding, webhook }: PendingUsage): boolean {
  return adding !== null || webhook !== undefined;
}

/** Runs `leave` when the Settings page that this window was opened over closes. */
function useLeaveWithSettings(leave: () => void): void {
  const place = use(BotWindowPlaceContext);
  const closed = place.over === "settings" && place.closed;
  const onClosed = useEffectEvent(leave);
  useEffect(() => {
    if (closed) onClosed();
  }, [closed]);
}

/** Runs the trip that connects a service, beside the window that it puts aside. */
function TripUnderWay(props: {
  readonly trip: ConnectorTripControl;
  readonly hostId: string;
  readonly epicId: string;
  readonly viewTabId: string;
}): ReactNode {
  const { trip } = props;
  const { provider, rowOverTask } = trip;
  return (
    <>
      {provider === null || trip.ended ? null : (
        <ConnectorTrip
          hostId={props.hostId}
          provider={provider}
          onUnderWay={trip.underWay}
          onRoleRefused={trip.roleRefused}
          onEnd={trip.end}
        />
      )}
      {rowOverTask === null ? null : (
        <SettingsOverTask
          row={rowOverTask}
          epicId={props.epicId}
          viewTabId={props.viewTabId}
          ended={trip.ended}
          onBack={trip.comeBack}
        />
      )}
    </>
  );
}

/**
 * The bot's name; a name another bot of the task has is refused here, and a
 * rename the last Save could not land is said here, over the typed name.
 */
function NameField({
  inputRef,
  ...props
}: {
  readonly inputRef: Ref<HTMLInputElement>;
  readonly name: string;
  readonly taken: boolean;
  readonly missing: boolean;
  readonly unsaved: boolean;
  readonly disabled: boolean;
  readonly onChange: (name: string) => void;
}): ReactNode {
  const inputId = useId();
  const errorId = useId();
  let error: string | null = null;
  if (props.taken) {
    error = `Another bot in this task is called ${props.name.trim()}. Pick a different name.`;
  } else if (props.missing) {
    error = "Enter a name.";
  } else if (props.unsaved) {
    error = "Couldn't rename it. Save again to retry.";
  }
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={inputId}>Name</Label>
      <Input
        id={inputId}
        ref={inputRef}
        value={props.name}
        disabled={props.disabled}
        aria-invalid={error !== null}
        aria-describedby={error === null ? undefined : errorId}
        onChange={(event) => props.onChange(event.target.value)}
      />
      {error === null ? null : (
        <p id={errorId} className="text-ui-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * What the bot is for, in a sentence or two. Optional: a bot without one
 * works as before. The count shows once the text nears the limit.
 */
function DescriptionField(props: {
  readonly description: string;
  readonly disabled: boolean;
  readonly onChange: (description: string) => void;
}): ReactNode {
  const inputId = useId();
  const captionId = useId();
  const length = props.description.length;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={inputId}>Description</Label>
      <Textarea
        id={inputId}
        value={props.description}
        rows={2}
        maxLength={CHAT_DESCRIPTION_MAX_LENGTH}
        placeholder="What this bot is for"
        disabled={props.disabled}
        aria-describedby={captionId}
        onChange={(event) => props.onChange(event.target.value)}
      />
      <div id={captionId} className="flex items-start justify-between gap-2">
        <FieldCaption>
          The bot reads this, and other agents see it when they pick a bot.
        </FieldCaption>
        {length >= DESCRIPTION_COUNT_FROM ? (
          <span className="shrink-0 text-ui-xs text-muted-foreground tabular-nums">
            {`${String(length)}/${String(CHAT_DESCRIPTION_MAX_LENGTH)}`}
          </span>
        ) : null}
      </div>
    </div>
  );
}

const DESCRIPTION_COUNT_FROM = 400;

/** What the last write did not land, on the tab it was made on. */
function FailedNotice(props: { readonly text: string | null }): ReactNode {
  return props.text === null ? null : (
    <p role="alert" className="text-ui-xs text-destructive">
      {props.text}
    </p>
  );
}

/** Why the service that Triggers went to connect isn't connected. */
function TripNotice(props: {
  readonly line: ConnectorTripLine | null;
}): ReactNode {
  const { line } = props;
  if (line === null || !line.waits)
    return <FailedNotice text={line?.text ?? null} />;
  return (
    <p role="status" className="text-ui-xs text-muted-foreground">
      {line.text}
    </p>
  );
}

/** A refused handle says why in its own field. */
function channelsFailure(
  failed: ReadonlyArray<string>,
  connectors: BotConnectorForms | null,
): string | null {
  if (connectors === null) return null;
  const { handleUnsavedNotice: notice, slackRefusal } = connectors.channels;
  if (failed.includes(HANDLE_FIELD) && notice !== null) return notice;
  const fields = failed.filter(
    (field) => field !== HANDLE_FIELD || slackRefusal === null,
  );
  return fields.length === 0 ? null : couldNotSave(fields);
}

function couldNotSave(fields: ReadonlyArray<string>): string {
  return `Couldn't save ${fields.join(", ")}.`;
}

/** Whether this opening of the dialog is still the one on screen. */
function settingsOpen(
  taskId: string,
  botChatId: string,
  opening: number,
): boolean {
  const target = useBotSettingsDialogStore.getState().target;
  return (
    target !== null &&
    target.taskId === taskId &&
    target.botChatId === botChatId &&
    target.opening === opening
  );
}

/** A completed write may close only the dialog opening that sent it. */
function closeSettingsOf(
  taskId: string,
  botChatId: string,
  opening: number,
): void {
  if (settingsOpen(taskId, botChatId, opening)) closeBotSettings();
}

const NAME_FIELD = "Name";
const MASCOT_FIELD = "Mascot";
const DESCRIPTION_FIELD = "Description";
const PRIVACY_FIELD = "Privacy";
const TRIGGERS_FIELD = "Triggers";
const MENTION_NAME_FIELD = "Mention name";

/** Includes dependent fields skipped when a prerequisite did not land. */
async function unsavedFields(
  writes: ReadonlyArray<FieldWrite>,
  sendPicture: () => Promise<void>,
): Promise<ReadonlyArray<string>> {
  // Trigger writes need a settled binding list, and each install refreshes
  // all the connector reads.
  const failed = new Set<string>();
  let nameRefused = false;
  for (const phase of [
    "trigger",
    "mention-name",
    "mentions",
    undefined,
    "install",
  ] as const) {
    if (nameRefused) {
      for (const item of writes)
        if (item.phase === phase) failed.add(item.field);
      continue;
    }
    // A look the host does not hold is not sent.
    if (phase === "install" && !failed.has(MASCOT_FIELD)) await sendPicture();
    const fields = writes.filter((item) => item.phase === phase);
    if (fields.length === 0) continue;
    const skipInstall = phase === "install" && failed.has(MASCOT_FIELD);
    const results = await Promise.allSettled(
      fields.map((item) =>
        skipInstall ? Promise.resolve(false) : item.write(),
      ),
    );
    for (const [index, result] of results.entries()) {
      if (result.status === "fulfilled" && result.value === true) continue;
      if (
        phase === "mention-name" &&
        (result.status === "rejected" || result.value !== "unread")
      )
        nameRefused = true;
      failed.add(fields[index].field);
    }
  }
  return [...failed];
}

function FieldCaption(props: { readonly children: ReactNode }): ReactNode {
  return <p className="text-ui-xs text-muted-foreground">{props.children}</p>;
}

/**
 * The mascot as it stands, a row of it in each default colour (its colour
 * pressed), and "Customize" for every part and colour.
 */
function MascotField(props: {
  readonly taskId: string;
  readonly chatId: string;
  readonly mascot: ChatAppearance;
  readonly disabled: boolean;
  readonly onChange: (mascot: ChatAppearance) => void;
}): ReactNode {
  const labelId = useId();
  const color = chatMascotColor(props.chatId, props.mascot);
  return (
    <div className="flex flex-col gap-1.5">
      <span id={labelId} className="text-ui-sm font-medium text-foreground">
        Mascot
      </span>
      <div className="flex flex-wrap items-center gap-3">
        <BotMascot
          chatId={props.chatId}
          appearance={props.mascot}
          taskId={props.taskId}
          size="lg"
        />
        <div
          role="group"
          aria-labelledby={labelId}
          className="flex flex-wrap gap-2"
        >
          {MASCOT_DEFAULT_COLORS.map(({ name, hex }) => (
            <Button
              key={hex}
              type="button"
              variant="swatch"
              size="icon-lg"
              aria-label={`Mascot: ${name}`}
              aria-pressed={color === hex}
              disabled={props.disabled}
              onClick={() => props.onChange({ ...props.mascot, color: hex })}
            >
              <BotMascot
                chatId={props.chatId}
                appearance={{ ...props.mascot, color: hex }}
                taskId={props.taskId}
                size="sm"
              />
            </Button>
          ))}
        </div>
        <BotAvatarSheetPicker
          taskId={props.taskId}
          mascot={props.mascot}
          disabled={props.disabled}
          onChange={props.onChange}
        />
        <MascotEditor
          taskId={props.taskId}
          chatId={props.chatId}
          mascot={props.mascot}
          disabled={props.disabled}
          onChange={props.onChange}
        />
      </div>
    </div>
  );
}

/** The task's active bots, as {@link botsForPane} reads them. */
function useTaskBots(): ReadonlyArray<ChatProjection> {
  const chats = useEpicStore((state) => state.chats);
  const census = useEpicStore(taskChatCensus);
  return useMemo(() => {
    const records = chats.allIds
      .filter((id) => Object.hasOwn(chats.byId, id))
      .map((id) => classifiableChat(chats.byId[id]));
    return botsForPane(records, census).map((bot) => chats.byId[bot.id]);
  }, [census, chats]);
}

/**
 * Whether `name` is a new name for `bot` that another active bot of the
 * task already has. Two bots in one task never share a name; a name already
 * shared before this edit stays.
 */
function useNameTakenByOtherBot(bot: ChatProjection, name: string): boolean {
  const bots = useTaskBots();
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed === bot.title) return false;
  const wanted = trimmed.toLowerCase();
  return bots.some(
    (other) =>
      other.id !== bot.id && other.title.trim().toLowerCase() === wanted,
  );
}
