import { useId, useMemo, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { CHAT_MEMORY_MAX_BYTES } from "@traycer/protocol/host/epic/chat-memory";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { chatRow } from "@/components/task-bots/chat-rows";
import {
  closeBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { useRenameCanvasTab } from "@/components/epic-canvas/canvas/use-rename-canvas-tab";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { chatMaxModeContextForToolbar } from "@/components/home/data/model-max-mode";
import { useComposerToolbarStore } from "@/components/home/hooks/use-composer-toolbar-store";
import { HarnessModelPicker } from "@/components/home/pickers/harness-model-picker";
import { SlackMark } from "@/components/icons/slack-mark";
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
import {
  useHostClientForHostId,
  useHostDirectoryEntryForHostId,
} from "@/hooks/host/use-host-client-for-host-id";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { settleDetachedEpicMutation } from "@/lib/artifacts/detached-epic-mutation";
import { botsForPane, censusOf, classifiableChat } from "@/lib/bots-in-tasks";
import { enqueuePersistChatRunSettings } from "@/lib/chats/chat-run-settings-write-queue";
import { authoritativeOrFallbackSeedSource } from "@/lib/composer/composer-seed-source";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import {
  MASCOT_COLOR_LINE_UP,
  chatMascotColor,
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
  const chat = useEpicStore((state) =>
    chatRow(state.chats.byId, props.botChatId),
  );
  if (chat === null) return null;
  const hostId = chat.hostId ?? sessionHostId;
  if (hostId === null) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) closeBotSettings();
      }}
    >
      <DialogContent
        layout="banded"
        className="sm:max-w-lg"
        aria-describedby={undefined}
      >
        {/* Every read and write here goes to the host that owns the chat. */}
        <TabHostContext.Provider value={hostId}>
          <BotSettingsForm
            key={chat.id}
            epicId={props.epicId}
            viewTabId={viewTabId}
            chat={chat}
            hostId={hostId}
          />
        </TabHostContext.Provider>
      </DialogContent>
    </Dialog>
  );
}

