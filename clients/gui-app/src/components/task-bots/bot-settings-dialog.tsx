import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useMutation } from "@tanstack/react-query";
import { Laptop } from "lucide-react";
import { useStore } from "zustand";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { CHAT_MEMORY_MAX_BYTES } from "@traycer/protocol/host/epic/chat-memory";
import { ArchiveBotDialog } from "@/components/task-bots/archive-bot-dialog";
import { BotChannelsSection } from "@/components/task-bots/bot-channels/bot-channels-section";
import {
  useBotChannelsForm,
  type BotChannelsForm,
} from "@/components/task-bots/bot-channels/use-bot-channels-form";
import { BotTriggersSection } from "@/components/task-bots/bot-triggers/bot-triggers-section";
import {
  useBotTriggers,
  type BotTriggersController,
} from "@/hooks/bot-triggers/use-bot-triggers";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { chatRow } from "@/components/task-bots/chat-rows";
import { MascotEditor } from "@/components/task-bots/mascot-editor";
import {
  closeBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { useRenameCanvasTabCommit } from "@/components/epic-canvas/canvas/use-rename-canvas-tab";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { chatMaxModeContextForToolbar } from "@/components/home/data/model-max-mode";
import { useComposerToolbarStore } from "@/components/home/hooks/use-composer-toolbar-store";
import { HarnessModelPicker } from "@/components/home/pickers/harness-model-picker";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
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
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { connectorBotKeyOf } from "@/hooks/bot-connectors/connector-bot-key";
import { useChatRunSettings } from "@/hooks/chats/use-chat-run-settings-query";
import { SET_CHAT_ARCHIVED_METHOD } from "@/hooks/epic/use-chat-archive-support";
import { useEpicChatMemory } from "@/hooks/epic/use-epic-chat-memory-query";
import { useEpicUpdateChatRunSettings } from "@/hooks/epic/use-epic-chat-mutations";
import { useRecordWriteServingHostId } from "@/hooks/epic/use-epic-record-mutation-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicSetChatAppearance } from "@/hooks/epic/use-epic-set-chat-appearance-mutation";
import { useEpicSetChatMemory } from "@/hooks/epic/use-epic-set-chat-memory-mutation";
import {
  useHostClientForHostId,
  useHostDirectoryEntryForHostId,
} from "@/hooks/host/use-host-client-for-host-id";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  botsForPane,
  censusOf,
  classifiableChat,
  taskArtifactIds,
} from "@/lib/bots-in-tasks";
import { persistChatRunSettings } from "@/lib/chats/chat-run-settings-write-queue";
import { authoritativeOrFallbackSeedSource } from "@/lib/composer/composer-seed-source";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import type { HostRpcRegistry } from "@/lib/host";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { epicMutationKeys } from "@/lib/query-keys";
import {
  MASCOT_DEFAULT_COLORS,
  chatMascot,
  chatMascotColor,
  drawsSameMascot,
  savedChatAppearance,
} from "@/lib/task-bots/mascot-mark";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * The bot settings dialog for the task this surface shows. Mounted once per
 * task surface; it draws while `openBotSettings` names a bot of this task.
 */
export function BotSettingsDialogMount(props: {
  readonly epicId: string;
}): ReactNode {
  const target = useBotSettingsDialogStore((state) => state.target);
  const viewTabId = useEpicViewTabId();
  const handle = useMaybeOpenEpicHandle();
  if (
    target === null ||
    target.taskId !== props.epicId ||
    viewTabId === null ||
    handle === null
  ) {
    return null;
  }
  return (
    <BotSettingsDialog
      epicId={props.epicId}
      viewTabId={viewTabId}
      botChatId={target.botChatId}
      opening={target.opening}
    />
  );
}

