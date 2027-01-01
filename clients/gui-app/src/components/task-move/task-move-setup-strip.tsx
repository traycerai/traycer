import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import {
  openUsageBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  useEpicTileNavigation,
  type EpicTileNavigation,
} from "@/hooks/epic/use-epic-tile-navigation";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useTaskMoveDestinationSetup } from "@/hooks/task-move/use-task-move-destination-setup";
import { useTaskMoveQuery } from "@/hooks/task-move/use-task-move-calls";
import { useTaskMoveFreeze } from "@/hooks/task-move/use-task-move-progress";
import { taskChatTileRef } from "@/lib/bots-in-tasks/open-task-pane";
import { displayTitle } from "@/lib/display-title";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import {
  buildPostMoveSetup,
  formatBotAttribution,
  type PostMoveSetupItem,
  type SetupBotRef,
  type TaskMovePostMoveSetupModel,
} from "@/lib/task-move/task-move-dependencies";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  useTaskMoveDialogStore,
  type CompletedTaskMove,
  type FrozenTaskMove,
} from "@/stores/task-move/task-move-dialog-store";
import {
  latestLandedSetupRecord,
  samePausedThreads,
  taskMoveSetupRecordKey,
  useTaskMoveSetupStore,
  type TaskMoveSetupRecord,
} from "@/stores/task-move/task-move-setup-store";
import { SetupMarkBox } from "./task-move-views";

export interface TaskMoveSetupStripActions {
  readonly onOpenSecrets: () => void;
  readonly onOpenConnectors: () => void;
  readonly onOpenBot: (chatId: string) => void;
  readonly onOpenBotSettings: (
    item: Extract<PostMoveSetupItem, { readonly kind: "paused-binding" }>,
    opener: HTMLElement,
  ) => void;
  readonly onDismiss: () => void;
}

