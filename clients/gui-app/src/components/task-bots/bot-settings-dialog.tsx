import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { Laptop } from "lucide-react";
import { useStore } from "zustand";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { CHAT_MEMORY_MAX_BYTES } from "@traycer/protocol/host/epic/chat-memory";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { chatRow } from "@/components/task-bots/chat-rows";
import { useListedTask } from "@/components/task-bots/listed-task";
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
import { SlackMark } from "@/components/icons/slack-mark";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useChatRunSettings } from "@/hooks/chats/use-chat-run-settings-query";
import { SET_CHAT_ARCHIVED_METHOD } from "@/hooks/epic/use-chat-archive-support";
import { useEpicChatMemory } from "@/hooks/epic/use-epic-chat-memory-query";
import {
  useEpicArchiveChats,
  useEpicUpdateChatRunSettings,
} from "@/hooks/epic/use-epic-chat-mutations";
import { useRecordWriteServingHostId } from "@/hooks/epic/use-epic-record-mutation-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicSetChatAppearance } from "@/hooks/epic/use-epic-set-chat-appearance-mutation";
import { useEpicSetChatMemory } from "@/hooks/epic/use-epic-set-chat-memory-mutation";
import { useEpicSetTaskKind } from "@/hooks/epic/use-epic-set-task-kind-mutation";
import {
  useHostClientForHostId,
  useHostDirectoryEntryForHostId,
} from "@/hooks/host/use-host-client-for-host-id";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useEpicStore } from "@/hooks/use-epic-store";
import { displayTitle } from "@/lib/display-title";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  botsForPane,
  censusOf,
  classifiableChat,
  settledBotsForPane,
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
  chatMascotColor,
  drawsSameMascot,
  savedChatAppearance,
} from "@/lib/task-bots/mascot-mark";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useBotSlackStore } from "@/stores/task-bots/bot-slack-store";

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
    />
  );
}

