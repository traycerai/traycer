import {
  lazy,
  Suspense,
  use,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useMutation } from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { CHAT_DESCRIPTION_MAX_LENGTH } from "@traycer/protocol/host/epic/chat-description";
import { ArchiveBotDialog } from "@/components/task-bots/archive-bot-dialog";
import { BotPrivacyField } from "@/components/task-bots/bot-privacy";
import { isProjectOff } from "./bot-channels/mention-model";
import {
  useBotMentions,
  type BotMentionsForm,
} from "./bot-channels/use-bot-mentions";
import { BotChannelsSection } from "@/components/task-bots/bot-channels/bot-channels-section";
import type { BotChannelConnectOptions } from "@/components/task-bots/bot-channels/slack-app-channel";
import {
  HANDLE_FIELD,
  useBotChannelsForm,
  type BotChannelsForm,
  type BotSettingsFieldWrite as FieldWrite,
} from "@/components/task-bots/bot-channels/use-bot-channels-form";
import { BotTriggersSection } from "@/components/task-bots/bot-triggers/bot-triggers-section";
import {
  useBotTriggers,
  type BotTriggersController,
} from "@/hooks/bot-triggers/use-bot-triggers";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import { connectorSettingsIntent } from "@/lib/settings-navigation";
import type { ConnectorSettingsIntent } from "@/stores/tabs/settings-open-intent-store";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { BotSkillsField } from "@/components/task-bots/bot-skills-field";
import { DeleteBotDialog } from "@/components/task-bots/delete-bot-dialog";
import { chatRow } from "@/components/task-bots/chat-rows";
import { MascotEditor } from "@/components/task-bots/mascot-editor";
import {
  closeBotSettings,
  settleUsageBotSettings,
  type PendingUsage,
  useBotSettingsDialogStore,
  type BotSettingsAnchorLease,
} from "@/components/task-bots/bot-settings-dialog-store";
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
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { useBotArchiveSupported } from "@/hooks/epic/use-chat-archive-support";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicSetChatAppearance } from "@/hooks/epic/use-epic-set-chat-appearance-mutation";
import { useEpicSetChatDescription } from "@/hooks/epic/use-epic-set-chat-description-mutation";
import { useBotDeleteOffer } from "@/hooks/epic/use-bot-delete-refusal";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useTaskSandboxHost } from "@/hooks/epic/use-task-sandbox-end";
import { useHostOwnerTeamId } from "@/hooks/sandboxes/use-on-team-sandbox";
import { connectorBotKeyOf } from "@/hooks/bot-connectors/connector-bot-key";
import {
  useHostSupportsMethod,
  useNegotiatedStreamMethodVersion,
} from "@/hooks/host/use-host-supports-method";
import { getNegotiatedStreamMethodVersion } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";

import { useEpicStore, useMaybeEpicStore } from "@/hooks/use-epic-store";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { taskChatRowOf } from "./task-panel/task-bots-model";
import { openBotWithDraft } from "./task-panel/task-panel-open";
import { botsForPane, classifiableChat } from "@/lib/bots-in-tasks";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import { epicMutationKeys } from "@/lib/query-keys";
import {
  MASCOT_DEFAULT_COLORS,
  chatMascot,
  chatMascotColor,
  drawsSameMascot,
  savedChatAppearance,
} from "@/lib/task-bots/mascot-mark";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";

/** Missing chats are conclusive only after the session has projected its
 * first list. A failed re-point may still be establishing a successor. */
function PendingUsageEditor({
  request,
  tabId,
}: {
  readonly request: PendingUsage;
  readonly tabId: string;
}): ReactNode {
  const presentation = use(EpicSessionPresentationContext);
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
  const { bot } = request;
  const status = useMaybeEpicStore((state) => {
    if (state.chatRecordListFailed) return "failed";
    if (!state.snapshotLoaded || !state.chatRecordListAuthoritative)
      return "pending";
    const chat = chatRow(state.chats.byId, bot.botChatId);
    return chat !== null &&
      chat.userId === bot.botOwnerKey &&
      chat.archivedAt === null
      ? "ready"
      : "failed";
  }, "pending");
  useEffect(() => {
    if (presentation?.kind === "establishing") return;
    if (presentation?.kind === "failed") {
      if (!presentation.successorPending && !presentation.retryAtCapacity)
        settleUsageBotSettings(request, null);
      return;
    }
    if (status !== "pending")
      settleUsageBotSettings(request, status === "ready" ? tabId : null);
  }, [request, tabId, status, presentation]);
  return null;
}