export function TaskMoveSetupStripView(props: {
  readonly destinationLabel: string;
  readonly model: TaskMovePostMoveSetupModel;
  readonly actions: TaskMoveSetupStripActions;
}): ReactNode {
  const { model, actions } = props;
  const [open, setOpen] = useState(false);
  if (open && model.items.length === 0) setOpen(false);
  if (model.items.length === 0 && model.unavailableNote === null) return null;

  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-2 border-b bg-background py-1.5 pr-2 pl-4"
      data-testid="task-move-setup-strip"
    >
      <p className="min-w-0 flex-1 truncate text-ui-xs text-muted-foreground">
        <span className="font-medium text-foreground">
          Moved to {props.destinationLabel}
        </span>{" "}
        · {model.summaryText}
      </p>
      <div className="flex shrink-0 items-center gap-1.5">
        {model.items.length > 0 ? (
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="xs"
                data-testid="task-move-review-setup"
              >
                Review setup
              </Button>
            </PopoverTrigger>
            <PopoverContent
              layout="panel"
              align="end"
              className="w-[min(92vw,26rem)]"
              data-testid="task-move-setup-popover"
            >
              <div className="flex items-center justify-between gap-2 border-b px-3.5 py-2.5">
                <span className="text-ui-sm font-medium">
                  Setup in {props.destinationLabel}
                </span>
                <span className="text-ui-xs text-muted-foreground">
                  Clears automatically as you configure
                </span>
              </div>
              <ul className="max-h-80 divide-y overflow-y-auto">
                {model.items.map((item) => (
                  <SetupPopoverRow
                    key={item.id}
                    item={item}
                    onClose={() => setOpen(false)}
                    actions={actions}
                  />
                ))}
                {model.unavailableNote === null ? null : (
                  <li
                    className="px-3.5 py-2.5 text-ui-xs text-muted-foreground"
                    data-testid="task-move-setup-unavailable"
                  >
                    {model.unavailableNote}
                  </li>
                )}
              </ul>
            </PopoverContent>
          </Popover>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Dismiss setup strip"
          onClick={actions.onDismiss}
          data-testid="task-move-setup-dismiss"
        >
          <X className="size-3.5" aria-hidden />
        </Button>
      </div>
    </div>
  );
}

function SetupPopoverRow(props: {
  readonly item: PostMoveSetupItem;
  readonly onClose: () => void;
  readonly actions: TaskMoveSetupStripActions;
}): ReactNode {
  const { item, onClose, actions } = props;
  switch (item.kind) {
    case "environment-secret":
      return (
        <li
          className="flex items-center justify-between gap-3 px-3.5 py-2.5"
          data-testid="task-move-setup-item"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <SetupMarkBox
              catalogueId={null}
              fallbackName={item.key}
              kind="secret"
            />
            <div className="min-w-0">
              <p className="truncate font-mono text-ui-sm font-medium">
                {item.key}
              </p>
              <p className="truncate text-ui-xs text-muted-foreground">
                {formatBotAttribution(item.bots)} ·{" "}
                {item.targetIsSandbox ? "Sandbox secret" : "Secret"}
              </p>
            </div>
          </div>
          <div className="shrink-0">
            {item.canEdit ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => {
                  onClose();
                  actions.onOpenSecrets();
                }}
                data-testid="task-move-open-secrets"
              >
                Open Secrets ↗
              </Button>
            ) : (
              <span className="text-ui-xs text-muted-foreground">
                {item.readOnlyLine}
              </span>
            )}
          </div>
        </li>
      );

    case "physical-secret":
      return (
        <li
          className="flex items-center justify-between gap-3 px-3.5 py-2.5"
          data-testid="task-move-setup-item"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <SetupMarkBox
              catalogueId={null}
              fallbackName={item.key}
              kind="secret"
            />
            <div className="min-w-0">
              <p className="truncate font-medium">
                Check <span className="font-mono text-ui-sm">{item.key}</span>{" "}
                on {item.hostLabel}
              </p>
              <p className="truncate text-ui-xs text-muted-foreground">
                {formatBotAttribution(item.bots)} · Local computer
              </p>
            </div>
          </div>
          <div className="shrink-0">
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => {
                onClose();
                actions.onOpenBot(item.primaryChatId);
              }}
              data-testid="task-move-open-bot"
            >
              Open bot
            </Button>
          </div>
        </li>
      );

    case "mcp":
      return (
        <li
          className="flex items-center justify-between gap-3 px-3.5 py-2.5"
          data-testid="task-move-setup-item"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <SetupMarkBox
              catalogueId={item.catalogueId}
              fallbackName={item.name}
              kind="connector"
            />
            <div className="min-w-0">
              <p className="truncate font-medium">{item.name}</p>
              <p className="truncate text-ui-xs text-muted-foreground">
                {formatBotAttribution(item.bots)} · MCP tools
              </p>
            </div>
          </div>
          <div className="shrink-0">
            {item.canEdit ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => {
                  onClose();
                  actions.onOpenConnectors();
                }}
                data-testid="task-move-open-connectors"
              >
                Open Connectors ↗
              </Button>
            ) : (
              <span className="text-ui-xs text-muted-foreground">
                {item.readOnlyLine}
              </span>
            )}
          </div>
        </li>
      );

    case "paused-binding":
      return (
        <li
          className="flex items-center justify-between gap-3 px-3.5 py-2.5"
          data-testid="task-move-setup-item"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <SetupMarkBox
              catalogueId={item.catalogueId}
              fallbackName={item.providerLabel}
              kind="connector"
            />
            <div className="min-w-0">
              <p className="truncate font-medium">
                {item.scopeLabel === null
                  ? item.providerLabel
                  : `${item.providerLabel} · ${item.scopeLabel}`}
              </p>
              <p className="truncate text-ui-xs text-muted-foreground">
                {item.bot.title} ·{" "}
                {item.isChannel ? "Channel paused" : "Trigger paused"}
              </p>
            </div>
          </div>
          <div className="shrink-0">
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={(event) => {
                onClose();
                actions.onOpenBotSettings(item, event.currentTarget);
              }}
              data-testid="task-move-open-bot-settings"
            >
              Open bot settings
            </Button>
          </div>
        </li>
      );
  }
}