function BotSettingsDialog(props: {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly botChatId: string;
  readonly opening: number;
}): ReactNode {
  const { viewTabId, opening } = props;
  const sessionHostId = useEpicSessionHostId();
  const sheet = useIsMobileViewport();
  const chat = useEpicStore((state) =>
    chatRow(state.chats.byId, props.botChatId),
  );
  if (chat === null) return null;
  const hostId = chat.hostId ?? sessionHostId;
  if (hostId === null) return null;
  const onOpenChange = (open: boolean) => {
    if (!open) closeBotSettings();
  };
  const formProps: BotSettingsFormProps = {
    epicId: props.epicId,
    viewTabId,
    chat,
    hostId,
    boxes: sheet ? SHEET_FORM_BOXES : DIALOG_FORM_BOXES,
    connectors: null,
  };
  // A bot whose record names no owner has no key the server knows it by, so
  // it has no connector settings to draw.
  const bot = connectorBotKeyOf(props.epicId, chat);
  // Every host read and write here goes to the host that owns the chat. Each
  // opening draws a fresh form, so an earlier opening's Archive confirm, Save
  // state or Save failure never reaches this one.
  const form = (
    <TabHostContext.Provider value={hostId}>
      {bot === null ? (
        <BotSettingsForm key={opening} {...formProps} />
      ) : (
        <BotSettingsFormWithConnectors key={opening} {...formProps} bot={bot} />
      )}
    </TabHostContext.Provider>
  );
  if (sheet) {
    return (
      <Sheet open onOpenChange={onOpenChange}>
        <SheetContent
          side="bottom"
          className="gap-0 pb-safe-bottom data-[side=bottom]:max-h-[calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)-1.75rem)]"
          aria-describedby={undefined}
        >
          {/* The dialog's padded box, so its header and footer band read the same. */}
          <div className="flex min-h-0 flex-col gap-4 p-4">{form}</div>
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        layout="padded"
        className="sm:max-w-130"
        aria-describedby={undefined}
      >
        {form}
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
  fields: "flex flex-col gap-4",
  footer: undefined,
};

/**
 * In the phone's sheet the heading clears the sheet's close, the fields scroll
 * between the heading and the footer so the footer stays in reach, and the
 * footer stays one row: its three small buttons fit a phone's width.
 */
const SHEET_FORM_BOXES: FormBoxes = {
  header: "pe-8",
  fields: "-mx-4 flex min-h-0 flex-col gap-4 overflow-y-auto px-4",
  footer: "flex-row items-center justify-end",
};

/**
 * The bot's connector sections, each a form whose edits wait for this
 * dialog's Save: Save sends their writes with the dialog's own and stays off
 * while any of them blocks it.
 */
interface BotConnectorForms {
  readonly channels: BotChannelsForm;
  readonly triggers: BotTriggersController;
}

interface BotSettingsFormProps {
  readonly epicId: string;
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
  return [...connectors.channels.writes, ...connectors.triggers.writes];
}

/** Save is off while a field holds what it cannot send. */
function isSaveBlocked(state: {
  readonly nameTaken: boolean;
  readonly memoryOverBy: number;
  readonly runsOnPickPending: boolean;
  readonly connectors: BotConnectorForms | null;
}): boolean {
  return (
    state.nameTaken ||
    state.memoryOverBy > 0 ||
    state.runsOnPickPending ||
    (state.connectors !== null &&
      (state.connectors.channels.saveBlocked ||
        state.connectors.triggers.saveBlocked))
  );
}

function ConnectorSections(props: {
  readonly connectors: BotConnectorForms | null;
  readonly saving: boolean;
}): ReactNode {
  if (props.connectors === null) return null;
  const { channels, triggers } = props.connectors;
  const showTriggers = triggers.services.length > 0 || triggers.loadFailed;
  return (
    <>
      <BotChannelsSection form={channels} disabled={props.saving} />
      {showTriggers ? (
        <BotTriggersSection
          controller={{
            ...triggers,
            saving: triggers.saving || props.saving,
            canEdit: triggers.canEdit && !props.saving,
          }}
          bot={channels.bot}
          showSave={false}
          onConnectors={() => {
            navigateToSettingsSection("mcp-servers");
          }}
        />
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
  const channels = useBotChannelsForm({
    bot,
    botName: props.chat.title,
    saved: {
      appearance: props.chat.appearance ?? null,
      look: chatMascot(props.chat.id, props.chat.appearance ?? null),
    },
    canEdit,
  });
  const triggers = useBotTriggers({
    bot,
    environmentKind: null,
    services: [],
    now: () => new Date().toISOString(),
    newId: () => crypto.randomUUID(),
    canEdit,
  });
  return <BotSettingsForm {...formProps} connectors={{ channels, triggers }} />;
}

function BotSettingsForm(props: BotSettingsFormProps): ReactNode {
  const { epicId, viewTabId, chat, hostId, connectors } = props;
  const appearance = chat.appearance ?? null;
  const ownsChat = chat.ownedByViewer;
  const canEditTask = isEditableRole(useEpicPermissionRole());
  const canWriteOwn = useCanWriteOwn(chat);
  const ownerClient = useTabHostClient();
  const appearanceSupported = useHostSupportsMethod(
    hostId,
    "epic.setChatAppearance",
  );
  const memorySupported = useHostSupportsMethod(hostId, "epic.setChatMemory");
  const runSettingsSupported = useHostSupportsMethod(
    hostId,
    "epic.updateChatRunSettings",
  );

  const [name, setName] = useState(chat.title);
  const [mascot, setMascot] = useState(() =>
    savedChatAppearance(chat.id, appearance),
  );
  const memoryQuery = useEpicChatMemory({
    client: ownerClient,
    epicId,
    chatId: chat.id,
    enabled: ownsChat && memorySupported,
  });
  const memory = useMemoryDraft(memoryQuery.data?.memory);
  const writesLook =
    canWriteOwn &&
    appearanceSupported &&
    (appearance === null || !drawsSameMascot(chat.id, appearance, mascot));
  const [runSettings, setRunSettings] = useState<ChatRunSettings | null>(null);
  const [runsOnPickPending, setRunsOnPickPending] = useState(false);

  const renameTab = useRenameCanvasTabCommit(epicId, viewTabId);
  const setAppearance = useEpicSetChatAppearance();
  const setMemory = useEpicSetChatMemory();
  const updateRunSettings = useEpicUpdateChatRunSettings();
  // Answers the fields whose write did not land; the form stays open on them.
  const saveFields = useMutation<
    ReadonlyArray<string>,
    Error,
    ReadonlyArray<FieldWrite>
  >({
    mutationKey: epicMutationKeys.saveBotSettings(),
    mutationFn: unsavedFields,
  });
  const shownName = name.trim().length > 0 ? name.trim() : chat.title;
  const nameTaken = useNameTakenByOtherBot(chat, name);
  // Every field is locked while Save runs: Save sent what they held, and its
  // answer closes the form, which would drop an edit made meanwhile.
  const saving = saveFields.isPending;
  const ownLocked = !canWriteOwn || saving;
  const unsaved = saveFields.data ?? [];

  const save = (): void => {
    const writes: FieldWrite[] = [];
    const trimmedName = name.trim();
    if (canEditTask && trimmedName.length > 0 && trimmedName !== chat.title) {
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
          ),
      });
    }
    const mascotField = mascotFieldOf({
      connectors: canWriteOwn ? connectors : null,
      saved: writesLook ? mascot : appearance,
      chatId: chat.id,
      writeLook: writesLook
        ? async () =>
            (
              await setAppearance.mutateAsync({
                epicId,
                chatId: chat.id,
                hostId,
                appearance: mascot,
              })
            ).updated
        : null,
    });
    if (mascotField !== null) writes.push(mascotField);
    const trimmedMemory = memory.text.trim();
    if (
      canWriteOwn &&
      memorySupported &&
      memoryQuery.isSuccess &&
      memory.edited &&
      trimmedMemory !== memory.saved.trim()
    ) {
      writes.push({
        field: "Memory",
        write: () =>
          setMemory
            .mutateAsync({
              epicId,
              chatId: chat.id,
              hostId,
              memory: trimmedMemory.length === 0 ? null : trimmedMemory,
            })
            .then((answer) => answer.updated),
      });
    }
    if (canWriteOwn && runSettingsSupported && runSettings !== null) {
      writes.push({
        field: "Runs on",
        write: () =>
          persistChatRunSettings(updateRunSettings.mutateAsync, {
            epicId,
            chatId: chat.id,
            settings: runSettings,
          }).then((answer) => answer.updated),
      });
    }
    writes.push(...connectorWritesOf(connectors));
    const opening = openingOf(chat.id);
    saveFields.mutate(writes, {
      onSuccess: (failed) => {
        if (failed.length === 0 && opening !== null) {
          closeSettingsOf(chat.id, opening);
        }
      },
    });
  };

  return (
    <>
      <DialogHeader className={props.boxes.header}>
        <DialogTitle className="flex min-w-0 items-center gap-2.5">
          <BotMascot chatId={chat.id} appearance={mascot} size="sm" />
          <span className="truncate">{shownName}</span>
          <span className="sr-only">settings</span>
        </DialogTitle>
      </DialogHeader>
      <div className={props.boxes.fields}>
        <NameField
          name={name}
          taken={nameTaken}
          unsaved={unsaved.includes(NAME_FIELD)}
          disabled={!canEditTask || saving}
          onChange={setName}
        />
        <MascotField
          chatId={chat.id}
          mascot={mascot}
          disabled={ownLocked || !appearanceSupported}
          onChange={setMascot}
        />
        <MemoryField
          hostId={hostId}
          memory={memory}
          botName={shownName}
          disabled={ownLocked || !memorySupported}
          read={memoryQuery}
        />
        <RunsOnField
          epicId={epicId}
          chat={chat}
          hostId={hostId}
          disabled={ownLocked || !runSettingsSupported}
          onChange={setRunSettings}
          onPickPendingChange={setRunsOnPickPending}
        />
        <ConnectorSections connectors={connectors} saving={saving} />
        <UnsavedNotice
          fields={unsaved.filter((field) => field !== NAME_FIELD)}
        />
      </div>
      <DialogFooter className={props.boxes.footer}>
        {canEditTask ? (
          <EditFooterActions
            epicId={epicId}
            chat={chat}
            hostId={hostId}
            saveDisabled={isSaveBlocked({
              nameTaken,
              memoryOverBy: memory.overBy,
              runsOnPickPending,
              connectors,
            })}
            saving={saving}
            onSave={save}
          />
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={closeBotSettings}
          >
            Close
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

/** Archive bot, Cancel and Save; Archive bot opens its confirm. */
function EditFooterActions(props: {
  readonly epicId: string;
  readonly chat: ChatProjection;
  readonly hostId: string;
  readonly saveDisabled: boolean;
  readonly saving: boolean;
  readonly onSave: () => void;
}): ReactNode {
  const { epicId, chat, hostId, saving } = props;
  const [confirmingArchive, setConfirmingArchive] = useState(false);
  // The opening Archive was pressed on; its answer closes only that opening.
  const archiveOpening = useRef<number | null>(null);
  const last = useTaskBots().length < 2;
  return (
    <>
      {confirmingArchive ? (
        <ArchiveBotDialog
          epicId={epicId}
          bot={chat}
          hostId={hostId}
          last={last}
          onOpenChange={setConfirmingArchive}
          onArchived={() => {
            const opening = archiveOpening.current;
            if (opening !== null) closeSettingsOf(chat.id, opening);
          }}
        />
      ) : null}
      <ArchiveBotButton
        hostId={hostId}
        disabled={saving}
        onArchive={() => {
          archiveOpening.current = openingOf(chat.id);
          setConfirmingArchive(true);
        }}
      />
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
        disabled={props.saveDisabled || saving}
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

/** The Memory text the form holds: the saved text until the person types. */
interface MemoryDraft {
  readonly text: string;
  readonly saved: string;
  readonly edited: boolean;
  /** Bytes past the host's cap; zero or less when it fits. */
  readonly overBy: number;
  readonly edit: (text: string) => void;
}

function useMemoryDraft(saved: string | null | undefined): MemoryDraft {
  const [draft, setDraft] = useState<string | null>(null);
  const savedText = saved ?? "";
  const text = draft ?? savedText;
  return {
    text,
    saved: savedText,
    edited: draft !== null,
    overBy:
      new TextEncoder().encode(text.trim()).length - CHAT_MEMORY_MAX_BYTES,
    edit: setDraft,
  };
}

/**
 * Memory, six lines at rest and growing with what it holds. It stays locked
 * until its read answers, and says the host's cap before Save would.
 */
function MemoryField(props: {
  /** The host the memory is read from. */
  readonly hostId: string;
  readonly memory: MemoryDraft;
  readonly botName: string;
  readonly disabled: boolean;
  readonly read: {
    readonly isSuccess: boolean;
    readonly isError: boolean;
    readonly isFetching: boolean;
    readonly refetch: () => Promise<unknown>;
  };
}): ReactNode {
  const { memory, read } = props;
  const fieldId = useId();
  const limitId = useId();
  const tooLong = memory.overBy > 0;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={fieldId}>Memory</Label>
      <Textarea
        id={fieldId}
        className="max-h-64 min-h-[calc(6lh+1rem)]"
        value={memory.text}
        aria-invalid={tooLong}
        aria-describedby={tooLong ? limitId : undefined}
        disabled={props.disabled || !read.isSuccess}
        onChange={(event) => memory.edit(event.target.value)}
      />
      {tooLong ? (
        <p id={limitId} className="text-ui-xs text-destructive">
          {`Memory holds up to ${byteSize(CHAT_MEMORY_MAX_BYTES)}. This is ${byteSize(memory.overBy)} over.`}
        </p>
      ) : null}
      {read.isError ? (
        <MemoryLoadError
          fetching={read.isFetching}
          onRetry={() => {
            redialHostForRetry(props.hostId);
            void read.refetch();
          }}
        />
      ) : null}
      <FieldCaption>
        {`What ${props.botName} knows and has learned. It uses this in every thread, and you can edit it.`}
      </FieldCaption>
    </div>
  );
}

/** The fields the last Save could not write, while the form keeps them. */
function UnsavedNotice(props: {
  readonly fields: ReadonlyArray<string> | undefined;
}): ReactNode {
  if (props.fields === undefined || props.fields.length === 0) return null;
  return (
    <p className="text-ui-xs text-destructive">
      {`Couldn't save ${props.fields.join(", ")}. Save again to retry.`}
    </p>
  );
}

/** Memory's read failed: the field stays locked until a read answers. */
function MemoryLoadError(props: {
  readonly fetching: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  return (
    <div className="flex items-center gap-2">
      <span className="text-ui-xs text-destructive">Couldn't load Memory.</span>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        disabled={props.fetching}
        onClick={props.onRetry}
      >
        Retry
        {props.fetching ? (
          <AgentSpinningDots
            className="ml-1"
            testId={undefined}
            variant={undefined}
          />
        ) : null}
      </Button>
    </div>
  );
}

/**
 * Closes the dialog for a write that answered after it, when it still shows
 * the same bot and the opening that write was pressed on.
 */
function closeSettingsOf(botChatId: string, opening: number): void {
  const target = useBotSettingsDialogStore.getState().target;
  if (target === null) return;
  if (target.botChatId !== botChatId || target.opening !== opening) return;
  closeBotSettings();
}

/** The opening on screen for this bot, read when a write is started. */
function openingOf(botChatId: string): number | null {
  const target = useBotSettingsDialogStore.getState().target;
  if (target === null || target.botChatId !== botChatId) return null;
  return target.opening;
}

/** The rename's entry among a Save's fields. */
const NAME_FIELD = "Name";
const MASCOT_FIELD = "Mascot";

/** A byte count as the Memory limit says it. */
function byteSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} ${bytes === 1 ? "byte" : "bytes"}`;
  const kilobytes = bytes / 1024;
  return `${Number.isInteger(kilobytes) ? String(kilobytes) : kilobytes.toFixed(1)} KB`;
}

/** One field's write on Save; answers whether the host applied it. */
interface FieldWrite {
  readonly field: string;
  readonly write: () => Promise<boolean>;
}

/**
 * The Mascot field of a Save: the look, when it changed, and the bot's
 * picture. The look saved on the host is what the bot is, so it is written
 * first; only once the host applied it does the picture step run for the
 * look the host now holds (`saved`), sending its picture when the stored one
 * does not show it. Every Save runs that step while the bot is live on a
 * chat platform, so a picture that did not land is sent by the next Save,
 * with nothing undone or sent on its own. Null when the Save has neither.
 */
function mascotFieldOf(args: {
  readonly connectors: BotConnectorForms | null;
  readonly saved: ChatAppearance | null;
  readonly chatId: string;
  readonly writeLook: (() => Promise<boolean>) | null;
}): FieldWrite | null {
  const picture =
    args.connectors === null
      ? null
      : args.connectors.channels.pictureStep({
          appearance: args.saved,
          look: chatMascot(args.chatId, args.saved),
        });
  const { writeLook } = args;
  if (writeLook === null && picture === null) return null;
  return {
    field: MASCOT_FIELD,
    write: async () => {
      if (writeLook !== null && !(await writeLook())) return false;
      return picture === null || picture();
    },
  };
}

/** Runs every write and answers the fields that did not land. */
async function unsavedFields(
  writes: ReadonlyArray<FieldWrite>,
): Promise<ReadonlyArray<string>> {
  const results = await Promise.allSettled(writes.map(({ write }) => write()));
  return writes
    .filter((_write, index) => {
      const result = results[index];
      return result.status === "rejected" || !result.value;
    })
    .map(({ field }) => field);
}

function FieldCaption(props: { readonly children: ReactNode }): ReactNode {
  return <p className="text-ui-xs text-muted-foreground">{props.children}</p>;
}

/**
 * The mascot as it stands, a row of it in each default colour (its colour
 * pressed), and "Customize" for every part and colour.
 */
function MascotField(props: {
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
        <BotMascot chatId={props.chatId} appearance={props.mascot} size="lg" />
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
                size="sm"
              />
            </Button>
          ))}
        </div>
        <MascotEditor
          chatId={props.chatId}
          mascot={props.mascot}
          disabled={props.disabled}
          onChange={props.onChange}
        />
      </div>
    </div>
  );
}

/**
 * What the chat runs on: its model, picked in the composer's own picker and
 * saved on Save for the chat's next turn, and the computer it is bound to
 * for life, which is shown and not offered. The picker waits for the chat's
 * saved tuple, so what it shows is what a pick starts from.
 */
function RunsOnField(props: {
  readonly epicId: string;
  readonly chat: ChatProjection;
  readonly hostId: string;
  readonly disabled: boolean;
  readonly onChange: (settings: ChatRunSettings) => void;
  readonly onPickPendingChange: (pending: boolean) => void;
}): ReactNode {
  const { epicId, chat, hostId } = props;
  const client = useHostClientForHostId(hostId);
  const saved = useChatRunSettings({
    client,
    epicId,
    chatId: chat.id,
    enabled: true,
  });
  const computer = useHostDirectoryEntryForHostId(hostId)?.label ?? "";
  const labelId = useId();
  let picker: ReactNode = null;
  if (saved.isSuccess || saved.isError) {
    picker = (
      <RunsOnPicker
        client={client}
        hostId={hostId}
        seed={saved.data?.settings ?? chat.settings}
        disabled={props.disabled}
        onChange={props.onChange}
        onPickPendingChange={props.onPickPendingChange}
      />
    );
  } else if (saved.fetchStatus !== "idle") {
    picker = (
      <AgentSpinningDots
        className={undefined}
        testId={undefined}
        variant={undefined}
      />
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <span id={labelId} className="text-ui-sm font-medium text-foreground">
        Runs on
      </span>
      <div
        role="group"
        aria-labelledby={labelId}
        className="flex flex-wrap items-center gap-2"
      >
        {picker}
        <Badge variant="outline">
          <Laptop data-icon="inline-start" />
          {computer.length > 0 ? computer : "Its computer"}
        </Badge>
      </div>
    </div>
  );
}

/**
 * The model picker over one toolbar store, seeded once from the chat's
 * saved tuple: a later read does not reseed it under the person's pick.
 */
function RunsOnPicker(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string;
  readonly seed: ChatRunSettings | null;
  readonly disabled: boolean;
  readonly onChange: (settings: ChatRunSettings) => void;
  readonly onPickPendingChange: (pending: boolean) => void;
}): ReactNode {
  const { client, hostId, onPickPendingChange } = props;
  const [seed] = useState(props.seed);
  const toolbarStore = useComposerToolbarStore(
    null,
    authoritativeOrFallbackSeedSource(seed, null, client),
    props.onChange,
    {
      hostClient: client,
      hostId,
      chatLineCarriesAutoMode: null,
      ultracodeCarried: false,
      stagedSurfaceKey: null,
      sendsToRestingSandbox: false,
    },
  );
  const reasoning = useStore(toolbarStore, (state) => state.reasoning);
  const serviceTier = useStore(toolbarStore, (state) => state.serviceTier);
  const maxModeContext = useMemo(
    () => chatMaxModeContextForToolbar(reasoning, serviceTier),
    [reasoning, serviceTier],
  );
  // A pick waiting on its model list has not reached `onChange` yet.
  const pickPending = useStore(
    toolbarStore,
    (state) => state.pendingSettingsEmit,
  );
  useEffect(() => {
    onPickPendingChange(pickPending);
  }, [onPickPendingChange, pickPending]);
  return (
    <HarnessModelPicker
      withUltracode={false}
      labelDisplay="responsive"
      store={toolbarStore}
      maxModeContext={maxModeContext}
      withServiceTier
      withReasoning
      disabled={props.disabled}
      registerActivation={false}
      createProfileHostId={hostId}
      runTargetHostId={hostId}
      terminalLoginSurface={null}
      profileAdmission={null}
      embedding={null}
    />
  );
}

/** The task's active bots, as {@link botsForPane} reads them. */
function useTaskBots(): ReadonlyArray<ChatProjection> {
  const chats = useEpicStore((state) => state.chats);
  const artifacts = useEpicStore((state) => state.artifacts);
  const deletedArtifacts = useEpicStore((state) => state.deletedArtifacts);
  return useMemo(() => {
    const census = censusOf({
      chatIds: chats.allIds,
      artifactIds: taskArtifactIds({ artifacts, deletedArtifacts }),
    });
    const records = chats.allIds
      .filter((id) => Object.hasOwn(chats.byId, id))
      .map((id) => classifiableChat(chats.byId[id]));
    return botsForPane(records, census).map((bot) => chats.byId[bot.id]);
  }, [artifacts, chats, deletedArtifacts]);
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

function useArchiveSupported(hostId: string): boolean {
  const servingHostId = useRecordWriteServingHostId(
    hostId,
    "epic.setChatArchived",
  );
  return useHostSupportsMethod(servingHostId, SET_CHAT_ARCHIVED_METHOD);
}

function ArchiveBotButton(props: {
  readonly hostId: string;
  readonly disabled: boolean;
  readonly onArchive: () => void;
}): ReactNode {
  const supported = useArchiveSupported(props.hostId);
  const last = useTaskBots().length < 2;
  const button = (
    <Button
      type="button"
      variant="destructive-ghost"
      size="sm"
      className={last ? undefined : "mr-auto"}
      disabled={last || !supported || props.disabled}
      onClick={props.onArchive}
    >
      Archive bot
    </Button>
  );
  if (!last) return button;
  // A disabled button takes no pointer, so the reason hangs on its wrapper.
  return (
    <TooltipWrapper
      label="A task needs at least one bot."
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span className="flex mr-auto">{button}</span>
    </TooltipWrapper>
  );
}