function BotSettingsForm(props: {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly chat: ChatProjection;
  readonly hostId: string;
}): ReactNode {
  const { epicId, viewTabId, chat, hostId } = props;
  const appearance = chat.appearance ?? null;
  const ownsChat = chat.ownedByViewer;
  const canEditTask = isEditableRole(useEpicPermissionRole());
  const ownerClient = useTabHostClient();
  const appearanceSupported = useHostSupportsMethod(
    hostId,
    "epic.setChatAppearance",
  );
  const memorySupported = useHostSupportsMethod(hostId, "epic.setChatMemory");

  const [name, setName] = useState(chat.title);
  const [color, setColor] = useState(chatMascotColor(chat.id, appearance));
  const memoryQuery = useEpicChatMemory({
    client: ownerClient,
    epicId,
    chatId: chat.id,
    enabled: ownsChat && memorySupported,
  });
  // `null` until the person types: the field shows the saved text meanwhile.
  const [memoryDraft, setMemoryDraft] = useState<string | null>(null);
  const savedMemory = memoryQuery.data?.memory ?? "";
  const memory = memoryDraft ?? savedMemory;
  // The host refuses text over its cap; the field says so before Save does.
  const memoryTooLong =
    new TextEncoder().encode(memory.trim()).length > CHAT_MEMORY_MAX_BYTES;
  const [runSettings, setRunSettings] = useState<ChatRunSettings | null>(null);
  const [confirmingRemove, setConfirmingRemove] = useState(false);

  const renameTab = useRenameCanvasTab(epicId, viewTabId);
  const setAppearance = useEpicSetChatAppearance();
  const setMemory = useEpicSetChatMemory();
  const updateRunSettings = useEpicUpdateChatRunSettings();
  const shownName = name.trim().length > 0 ? name.trim() : chat.title;
  const nameId = useId();
  const memoryId = useId();

  const save = (): void => {
    const trimmedName = name.trim();
    if (canEditTask && trimmedName.length > 0 && trimmedName !== chat.title) {
      renameTab(
        {
          id: chat.id,
          instanceId: chat.id,
          type: "chat",
          name: chat.title,
          hostId,
        },
        trimmedName,
      );
    }
    if (
      ownsChat &&
      appearanceSupported &&
      (appearance === null || chatMascotColor(chat.id, appearance) !== color)
    ) {
      setAppearance.mutate({
        epicId,
        chatId: chat.id,
        hostId,
        appearance: savedChatAppearance(chat.id, appearance, color),
      });
    }
    const trimmedMemory = memory.trim();
    if (
      ownsChat &&
      memorySupported &&
      memoryDraft !== null &&
      trimmedMemory !== savedMemory.trim()
    ) {
      setMemory.mutate({
        epicId,
        chatId: chat.id,
        hostId,
        memory: trimmedMemory.length === 0 ? null : trimmedMemory,
      });
    }
    if (ownsChat && runSettings !== null) {
      enqueuePersistChatRunSettings(updateRunSettings.mutateAsync, {
        epicId,
        chatId: chat.id,
        settings: runSettings,
      });
    }
    closeBotSettings();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex min-w-0 items-center gap-2.5">
          <BotMascot
            chatId={chat.id}
            appearance={savedChatAppearance(chat.id, appearance, color)}
            size="sm"
          />
          <span className="truncate">{shownName}</span>
          <span className="sr-only">settings</span>
        </DialogTitle>
      </DialogHeader>
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={nameId}>Name</Label>
          <Input
            id={nameId}
            value={name}
            disabled={!canEditTask}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <MascotField
          chatId={chat.id}
          appearance={appearance}
          color={color}
          disabled={!ownsChat || !appearanceSupported}
          onChange={setColor}
        />
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={memoryId}>Memory</Label>
          <Textarea
            id={memoryId}
            rows={7}
            className="max-h-64"
            value={memory}
            aria-invalid={memoryTooLong}
            disabled={!ownsChat || !memorySupported || memoryQuery.isPending}
            onChange={(event) => setMemoryDraft(event.target.value)}
          />
          <FieldCaption>
            {`What ${shownName} knows and has learned. It uses this in every thread, and you can edit it.`}
          </FieldCaption>
        </div>
        <RunsOnField
          epicId={epicId}
          chat={chat}
          hostId={hostId}
          disabled={!ownsChat}
          onChange={setRunSettings}
        />
        <SlackField chatId={chat.id} botName={shownName} />
      </div>
      <DialogFooter>
        {confirmingRemove ? (
          <RemoveConfirm
            epicId={epicId}
            chat={chat}
            hostId={hostId}
            onKeep={() => setConfirmingRemove(false)}
          />
        ) : (
          <>
            <RemoveBotButton
              epicId={epicId}
              chat={chat}
              hostId={hostId}
              canEditTask={canEditTask}
              onRemove={() => setConfirmingRemove(true)}
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={closeBotSettings}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={memoryTooLong}
              onClick={save}
            >
              Save
            </Button>
          </>
        )}
      </DialogFooter>
    </>
  );
}

function FieldCaption(props: { readonly children: ReactNode }): ReactNode {
  return <p className="text-ui-xs text-muted-foreground">{props.children}</p>;
}

/** A row of the bot's own mascot in each colour on offer; its colour pressed. */
function MascotField(props: {
  readonly chatId: string;
  readonly appearance: ChatAppearance | null;
  readonly color: string;
  readonly disabled: boolean;
  readonly onChange: (color: string) => void;
}): ReactNode {
  const labelId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <span id={labelId} className="text-ui-sm font-medium text-foreground">
        Mascot
      </span>
      <div
        role="group"
        aria-labelledby={labelId}
        className="flex flex-wrap gap-2"
      >
        {MASCOT_COLOR_LINE_UP.map(({ name, hex }) => (
          <Button
            key={hex}
            type="button"
            variant="outline"
            size="icon"
            aria-label={`Mascot: ${name}`}
            aria-pressed={props.color === hex}
            disabled={props.disabled}
            onClick={() => props.onChange(hex)}
          >
            <BotMascot
              chatId={props.chatId}
              appearance={savedChatAppearance(
                props.chatId,
                props.appearance,
                hex,
              )}
              size="xs"
            />
          </Button>
        ))}
      </div>
    </div>
  );
}

/**
 * What the chat runs on: its model, picked in the composer's own picker and
 * saved on Save for the chat's next turn, and the computer it is bound to
 * for life.
 */