function ownerKeyFromCompleted(
  completed: CompletedTaskMove | null,
  record: TaskMoveSetupRecord | null,
): string | null {
  if (completed !== null) {
    if (completed.to.kind === "team") return completed.to.environmentId;
    if (completed.to.kind === "personal") return completed.to.userId;
    return null;
  }
  if (record === null) return null;
  if (record.destinationKind === "team") return record.destinationEnvironmentId;
  return record.userId.length > 0 ? record.userId : null;
}

function settingsPickForDestination(
  destinationKind: "team" | "personal",
  destinationEnvironmentId: string | null,
):
  | typeof PERSONAL_PICK
  | { readonly kind: "team"; readonly environmentId: string } {
  if (destinationKind === "personal" || destinationEnvironmentId === null) {
    return PERSONAL_PICK;
  }
  return { kind: "team", environmentId: destinationEnvironmentId };
}

interface ActiveSetupSource {
  readonly moveId: string;
  readonly record: TaskMoveSetupRecord | null;
  readonly completed: CompletedTaskMove | null;
  readonly destinationKind: "team" | "personal";
  readonly destinationEnvironmentId: string | null;
  readonly destinationLabel: string;
  readonly targetHostLabel: string;
  readonly targetIsSandbox: boolean;
  readonly pausedThreads: ReadonlyArray<
    CompletedTaskMove["pausedThreads"][number]
  >;
}

interface SetupCandidate {
  readonly moveId: string;
  readonly record: TaskMoveSetupRecord | null;
  readonly completed: CompletedTaskMove | null;
}

interface SetupInput {
  readonly epicId: string;
  readonly viewerId: string;
  readonly frozen: FrozenTaskMove | null;
  readonly waiting: boolean;
  readonly closedSource: string | null | undefined;
  readonly completed: CompletedTaskMove | null;
  readonly records: ReadonlyMap<string, TaskMoveSetupRecord>;
  readonly dismissedKeys: ReadonlySet<string>;
}
function matchingFallback(input: SetupInput): TaskMoveSetupRecord | null {
  const record = latestLandedSetupRecord(
    input.records,
    input.dismissedKeys,
    input.viewerId,
    input.epicId,
  );
  if (
    input.closedSource !== undefined &&
    record?.destinationEnvironmentId !== input.closedSource
  )
    return null;
  return record;
}

function resolveSetupCandidate(input: SetupInput): SetupCandidate | null {
  if (input.frozen !== null || input.waiting) return null;
  const landedCompleted =
    input.completed?.endReason === "moved" ? input.completed : null;
  const fallbackRecord =
    landedCompleted === null ? matchingFallback(input) : null;
  const moveId = landedCompleted?.moveId ?? fallbackRecord?.moveId ?? null;
  if (moveId === null) return null;
  if (input.viewerId.length === 0) {
    return { moveId, record: fallbackRecord, completed: landedCompleted };
  }
  const storageKey = taskMoveSetupRecordKey(
    input.viewerId,
    input.epicId,
    moveId,
  );
  const record = input.records.get(storageKey) ?? fallbackRecord;
  if (input.dismissedKeys.has(storageKey) || record?.dismissed === true) {
    return null;
  }
  return { moveId, record, completed: landedCompleted };
}

function matchesDestination(
  record: TaskMoveSetupRecord,
  completed: CompletedTaskMove,
) {
  if (completed.targetHostId !== record.targetHostId) return false;
  const { to } = completed;
  if (to.kind === "personal")
    return record.destinationKind === "personal" && to.userId === record.userId;
  return (
    to.kind === "team" &&
    record.destinationKind === "team" &&
    to.environmentId === record.destinationEnvironmentId
  );
}