/**
 * The bot settings dialog for the task this surface shows. Mounted once per
 * task surface; it draws while `openBotSettings` names a bot of this task, or
 * Archive bot's or Delete bot's confirm alone while `openBotConfirm` does.
 */
export function BotSettingsDialogMount(props: {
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
    (target.usageTabId !== undefined && target.usageTabId !== viewTabId) ||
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
        opening={target.opening}
        opener={target.opener}
        anchor={target.anchor}
      />
    );
  }
  return (
    <BotSettingsDialog
      key={target.opening}
      botOwnerKey={target.botOwnerKey}
      initialTab={target.initialTab ?? "profile"}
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
  readonly initialTab: string;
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
  const unavailable = useEpicStore(
    (state) =>
      state.chatRecordListFailed ||
      (state.snapshotLoaded && state.chatRecordListAuthoritative),
  );
  const unavailableBot =
    props.botOwnerKey !== undefined &&
    (chat === null ? unavailable : props.botOwnerKey !== chat.userId);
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
  readonly initialTab: string;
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
  const [mascot, setMascot] = useState(() =>
    savedChatAppearance(chat.id, chat.appearance ?? null),
  );
  const formProps: BotSettingsFormProps = {
    initialTab: chat.userId === null ? "profile" : props.initialTab,
    mascot,
    setMascot,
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
    />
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
  readonly opening: number;
  readonly opener: HTMLElement | null;
  readonly anchor: BotSettingsAnchorLease;
}): ReactNode {
  const { epicId, botChatId, opening, anchor } = props;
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
  useEffect(() => {
    if (!eligible) closeSettingsOf(epicId, botChatId, opening);
  }, [eligible, epicId, botChatId, opening]);
  const completion = useRef<(() => void) | null>(null);
  const present = (): void => {
    if (completion.current === null) completion.current = anchor.present();
  };
  const completeFocusReturn = (): void => {
    completion.current?.();
    completion.current = null;
  };
  const close = (): void => {
    closeSettingsOf(epicId, botChatId, opening);
  };
  if (!eligible) return null;
  const onOpenChange = (open: boolean): void => {
    if (!open) close();
  };
  if (props.view === "delete") {
    return (
      <DeleteBotDialog
        epicId={epicId}
        bot={chat}
        returnFocusTo={props.opener}
        onPresent={present}
        onFocusReturnComplete={completeFocusReturn}
        onOpenChange={onOpenChange}
        onDeleted={close}
      />
    );
  }
  return (
    <ArchiveBotDialog
      epicId={epicId}
      bot={chat}
      hostId={hostId}
      returnFocusTo={props.opener}
      onPresent={present}
      onFocusReturnComplete={completeFocusReturn}
      onOpenChange={onOpenChange}
      onArchived={close}
    />
  );
}