function RunsOnField(props: {
  readonly epicId: string;
  readonly chat: ChatProjection;
  readonly hostId: string;
  readonly disabled: boolean;
  readonly onChange: (settings: ChatRunSettings) => void;
}): ReactNode {
  const { epicId, chat, hostId } = props;
  const client = useHostClientForHostId(hostId);
  const saved = useChatRunSettings({
    client,
    epicId,
    chatId: chat.id,
    enabled: true,
  });
  const toolbarStore = useComposerToolbarStore(
    null,
    authoritativeOrFallbackSeedSource(
      saved.data?.settings ?? chat.settings,
      null,
      client,
    ),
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
  const computer = useHostDirectoryEntryForHostId(hostId)?.label ?? "";
  const labelId = useId();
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
        <span className="text-ui-sm text-muted-foreground">
          {computer.length > 0 ? computer : "Its computer"}
        </span>
      </div>
    </div>
  );
}

/**
 * Connecting Slack is not built yet: the button keeps the request on this
 * device and says so.
 */
function SlackField(props: {
  readonly chatId: string;
  readonly botName: string;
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
        {wanted ? (
          <span className="flex items-center gap-2 text-ui-sm text-foreground">
            <SlackMark className="size-3.5" />
            Saved. Connecting Slack is not available yet.
          </span>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => markWanted(props.chatId)}
          >
            <SlackMark className={undefined} />
            Connect Slack
          </Button>
        )}
      </div>
      <FieldCaption>
        {`Once connected, people can message ${props.botName} from a Slack channel, and each conversation shows here as a thread.`}
      </FieldCaption>
    </div>
  );
}

/** The bot and its threads, the chats a removal archives. */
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

/** How many active bots the task has. */
function useTaskBotCount(): number {
  const chats = useEpicStore((state) => state.chats);
  const terminalAgentIds = useEpicStore((state) => state.tuiAgents.allIds);
  return useMemo(() => {
    const census = censusOf({ chatIds: chats.allIds, terminalAgentIds });
    const records = chats.allIds
      .filter((id) => Object.hasOwn(chats.byId, id))
      .map((id) => classifiableChat(chats.byId[id]));
    return botsForPane(records, census).length;
  }, [chats, terminalAgentIds]);
}

function useRemoveSupported(hostId: string): boolean {
  const servingHostId = useRecordWriteServingHostId(
    hostId,
    "epic.setChatArchived",
  );
  return useHostSupportsMethod(servingHostId, SET_CHAT_ARCHIVED_METHOD);
}

function RemoveBotButton(props: {
  readonly epicId: string;
  readonly chat: ChatProjection;
  readonly hostId: string;
  readonly canEditTask: boolean;
  readonly onRemove: () => void;
}): ReactNode {
  const supported = useRemoveSupported(props.hostId);
  const last = useTaskBotCount() < 2;
  return (
    <Button
      type="button"
      variant="destructive-ghost"
      size="sm"
      className="sm:mr-auto"
      disabled={last || !supported || !props.canEditTask}
      onClick={props.onRemove}
    >
      Remove bot
    </Button>
  );
}

function RemoveConfirm(props: {
  readonly epicId: string;
  readonly chat: ChatProjection;
  readonly hostId: string;
  readonly onKeep: () => void;
}): ReactNode {
  const { epicId, chat, hostId } = props;
  const chatIds = useBotChatIds(chat.id);
  const archiveChats = useEpicArchiveChats();
  const remove = (): void => {
    settleDetachedEpicMutation(
      archiveChats
        .mutateAsync({
          epicId,
          archived: true,
          chats: chatIds.map((chatId) => ({
            chatId,
            hostId,
            selectedRows: 1,
            coveredRows: () => 1,
          })),
        })
        .then((results) => {
          const archived = new Set(
            chatIds.filter(
              (_chatId, index) => results[index].status === "fulfilled",
            ),
          );
          closeChatTiles(epicId, archived, hostId);
          closeBotSettings();
        }),
      "bot settings",
      "remove bot",
    );
  };
  return (
    <>
      <span className="text-ui-sm text-foreground sm:mr-auto">
        {`Remove ${chat.title}? Its threads go with it.`}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={archiveChats.isPending}
        onClick={props.onKeep}
      >
        Cancel
      </Button>
      <Button
        type="button"
        variant="destructive"
        size="sm"
        disabled={archiveChats.isPending}
        onClick={remove}
      >
        Remove
        {archiveChats.isPending ? (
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