function buildActiveSetupSource(
  candidate: SetupCandidate,
  personalEnvId: string | null,
): ActiveSetupSource {
  const { moveId, record, completed } = candidate;
  if (
    record !== null &&
    (!completed || record.targetHostId === completed.targetHostId)
  ) {
    return {
      moveId,
      record,
      completed,
      destinationKind: record.destinationKind,
      destinationEnvironmentId: record.destinationEnvironmentId,
      destinationLabel: record.destinationLabel,
      targetHostLabel: record.targetHostLabel,
      targetIsSandbox: record.targetIsSandbox,
      pausedThreads: completed?.pausedThreads ?? record.pausedThreads,
    };
  }
  const toKind = completed?.to.kind;
  const destinationKind = toKind === "personal" ? "personal" : "team";
  const destinationEnvironmentId =
    completed?.to.kind === "team" ? completed.to.environmentId : personalEnvId;
  return {
    moveId,
    record: null,
    completed,
    destinationKind,
    destinationEnvironmentId,
    destinationLabel: completed?.toName ?? "the destination",
    targetHostLabel: completed?.targetHostLabel ?? "your computer",
    targetIsSandbox: true,
    pausedThreads: completed?.pausedThreads ?? [],
  };
}

function useSetupCandidate(
  epicId: string,
  viewerId: string,
  forMove: string | undefined,
): SetupCandidate | null {
  const frozen = useTaskMoveFreeze(epicId);
  const request = useTaskMoveDialogStore((state) => state.requests.get(epicId));
  const completed = useTaskMoveDialogStore(
    (state) => state.completedMoves.get(epicId) ?? null,
  );
  const records = useTaskMoveSetupStore((state) => state.records);
  const dismissedKeys = useTaskMoveSetupStore((state) => state.dismissedKeys);

  if (forMove !== undefined) {
    if (completed?.moveId !== forMove) return null;
    const record = records.get(
      taskMoveSetupRecordKey(viewerId, epicId, forMove),
    );
    return {
      moveId: forMove,
      completed,
      record: record && matchesDestination(record, completed) ? record : null,
    };
  }
  return resolveSetupCandidate({
    epicId,
    viewerId,
    frozen,
    waiting: request !== undefined && request.action !== "closed",
    closedSource: request?.sourceEnvironmentId,
    completed,
    records,
    dismissedKeys,
  });
}

function useActiveSetupSource(candidate: SetupCandidate): ActiveSetupSource {
  const envList = useEnvironmentListQuery(true);
  const personalEnvId =
    envList.data?.environments.find((entry) => entry.ownerKind === "user")
      ?.environmentId ?? null;
  return buildActiveSetupSource(candidate, personalEnvId);
}

function buildBotLookupMap(
  completed: CompletedTaskMove | null,
  projectedChats: Readonly<
    Record<
      string,
      {
        readonly id: string;
        readonly title: string;
        readonly appearance?: SetupBotRef["appearance"];
      }
    >
  > | null,
): ReadonlyMap<string, SetupBotRef> {
  const map = new Map<string, SetupBotRef>();
  if (completed !== null) {
    for (const [chatId, title] of completed.agentTitles) {
      map.set(chatId, {
        chatId,
        title,
        appearance: completed.agentAppearances.get(chatId) ?? null,
      });
    }
  }
  if (projectedChats !== null) {
    for (const chat of Object.values(projectedChats)) {
      map.set(chat.id, {
        chatId: chat.id,
        title: displayTitle(chat.title, "chat"),
        appearance: chat.appearance ?? null,
      });
    }
  }
  return map;
}

function resolveOwnerHostId(input: {
  readonly chatHostId: string | null | undefined;
  readonly completed: CompletedTaskMove | null;
  readonly record: TaskMoveSetupRecord | null;
  readonly handleHostId: string | null | undefined;
}): string | null {
  return (
    input.chatHostId ??
    input.completed?.targetHostId ??
    input.record?.targetHostId ??
    input.handleHostId ??
    null
  );
}