/** One presented surface owns one independent hold through its focus return. */
function BotSettingsSurface(props: {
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
  if (props.sheet) {
    return (
      <Sheet open onOpenChange={onOpenChange}>
        <SheetContent
          ref={markPresented}
          onFocusReturnComplete={completeFocusReturn}
          returnFocusTo={props.opener}
          side="bottom"
          className="gap-0 pb-safe-bottom data-[side=bottom]:max-h-[calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)-1.75rem)]"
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
        onFocusReturnComplete={completeFocusReturn}
        returnFocusTo={props.opener}
        layout="padded"
        className="h-[min(30.5rem,calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)-2rem))] grid-rows-[auto_minmax(0,1fr)_auto] overflow-visible sm:max-w-xl"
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
 * footer stays one row: its four small buttons fit a phone's width.
 */
const SHEET_FORM_BOXES: FormBoxes = {
  header: "pe-8",
  fields: "-mx-4 flex min-h-0 flex-col gap-4 overflow-y-auto px-4",
  footer: "flex-row flex-wrap items-center justify-end",
};

/**
 * The bot's connector sections, each a form whose edits wait for this
 * dialog's Save: Save sends their writes with the dialog's own and stays off
 * while any of them blocks it.
 */
interface BotConnectorForms {
  readonly mentions: BotMentionsForm;
  readonly channels: BotChannelsForm;
  readonly triggers: BotTriggersController;
  /** The bot's sandbox was destroyed: only removing a connection still works. */
  readonly sandboxRemoved: boolean;
}

interface BotSettingsFormProps {
  readonly initialTab: string;
  readonly sheet: boolean;
  readonly opener: HTMLElement | null;
  readonly anchor: BotSettingsAnchorLease;
  readonly mascot: ChatAppearance;
  readonly setMascot: (next: ChatAppearance) => void;
  readonly epicId: string;
  readonly opening: number;
  readonly viewTabId: string;
  readonly chat: ChatProjection;
  readonly hostId: string;
  readonly boxes: FormBoxes;
  /** Null for a bot the server has no key for. */
  readonly connectors: BotConnectorForms | null;
}

function connectorWritesOf(
  connectors: BotConnectorForms | null,
): ReadonlyArray<FieldWrite> {
  if (connectors === null) return [];
  return [
    ...connectors.channels.writes,
    ...connectors.mentions.writes,
    ...connectors.triggers.writes.map((write) => ({
      ...write,
      phase: "trigger" as const,
    })),
  ];
}

/** The footer and the section hints share the same Save state. */
function isSaveBlocked(state: {
  readonly nameTaken: boolean;
  readonly saving: boolean;
  readonly connectors: BotConnectorForms | null;
}): boolean {
  return (
    state.saving ||
    state.nameTaken ||
    (state.connectors !== null &&
      (state.connectors.channels.saveBlocked ||
        state.connectors.mentions.saveBlocked ||
        state.connectors.triggers.saveBlocked))
  );
}

const ConnectorSettingsVisit = lazy(
  () => import("@/components/settings/environment/connector-settings-visit"),
);

interface EditorVisit {
  readonly intent: ConnectorSettingsIntent;
  readonly sheet: boolean;
  readonly reconnect: boolean;
  readonly onReturn: (connected: boolean) => void;
}

function useEditorVisit(props: BotSettingsFormProps) {
  const [visit, setVisit] = useState<EditorVisit | null>(null);
  const active = useRef<{
    readonly intent: ConnectorSettingsIntent;
    readonly onCancel: (() => void) | undefined;
  } | null>(null);
  useLayoutEffect(() => {
    return () => {
      const pending = active.current;
      active.current = null;
      pending?.onCancel?.();
    };
  }, []);
  const connect = (
    provider: ConnectorProviderId,
    success: () => void,
    options: BotChannelConnectOptions | undefined,
  ): void => {
    // A later Connect takes the place of the one still open.
    active.current?.onCancel?.();
    const intent = connectorSettingsIntent(provider, {
      kind: "bot",
      hostId: props.hostId,
      opening: props.opening,
    });
    const entry = { intent, onCancel: options?.onCancel };
    active.current = entry;
    setVisit({
      intent,
      sheet: props.sheet,
      reconnect: options?.reconnect === true,
      onReturn: (connected) => {
        if (active.current !== entry) return;
        active.current = null;
        setVisit(null);
        if (connected) success();
        else entry.onCancel?.();
      },
    });
  };
  // A breakpoint change must not tear down Settings' pending handoff.
  return { visit, connect, sheet: visit?.sheet ?? props.sheet };
}

function ConnectorSections(props: {
  readonly hostId: string;
  readonly onAsk: (() => void) | null | undefined;
  readonly tab: string;
  readonly renamed: boolean;
  readonly connectors: BotConnectorForms;
  readonly saving: boolean;
  readonly name: string;
  readonly visit: EditorVisit | null;
  readonly connect: (
    provider: ConnectorProviderId,
    success: () => void,
    options: BotChannelConnectOptions | undefined,
  ) => void;
}): ReactNode {
  const { channels, triggers, sandboxRemoved } = props.connectors;
  const { visit, connect } = props;
  const visitAllowed = !props.saving && (channels.canEdit || triggers.canEdit);
  useEffect(() => {
    if (visit !== null && !visitAllowed) visit.onReturn(false);
  }, [visit, visitAllowed]);
  return (
    <>
      <TabsContent value="channels" className="min-w-0">
        <BotChannelsSection
          hostId={props.hostId}
          mentions={props.connectors.mentions}
          profile={props.name}
          renamed={props.renamed}
          sandboxRemoved={sandboxRemoved}
          form={channels}
          disabled={props.saving}
          onConnect={connect}
        />
      </TabsContent>
      <TabsContent
        value="triggers"
        hidden={props.tab !== "triggers"}
        forceMount
        className="min-w-0 data-[state=inactive]:hidden"
      >
        <BotTriggersSection
          {...(props.onAsk === undefined ? {} : { onAsk: props.onAsk })}
          controller={{
            ...triggers,
            saving: triggers.saving || props.saving,
            canEdit: triggers.canEdit && !props.saving,
          }}
          bot={channels.bot}
          sandboxRemoved={sandboxRemoved}
          saveMode="none"
          projectOff={(binding) =>
            props.connectors.mentions.services.some(
              (service) =>
                service.provider === binding.provider &&
                isProjectOff(service, binding),
            )
          }
          onConnectors={(provider) =>
            connect(
              provider,
              () => triggers.setAdding({ provider, installKey: null }),
              undefined,
            )
          }
        />
      </TabsContent>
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
            reconnect={visit.reconnect}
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
  props: BotSettingsFormProps & { readonly bot: ConnectorBotKey },
): ReactNode {
  const { bot, ...formProps } = props;
  const canEdit = useCanWriteOwn(props.chat);
  const supportsLook = useHostSupportsMethod(
    props.hostId,
    "epic.setChatAppearance",
  );
  const appearance = supportsLook
    ? props.mascot
    : (props.chat.appearance ?? null);
  // Only the task's own record proves a destroyed sandbox: a host list that is
  // still loading, or that lost another kind of computer, reads the same.
  // Edits left from before can no longer be saved or corrected, and one of
  // them could hold back a removal, so the sections drop all but removals.
  const host = useTaskSandboxHost(props.epicId, props.chat.hostId);
  const sandboxRemoved = props.chat.ownedByViewer && host.kind === "ended";
  const mentions = useBotMentions(bot, canEdit, sandboxRemoved);
  const teamBot = useHostOwnerTeamId(props.chat.hostId) !== null;
  const channels = useBotChannelsForm({
    mentionRows: mentions.installed.length > 0,
    mentionOpen: mentions.active !== null,
    bot,
    botName: props.chat.title,
    teamBot,
    saved: {
      appearance,
      look: chatMascot(props.chat.id, appearance),
    },
    canEdit,
    removalsOnly: sandboxRemoved,
  });
  const triggers = useBotTriggers({
    bot,
    services: [],
    now: () => new Date().toISOString(),
    newId: () => crypto.randomUUID(),
    canEdit,
    removalsOnly: sandboxRemoved,
  });
  return (
    <BotSettingsForm
      {...formProps}
      connectors={{ channels, triggers, mentions, sandboxRemoved }}
    />
  );
}

function BotSettingsDeleteNote(props: {
  readonly epicId: string;
  readonly canEdit: boolean;
  readonly note: string | null;
  readonly id: string;
}): ReactNode {
  const assistantTask = useIsAssistantTask(props.epicId);
  if (assistantTask || !props.canEdit || props.note === null) return null;
  return (
    <p id={props.id} className="text-ui-xs text-muted-foreground">
      {props.note}
    </p>
  );
}

function BotSettingsFormFooter(props: {
  readonly canEdit: boolean;
  readonly boxes: FormBoxes;
  readonly epicId: string;
  readonly opening: number;
  readonly chat: ChatProjection;
  readonly hostId: string;
  readonly deleteRefused: boolean;
  readonly describedBy: string | undefined;
  readonly saveDisabled: boolean;
  readonly saving: boolean;
  readonly onSave: () => void;
}): ReactNode {
  if (props.canEdit) {
    return (
      <EditFooterActions
        epicId={props.epicId}
        opening={props.opening}
        chat={props.chat}
        hostId={props.hostId}
        deleteRefused={props.deleteRefused}
        describedBy={props.describedBy}
        saveDisabled={props.saveDisabled}
        saving={props.saving}
        onSave={props.onSave}
      />
    );
  }
  return (
    <Button type="button" variant="ghost" size="sm" onClick={closeBotSettings}>
      Close
    </Button>
  );
}

function supportsTriggerCards(line: SchemaVersion | null) {
  return (
    line?.major === 1 && line.minor >= CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR
  );
}

interface AskDraft {
  readonly canWriteOwn: boolean;
  readonly saveDisabled: boolean;
  readonly name: string;
  readonly description: string;
  readonly saved: boolean;
  readonly ready: boolean;
}
function useAskInChat(
  props: BotSettingsFormProps,
  take: (kind: "ask") => (() => void) | null,
  draft: AskDraft,
) {
  const { chat, epicId } = props;
  const handle = useMaybeOpenEpicHandle();
  const line = useNegotiatedStreamMethodVersion(props.hostId, "chat.subscribe");
  const supported = supportsTriggerCards(line);
  const canAsk = canAskInChat(props, {
    ...draft,
    ready: draft.ready && handle !== null && supported,
  });
  const mayAsk = useLiveFlag(canAsk);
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

// A generated look and picture sync can create automatic Save steps even
// when the person hasn't edited the profile.
function canAskInChat(
  { chat, mascot, connectors }: BotSettingsFormProps,
  draft: AskDraft,
) {
  const { canWriteOwn, saveDisabled, name, description, saved, ready } = draft;
  return (
    canWriteOwn &&
    !saveDisabled &&
    !chat.pendingMove &&
    ready &&
    saved &&
    name === chat.title &&
    description === (chat.description ?? "") &&
    drawsSameMascot(
      chat.id,
      savedChatAppearance(chat.id, chat.appearance ?? null),
      mascot,
    ) &&
    connectorWritesOf(connectors).length === 0
  );
}

/**
 * A bot with no saved look has its generated one saved along the way. That
 * waits on the bot's computer, so a removed sandbox must not let it hold back
 * the removal of a connection; a look the person changed is still sent.
 */
function lookNeedsSaving({
  chat,
  mascot,
  connectors,
}: BotSettingsFormProps): boolean {
  const stored = chat.appearance ?? null;
  if (stored === null && connectors?.sandboxRemoved !== true) return true;
  return !drawsSameMascot(
    chat.id,
    savedChatAppearance(chat.id, stored),
    mascot,
  );
}

function BotSettingsForm(props: BotSettingsFormProps): ReactNode {
  const { epicId, viewTabId, chat, hostId, connectors } = props;
  const appearance = chat.appearance ?? null;
  const canEditTask = isEditableRole(useEpicPermissionRole());
  const canWriteOwn = useCanWriteOwn(chat);
  const appearanceSupported = useHostSupportsMethod(
    hostId,
    "epic.setChatAppearance",
  );

  const descriptionSupported = useHostSupportsMethod(
    hostId,
    "epic.setChatDescription",
  );

  const [name, setName] = useState(chat.title);
  const [tab, setTab] = useState(props.initialTab);
  const { visit, connect, sheet } = useEditorVisit(props);
  const [description, setDescription] = useState(chat.description ?? "");
  const { mascot, setMascot } = props;

  const renameTab = useRenameCanvasTabCommit(epicId, viewTabId);
  const setAppearance = useEpicSetChatAppearance();
  const setDescriptionOnHost = useEpicSetChatDescription();
  // Answers the fields whose write did not land; the form stays open on them.
  const slot = useWriteSlot<"save" | "ask">();
  const maySave = useLiveFlag(canEditTask);
  const maySaveOwn = useLiveFlag(canWriteOwn);
  const saveFields = useMutation<ReadonlyArray<string>, Error, BotSettingsSave>(
    {
      mutationKey: epicMutationKeys.saveBotSettings(),
      mutationFn: async ({ writes, sendPicture }) => {
        if (!maySave() || (canWriteOwn && !maySaveOwn()))
          return writes.map((item) => item.field);
        const failed = await unsavedFields(writes, sendPicture);
        if (
          writes.some(
            (item) =>
              item.phase === "mention-name" ||
              item.phase === "mentions" ||
              item.field === NAME_FIELD,
          )
        )
          await connectors?.mentions.refreshNames();
        for (const item of writes) void item.reread?.();
        if (failed.includes("Mention name")) {
          connectors?.channels.setPanel(null);
          setTab("channels");
        }
        return failed;
      },
      onSuccess: (failed) => {
        if (failed.length === 0)
          closeSettingsOf(epicId, chat.id, props.opening);
      },
    },
  );
  const shownName = name.trim().length > 0 ? name.trim() : chat.title;
  const nameTaken = useNameTakenByOtherBot(chat, name);
  // Every field is locked while Save runs: Save sent what they held, and its
  // answer closes the form, which would drop an edit made meanwhile.
  const saving = slot.holder !== null;
  const saveDisabled = isSaveBlocked({ nameTaken, saving, connectors });
  const ownLocked = !canWriteOwn || saving;
  const unsaved = saveFields.data ?? [];
  const onAsk = useAskInChat(props, slot.take, {
    canWriteOwn,
    saveDisabled,
    name,
    description,
    saved: unsaved.length === 0,
    ready: visit === null,
  });
  const deleteOffer = useBotDeleteOffer(epicId, chat);
  const footerNoteId = useId();
  // Why Delete is off, in the form rather than on hover, so a keyboard, a
  // screen reader and a touch reach it too.
  const footerNote =
    deleteOffer.refusal === null ? null : `Delete bot: ${deleteOffer.refusal}`;

  const save = (): void => {
    if (saveDisabled || !canEditTask) return;
    const release = slot.take("save");
    if (release === null) return;
    const writes: FieldWrite[] = [];
    const trimmedName = name.trim();
    if (trimmedName.length > 0 && trimmedName !== chat.title) {
      writes.push({
        field: NAME_FIELD,
        write: () =>
          renameTab(
            {
              id: chat.id,
              instanceId: chat.id,
              type: "chat",
              name: chat.title,
              hostId,
            },
            trimmedName,
            null,
          ),
      });
    }
    const writesLook =
      canWriteOwn && appearanceSupported && lookNeedsSaving(props);
    if (writesLook) {
      writes.push({
        field: MASCOT_FIELD,
        write: async () =>
          (
            await setAppearance.mutateAsync({
              epicId,
              chatId: chat.id,
              hostId,
              appearance: mascot,
            })
          ).updated,
      });
    }
    const savedLook = writesLook ? mascot : appearance;
    const trimmedDescription = description.trim();
    if (
      canWriteOwn &&
      descriptionSupported &&
      trimmedDescription !== (chat.description ?? "")
    ) {
      writes.push({
        field: "Description",
        write: () =>
          setDescriptionOnHost
            .mutateAsync({
              epicId,
              chatId: chat.id,
              hostId,
              description:
                trimmedDescription.length === 0 ? null : trimmedDescription,
            })
            .then((answer) => answer.updated),
      });
    }
    writes.push(...connectorWritesOf(connectors));
    const submit = async () => {
      if (
        connectors?.mentions.names.editing &&
        !(await connectors.mentions.names.accept())
      ) {
        setTab("channels");
        return;
      }
      await saveFields.mutateAsync({
        writes,
        sendPicture: async () =>
          connectors?.channels.sendPicture({
            appearance: savedLook,
            look: chatMascot(chat.id, savedLook),
          }),
      });
    };
    void submit()
      .catch(() => undefined)
      .finally(release);
  };

  const form = (
    <>
      <DialogHeader className={props.boxes.header}>
        <DialogTitle className="flex min-w-0 items-center gap-2.5">
          <BotMascot
            chatId={chat.id}
            appearance={mascot}
            taskId={epicId}
            size="sm"
          />
          <span className="truncate">{shownName}</span>
          <span className="sr-only">settings</span>
        </DialogTitle>
      </DialogHeader>
      <Tabs
        value={tab}
        onValueChange={(next) => {
          if (connectors) connectors.mentions.leave(() => setTab(next));
          else setTab(next);
        }}
        className="min-h-0 min-w-0"
      >
        {connectors !== null ? (
          <TabsList
            data-check-mention=""
            variant="line"
            className="w-full"
            aria-label="Edit bot"
          >
            <TabsTrigger value="profile">Profile</TabsTrigger>
            <TabsTrigger value="channels">Channels</TabsTrigger>
            <TabsTrigger value="triggers">Triggers</TabsTrigger>
          </TabsList>
        ) : null}
        <div className={props.boxes.fields}>
          <TabsContent value="profile" className="min-w-0">
            <div className="flex min-w-0 flex-col gap-4">
              <NameField
                name={name}
                taken={nameTaken}
                unsaved={unsaved.includes(NAME_FIELD)}
                disabled={!canEditTask || saving}
                onChange={setName}
              />
              <DescriptionField
                description={description}
                disabled={ownLocked || !descriptionSupported}
                onChange={setDescription}
              />
              <MascotField
                taskId={epicId}
                chatId={chat.id}
                mascot={mascot}
                disabled={ownLocked || !appearanceSupported}
                onChange={setMascot}
              />
              <BotPrivacyField
                epicId={epicId}
                chat={chat}
                canEditTask={canEditTask}
              />
              <BotSkillsField
                taskId={epicId}
                chatId={chat.id}
                hostId={chat.hostId}
              />
            </div>
          </TabsContent>
          {connectors !== null ? (
            <ConnectorSections
              hostId={hostId}
              onAsk={onAsk}
              tab={tab}
              name={shownName}
              renamed={shownName !== chat.title}
              connectors={connectors}
              saving={saving}
              visit={visit}
              connect={connect}
            />
          ) : null}
          <UnsavedNotice
            fields={unsaved.filter((field) => field !== NAME_FIELD)}
            channels={connectors?.channels ?? null}
          />
          <BotSettingsDeleteNote
            epicId={epicId}
            canEdit={canEditTask}
            note={footerNote}
            id={footerNoteId}
          />
        </div>
      </Tabs>
      <DialogFooter className={props.boxes.footer}>
        <BotSettingsFormFooter
          canEdit={canEditTask}
          boxes={props.boxes}
          epicId={epicId}
          opening={props.opening}
          chat={chat}
          hostId={hostId}
          deleteRefused={deleteOffer.refusal !== null}
          describedBy={footerNote === null ? undefined : footerNoteId}
          saveDisabled={saveDisabled}
          saving={saving}
          onSave={save}
        />
      </DialogFooter>
    </>
  );
  return (
    <BotSettingsSurface
      key={sheet ? "sheet" : "dialog"}
      sheet={sheet}
      opener={props.opener}
      anchor={props.anchor}
      form={form}
      onClose={() => {
        if (connectors?.mentions.active) {
          connectors.mentions.leave(() => {});
          return;
        }
        closeSettingsOf(props.epicId, chat.id, props.opening);
      }}
    />
  );
}

/**
 * Archive bot, Delete bot, Cancel and Save; Archive and Delete open their
 * confirms. The assistant task never loses its bot, so it offers no Delete.
 */
function EditFooterActions(props: {
  readonly epicId: string;
  readonly opening: number;
  readonly chat: ChatProjection;
  readonly hostId: string;
  readonly deleteRefused: boolean;
  /** The note saying why Delete is off, when one is shown. */
  readonly describedBy: string | undefined;
  readonly saveDisabled: boolean;
  readonly saving: boolean;
  readonly onSave: () => void;
}): ReactNode {
  const { epicId, chat, hostId, saving } = props;
  const assistantTask = useIsAssistantTask(epicId);
  // Each confirm keeps the button that opened it, pressed with focus or not.
  const [archiveOpener, setArchiveOpener] = useState<HTMLElement | null>(null);
  const [deleteOpener, setDeleteOpener] = useState<HTMLElement | null>(null);
  return (
    <>
      {deleteOpener === null ? null : (
        <DeleteBotDialog
          epicId={epicId}
          bot={chat}
          returnFocusTo={deleteOpener}
          onFocusReturnComplete={undefined}
          onPresent={undefined}
          onOpenChange={(open) => {
            if (!open) setDeleteOpener(null);
          }}
          onDeleted={() => closeSettingsOf(epicId, chat.id, props.opening)}
        />
      )}
      {archiveOpener === null ? null : (
        <ArchiveBotDialog
          epicId={epicId}
          bot={chat}
          hostId={hostId}
          returnFocusTo={archiveOpener}
          onFocusReturnComplete={undefined}
          onPresent={undefined}
          onOpenChange={(open) => {
            if (!open) setArchiveOpener(null);
          }}
          onArchived={() => closeSettingsOf(epicId, chat.id, props.opening)}
        />
      )}
      <div className="mr-auto flex items-center gap-2">
        {/* The assistant task never loses its bot. */}
        {assistantTask ? null : (
          <>
            <ArchiveBotButton
              hostId={hostId}
              disabled={saving}
              onArchive={setArchiveOpener}
            />
            <Button
              type="button"
              variant="destructive-ghost"
              size="sm"
              aria-describedby={props.describedBy}
              disabled={props.deleteRefused || saving}
              onClick={(event) => setDeleteOpener(event.currentTarget)}
            >
              Delete bot
            </Button>
          </>
        )}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={saving}
        onClick={closeBotSettings}
      >
        Cancel
      </Button>
      <Button
        type="button"
        size="sm"
        disabled={props.saveDisabled}
        data-check-mention=""
        onClick={props.onSave}
      >
        Save
        {saving ? (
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

/**
 * The bot's name; a name another bot of the task has is refused here, and a
 * rename the last Save could not land is said here, over the typed name.
 */
function NameField(props: {
  readonly name: string;
  readonly taken: boolean;
  readonly unsaved: boolean;
  readonly disabled: boolean;
  readonly onChange: (name: string) => void;
}): ReactNode {
  const inputId = useId();
  const errorId = useId();
  let error: string | null = null;
  if (props.taken) {
    error = `Another bot in this task is called ${props.name.trim()}. Pick a different name.`;
  } else if (props.unsaved) {
    error = "Couldn't rename it. Save again to retry.";
  }
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={inputId}>Name</Label>
      <Input
        id={inputId}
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

/** The length from which the description field shows its count. */
const DESCRIPTION_COUNT_FROM = 400;

/** The fields the last Save could not write, while the form keeps them. */
function UnsavedNotice(props: {
  readonly fields: ReadonlyArray<string>;
  readonly channels: BotChannelsForm | null;
}): ReactNode {
  const { fields, channels } = props;
  const notices: string[] = [];
  const handleNotice = channels?.handleUnsavedNotice ?? null;
  if (handleNotice !== null && fields.includes(HANDLE_FIELD)) {
    notices.push(handleNotice);
  }
  // A disabled Slack row already directs the person to Connect. Only
  // offer to retry a rename that the next Save can actually send.
  const retry = fields.filter(
    (field) =>
      field !== HANDLE_FIELD ||
      channels?.writes.some((write) => write.field === HANDLE_FIELD),
  );
  if (retry.length > 0) {
    notices.push(`Couldn't save ${retry.join(", ")}. Save again to retry.`);
  }
  return notices.map((notice) => (
    <p key={notice} className="text-ui-xs text-destructive">
      {notice}
    </p>
  ));
}

/** A completed write may close only the dialog opening that sent it. */
function closeSettingsOf(
  taskId: string,
  botChatId: string,
  opening: number,
): void {
  const target = useBotSettingsDialogStore.getState().target;
  if (
    target === null ||
    target.taskId !== taskId ||
    target.botChatId !== botChatId ||
    target.opening !== opening
  )
    return;
  closeBotSettings();
}

/** The rename's entry among a Save's fields. */
const NAME_FIELD = "Name";
const MASCOT_FIELD = "Mascot";

/** What one press of Save sends. */
interface BotSettingsSave {
  readonly writes: ReadonlyArray<FieldWrite>;
  /** The bot's picture on Slack. No field of the form, so it fails none. */
  readonly sendPicture: () => Promise<void>;
}

/** Includes dependent fields skipped when a prerequisite did not land. */
async function unsavedFields(
  writes: ReadonlyArray<FieldWrite>,
  sendPicture: () => Promise<void>,
): Promise<ReadonlyArray<string>> {
  // Trigger writes need a settled binding list. An audience failure can
  // refresh it, and each install refreshes all the connector reads.
  const failed = new Set<string>();
  let allowActivation = true;
  for (const phase of [
    "trigger",
    "restriction",
    "mention-name",
    "mentions",
    undefined,
    "install",
  ] as const) {
    if (failed.has("Mention name")) {
      for (const item of writes)
        if (item.phase === phase) failed.add(item.field);
      continue;
    }
    // After every other write: the audience's moves the version the picture
    // is sent against. A look the host does not hold is not sent.
    if (phase === "install" && !failed.has(MASCOT_FIELD)) await sendPicture();
    const fields = writes.filter((item) => item.phase === phase);
    if (fields.length === 0) continue;
    const skipInstall = phase === "install" && failed.has(MASCOT_FIELD);
    const results = await Promise.allSettled(
      fields.map((item) =>
        skipInstall || (item.activatesDestination && !allowActivation)
          ? Promise.resolve(false)
          : item.write(),
      ),
    );
    results.forEach((result, index) => {
      if (result.status === "fulfilled" && result.value) return;
      failed.add(fields[index].field);
      if (phase === "restriction") allowActivation = false;
    });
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

function ArchiveBotButton(props: {
  readonly hostId: string;
  readonly disabled: boolean;
  /** Called with the button, which the confirmation returns focus to. */
  readonly onArchive: (opener: HTMLElement) => void;
}): ReactNode {
  const supported = useBotArchiveSupported(props.hostId);
  return (
    <Button
      type="button"
      variant="destructive-ghost"
      size="sm"
      disabled={!supported || props.disabled}
      onClick={(event) => props.onArchive(event.currentTarget)}
    >
      Archive bot
    </Button>
  );
}