function BotSettingsDialog(props: {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly botChatId: string;
}): ReactNode {
  const { viewTabId } = props;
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
  // Every read and write here goes to the host that owns the chat.
  const form = (
    <TabHostContext.Provider value={hostId}>
      <BotSettingsForm
        key={chat.id}
        epicId={props.epicId}
        viewTabId={viewTabId}
        chat={chat}
        hostId={hostId}
        boxes={sheet ? SHEET_FORM_BOXES : DIALOG_FORM_BOXES}
      />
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

function BotSettingsForm(props: {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly chat: ChatProjection;
  readonly hostId: string;
  readonly boxes: FormBoxes;
}): ReactNode {
  const { epicId, viewTabId, chat, hostId } = props;
  const appearance = chat.appearance ?? null;
  const ownsChat = chat.ownedByViewer;
  const canEditTask = isEditableRole(useEpicPermissionRole());
  // The owner-only writes also need an editor role on the task.
  const canWriteOwn = ownsChat && canEditTask;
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
    onSuccess: (failed) => {
      if (failed.length === 0) closeSettingsOf(chat.id);
    },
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
    if (
      canWriteOwn &&
      appearanceSupported &&
      (appearance === null || !drawsSameMascot(chat.id, appearance, mascot))
    ) {
      writes.push({
        field: "Mascot",
        write: () =>
          setAppearance
            .mutateAsync({
              epicId,
              chatId: chat.id,
              hostId,
              appearance: mascot,
            })
            .then((answer) => answer.updated),
      });
    }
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
    saveFields.mutate(writes);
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
        <SlackField chatId={chat.id} botName={shownName} disabled={ownLocked} />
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
            saveDisabled={nameTaken || memory.overBy > 0 || runsOnPickPending}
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

/** Archive bot, Cancel and Save, or Archive's inline confirm in their place. */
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
  if (confirmingArchive) {
    return (
      <ArchiveConfirm
        epicId={epicId}
        chat={chat}
        hostId={hostId}
        onKeep={() => setConfirmingArchive(false)}
      />
    );
  }
  return (
    <>
      <ArchiveBotButton
        hostId={hostId}
        disabled={saving}
        onArchive={() => setConfirmingArchive(true)}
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
 * Closes the dialog for a write that answered after it, unless it now shows
 * another bot.
 */
function closeSettingsOf(botChatId: string): void {
  if (useBotSettingsDialogStore.getState().target?.botChatId !== botChatId) {
    return;
  }
  closeBotSettings();
}

/** The rename's entry among a Save's fields. */
const NAME_FIELD = "Name";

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
      tuiOnly: false,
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
      tuiOnly={false}
      lockedHarnessId={null}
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

/**
 * Connecting Slack is not built yet, and the control says so before it is
 * pressed: pressing it only notes, on this device, that the person wants it.
 */
function SlackField(props: {
  readonly chatId: string;
  readonly botName: string;
  readonly disabled: boolean;
}): ReactNode {
  const wanted = useBotSlackStore((state) =>
    Object.hasOwn(state.wanted, props.chatId),
  );
  const markWanted = useBotSlackStore((state) => state.markWanted);
  const labelId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <span id={labelId} className="text-ui-sm font-medium text-foreground">
        Slack
      </span>
      <div
        role="group"
        aria-labelledby={labelId}
        className="flex items-center gap-2"
      >
        <span className="flex items-center gap-2 text-ui-sm text-muted-foreground">
          <SlackMark className="size-3.5" />
          {wanted ? "Noted. Not available yet." : "Not available yet."}
        </span>
        {wanted ? null : (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={props.disabled}
            onClick={() => markWanted(props.chatId)}
          >
            I want this
          </Button>
        )}
      </div>
      <FieldCaption>
        {`Once connected, people can message ${props.botName} from a Slack channel, and each conversation shows here as a thread.`}
      </FieldCaption>
    </div>
  );
}

/** The bot and its threads, the chats Archive bot archives. */
function useBotChatIds(botChatId: string): ReadonlyArray<string> {
  const allIds = useEpicStore((state) => state.chats.allIds);
  const byId = useEpicStore((state) => state.chats.byId);
  return useMemo(
    () =>
      allIds.filter((id) => {
        if (!Object.hasOwn(byId, id)) return false;
        const row = byId[id];
        if (row.archivedAt !== null) return false;
        return id === botChatId || row.threadOf === botChatId;
      }),
    [allIds, byId, botChatId],
  );
}

/**
 * The task's active bots as `pick` reads them: {@link botsForPane} for every
 * bot, {@link settledBotsForPane} for those that may take a bot's duties.
 */
function useTaskBots(pick: typeof botsForPane): ReadonlyArray<ChatProjection> {
  const chats = useEpicStore((state) => state.chats);
  const terminalAgentIds = useEpicStore((state) => state.tuiAgents.allIds);
  const artifacts = useEpicStore((state) => state.artifacts);
  const deletedArtifacts = useEpicStore((state) => state.deletedArtifacts);
  return useMemo(() => {
    const census = censusOf({
      chatIds: chats.allIds,
      terminalAgentIds,
      artifactIds: taskArtifactIds({ artifacts, deletedArtifacts }),
    });
    const records = chats.allIds
      .filter((id) => Object.hasOwn(chats.byId, id))
      .map((id) => classifiableChat(chats.byId[id]));
    return pick(records, census).map((bot) => chats.byId[bot.id]);
  }, [artifacts, chats, deletedArtifacts, pick, terminalAgentIds]);
}

/**
 * Whether `name` is a new name for `bot` that another active bot of the
 * task already has. Two bots in one task never share a name; a name already
 * shared before this edit stays.
 */
function useNameTakenByOtherBot(bot: ChatProjection, name: string): boolean {
  const bots = useTaskBots(botsForPane);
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
  const last = useTaskBots(botsForPane).length < 2;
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

function ArchiveConfirm(props: {
  readonly epicId: string;
  readonly chat: ChatProjection;
  readonly hostId: string;
  readonly onKeep: () => void;
}): ReactNode {
  const { epicId, chat, hostId } = props;
  const chatIds = useBotChatIds(chat.id);
  const last = useTaskBots(botsForPane).length < 2;
  const settledBots = useTaskBots(settledBotsForPane);
  const archiveChats = useEpicArchiveChats();
  const listed = useListedTask(epicId);
  // A factory's contact goes only once another bot is its contact.
  const contactOf =
    listed !== null &&
    listed.kind === "factory" &&
    listed.contactChatId === chat.id
      ? listed
      : null;
  const isContact = contactOf !== null;
  // Only a settled bot takes over as the contact.
  const others = settledBots.filter((bot) => bot.id !== chat.id);
  const [picked, setPicked] = useState<string | null>(null);
  const replacement = others.some((bot) => bot.id === picked) ? picked : null;
  const sessionHostId = useEpicSessionHostId();
  const hostCanSetContact = useHostSupportsMethod(
    sessionHostId,
    "epic.setTaskKind",
  );
  const setTaskKind = useEpicSetTaskKind("Couldn't change the contact.");
  const blocked =
    isContact &&
    (replacement === null || !hostCanSetContact || sessionHostId === null);
  // Threads first, and the bot only once every thread is archived: a thread
  // whose archive is refused keeps its bot, and with it this Archive.
  const archiveBot = useMutation<boolean>({
    mutationKey: epicMutationKeys.removeBot(),
    mutationFn: async () => {
      if (contactOf !== null) {
        if (replacement === null || sessionHostId === null) return false;
        await setTaskKind.mutateAsync({
          hostId: sessionHostId,
          epicId,
          kind: "factory",
          badgeColor: contactOf.badgeColor,
          contactChatId: replacement,
        });
      }
      const threadIds = chatIds.filter((chatId) => chatId !== chat.id);
      const archived = new Set<string>();
      const archive = async (ids: ReadonlyArray<string>): Promise<void> => {
        if (ids.length === 0) return;
        const results = await archiveChats.mutateAsync({
          epicId,
          archived: true,
          chats: ids.map((chatId) => ({
            chatId,
            hostId,
            selectedRows: 1,
            coveredRows: () => 1,
          })),
        });
        for (const [index, chatId] of ids.entries()) {
          if (results[index].status === "fulfilled") archived.add(chatId);
        }
      };
      await archive(threadIds);
      if (archived.size === threadIds.length) await archive([chat.id]);
      closeChatTiles(epicId, archived, hostId);
      return archived.has(chat.id);
    },
    onSuccess: (archived) => {
      if (archived) closeSettingsOf(chat.id);
    },
  });
  return (
    <>
      <span className="text-ui-sm text-foreground mr-auto">
        {archiveBot.data === false
          ? `Couldn't archive ${displayTitle(chat.title, "bot")}. Try again.`
          : `Archive ${displayTitle(chat.title, "bot")}? Its threads go with it. You can restore it from the panel's menu, Show archived bots.`}
        {isContact ? " Who do people talk to instead?" : null}
      </span>
      {isContact ? (
        <Select
          value={replacement ?? ""}
          onValueChange={setPicked}
          disabled={archiveBot.isPending}
        >
          <SelectTrigger size="sm" aria-label="Who people talk to instead">
            <SelectValue placeholder="Pick a bot" />
          </SelectTrigger>
          <SelectContent>
            {others.map((bot) => (
              <SelectItem key={bot.id} value={bot.id}>
                {displayTitle(bot.title, "bot")}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={archiveBot.isPending}
        onClick={props.onKeep}
      >
        Cancel
      </Button>
      <Button
        type="button"
        variant="destructive"
        size="sm"
        disabled={last || blocked || archiveBot.isPending}
        onClick={() => archiveBot.mutate()}
      >
        Archive
        {archiveBot.isPending ? (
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

/** Closes every open tile of these chats in this task's tabs. */
function closeChatTiles(
  epicId: string,
  chatIds: ReadonlySet<string>,
  hostId: string,
): void {
  const state = useEpicCanvasStore.getState();
  const targets: Array<{
    readonly tabId: string;
    readonly paneId: string;
    readonly instanceId: string;
  }> = [];
  for (const [tabId, tab] of Object.entries(state.tabsById)) {
    if (tab?.epicId !== epicId) continue;
    const canvas = state.canvasByTabId[tabId];
    if (canvas === undefined) continue;
    for (const pane of collectPanes(canvas.root)) {
      for (const instanceId of pane.tabInstanceIds) {
        const tile = canvas.tilesByInstanceId[instanceId];
        if (
          tile?.type === "chat" &&
          chatIds.has(tile.id) &&
          tile.hostId === hostId
        ) {
          targets.push({ tabId, paneId: pane.id, instanceId });
        }
      }
    }
  }
  for (const { tabId, paneId, instanceId } of targets) {
    state.closeCanvasTab(tabId, paneId, instanceId);
  }
}