function resolveBotHostAndTitle(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly botLookup: ReadonlyMap<string, SetupBotRef>;
  readonly completed: CompletedTaskMove | null;
  readonly record: TaskMoveSetupRecord | null;
}): {
  readonly name: string;
  readonly ownerHostId: string | null;
  readonly ownerUserId: string | null;
  readonly sessionHostId: string;
} | null {
  const handle = getOpenEpicRegistry().peek(input.epicId);
  const chat = handle?.store.getState().chats.byId[input.chatId] ?? null;
  const fallback = input.botLookup.get(input.chatId);
  const ownerHostId = resolveOwnerHostId({
    chatHostId: chat?.hostId,
    completed: input.completed,
    record: input.record,
    handleHostId: handle?.hostId,
  });
  const sessionHostId = handle?.hostId ?? ownerHostId ?? "";
  if (sessionHostId.length === 0) return null;
  const rawTitle = chat?.title ?? fallback?.title ?? "";
  return {
    name: displayTitle(rawTitle, "bot"),
    ownerHostId,
    ownerUserId:
      chat?.userId ?? ownerKeyFromCompleted(input.completed, input.record),
    sessionHostId,
  };
}

function openBotTile(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly botLookup: ReadonlyMap<string, SetupBotRef>;
  readonly completed: CompletedTaskMove | null;
  readonly record: TaskMoveSetupRecord | null;
  readonly openTile: EpicTileNavigation["openTile"];
}): void {
  const resolved = resolveBotHostAndTitle(input);
  if (resolved === null) return;
  const node = taskChatTileRef({
    taskId: input.epicId,
    chatId: input.chatId,
    ...resolved,
  });
  input.openTile(
    {
      node,
      target: { epicId: input.epicId },
      gesture: "explicit",
      modifiers: null,
      placement: null,
      dedupe: true,
      source: "direct_ui",
    },
    "user",
  );
}

function hasCapturedDependencies(record: TaskMoveSetupRecord | null): boolean {
  if (record === null) return false;
  return (
    record.snapshot.secrets.length > 0 || record.snapshot.mcpServers.length > 0
  );
}

function useLivePausedThreads(
  epicId: string,
  viewerId: string,
  source: ActiveSetupSource,
): ReadonlyArray<CompletedTaskMove["pausedThreads"][number]> {
  const queryClient = useQueryClient();
  const markLanded = useTaskMoveSetupStore((state) => state.markLanded);
  const hasPaused =
    source.pausedThreads.length > 0 ||
    (source.record?.pausedThreads.length ?? 0) > 0;
  const moveQuery = useTaskMoveQuery(hasPaused ? epicId : null, false);
  const botSettingsOpenForTask = useBotSettingsDialogStore(
    (state) => state.target?.taskId === epicId,
  );
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (botSettingsOpenForTask) {
      wasOpenRef.current = true;
      return;
    }
    if (wasOpenRef.current && hasPaused && viewerId.length > 0) {
      wasOpenRef.current = false;
      void queryClient.invalidateQueries({
        queryKey: taskMoveQueryKeys.move(viewerId, epicId),
      });
    }
  }, [botSettingsOpenForTask, epicId, hasPaused, queryClient, viewerId]);

  const liveMove =
    moveQuery.data?.kind === "move" &&
    moveQuery.data.move?.moveId === source.moveId &&
    moveQuery.data.move.state === "done"
      ? moveQuery.data.move
      : null;

  useEffect(() => {
    if (liveMove === null || source.record === null || viewerId.length === 0) {
      return;
    }
    if (
      !samePausedThreads(liveMove.pausedThreads, source.record.pausedThreads)
    ) {
      markLanded({
        userId: viewerId,
        taskId: epicId,
        moveId: source.moveId,
        pausedThreads: liveMove.pausedThreads,
      });
    }
  }, [epicId, liveMove, markLanded, source, viewerId]);

  return liveMove?.pausedThreads ?? source.pausedThreads;
}

/** Persistent post-move setup strip mounted above the task's tabs. */
export function TaskMoveSetupStrip(props: {
  readonly epicId: string;
}): ReactNode {
  return (
    <TaskMoveSetup
      epicId={props.epicId}
      render={(model, actions, destinationLabel) => (
        <TaskMoveSetupStripView
          destinationLabel={destinationLabel}
          model={model}
          actions={actions}
        />
      )}
    />
  );
}

type SetupRender = (
  model: TaskMovePostMoveSetupModel,
  actions: TaskMoveSetupStripActions,
  destinationLabel: string,
) => ReactNode;

export function TaskMoveSetup(props: {
  readonly epicId: string;
  readonly render: SetupRender;
  readonly forMove?: string;
}): ReactNode {
  const { epicId } = props;
  const viewerId = useCloudChatViewerId();
  const candidate = useSetupCandidate(epicId, viewerId, props.forMove);
  if (candidate === null) return null;
  return (
    <TaskMoveSetupStripActive
      epicId={epicId}
      viewerId={viewerId}
      candidate={candidate}
      render={props.render}
    />
  );
}

function TaskMoveSetupStripActive(props: {
  readonly epicId: string;
  readonly viewerId: string;
  readonly candidate: SetupCandidate;
  readonly render: SetupRender;
}): ReactNode {
  const { epicId, viewerId, candidate } = props;
  const dismissRecord = useTaskMoveSetupStore((state) => state.dismiss);
  const source = useActiveSetupSource(candidate);
  const livePausedThreads = useLivePausedThreads(epicId, viewerId, source);

  const destinationSetup = useTaskMoveDestinationSetup({
    environmentId: source.destinationEnvironmentId,
    destinationKind: source.destinationKind,
    enabled: hasCapturedDependencies(source.record),
  });

  const projectedChats = useMaybeEpicStore((state) => state.chats.byId, null);
  const { completed, record } = source;
  const botLookup = useMemo(
    () => buildBotLookupMap(completed, projectedChats),
    [completed, projectedChats],
  );

  const { openTile } = useEpicTileNavigation();

  const openDestinationSettings = useCallback(
    (section: "secrets" | "mcp-servers") => {
      useSettingsEnvironmentPickStore
        .getState()
        .setPick(
          settingsPickForDestination(
            source.destinationKind,
            source.destinationEnvironmentId,
          ),
        );
      navigateToSettingsSection(section);
    },
    [source.destinationEnvironmentId, source.destinationKind],
  );

  const openBot = useCallback(
    (chatId: string) =>
      openBotTile({ epicId, chatId, botLookup, completed, record, openTile }),
    [botLookup, completed, epicId, openTile, record],
  );

  const openBotSettingsAction = useCallback(
    (
      item: Extract<PostMoveSetupItem, { readonly kind: "paused-binding" }>,
      opener: HTMLElement,
    ) => {
      const projectedOwner =
        getOpenEpicRegistry().peek(epicId)?.store.getState().chats.byId[
          item.chatId
        ]?.userId ?? null;
      const botOwnerKey =
        projectedOwner ?? ownerKeyFromCompleted(completed, record);
      if (botOwnerKey === null) return;
      openUsageBotSettings(
        {
          taskId: epicId,
          botChatId: item.chatId,
          botOwnerKey,
        },
        item.isChannel ? "channels" : "triggers",
        opener,
      );
    },
    [completed, epicId, record],
  );

  const model = buildPostMoveSetup({
    snapshot: source.record?.snapshot ?? null,
    pausedThreads: livePausedThreads,
    botLookup,
    destination: {
      label: source.destinationLabel,
      kind: source.destinationKind,
      canEdit: destinationSetup.access.canEdit,
      transportReadOnly: destinationSetup.access.transportReadOnly,
      targetHostLabel: source.targetHostLabel,
      targetIsSandbox: source.targetIsSandbox,
      secretsReachComputers: destinationSetup.secretsReachComputers,
    },
    destinationSecrets: destinationSetup.secrets,
    destinationConnectors: destinationSetup.connectors,
  });

  return props.render(
    model,
    {
      onOpenSecrets: () => openDestinationSettings("secrets"),
      onOpenConnectors: () => openDestinationSettings("mcp-servers"),
      onOpenBot: openBot,
      onOpenBotSettings: openBotSettingsAction,
      onDismiss: () => {
        if (viewerId.length > 0) {
          dismissRecord(viewerId, epicId, source.moveId);
        }
      },
    },
    source.destinationLabel,
  );
}
