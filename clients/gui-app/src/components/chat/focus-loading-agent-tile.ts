import { useSyncExternalStore } from "react";
import {
  openAgreesWithHeldExpectation,
  publicIdsEqual,
  readChatOpenExpectation,
  subscribeChatOpenExpectations,
} from "@/lib/chats/chat-open-expectations";
import {
  readChatTileSurfaceMounted,
  readChatTileSurfaceOwner,
  readMountedChatTileBinding,
  subscribeChatTileSurface,
  subscribeMountedChatTileBindings,
  type MountedChatTileBinding,
} from "@/lib/chats/chat-tile-surface-owner";
import type { TileOpenModifiers } from "@/lib/canvas/tile-open/intent";
import { canvasOfChat } from "@/lib/bots-in-tasks/assistant-screen";
import { readAssistantTaskId } from "@/hooks/epic/use-is-assistant-task";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { getCurrentNestedFocusTarget } from "@/lib/epic-nested-focus-route";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";
import {
  chatTileSessionStillServes,
  subscribeChatSessionRegistry,
} from "@/lib/registries/chat-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes, findPaneById } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ReferencedAgent } from "@traycer/protocol/host/agent/reference";
import { listedAgentMatch, listedAgentMatchIn } from "./located-agent-open";
import { agentOpenTaskServed } from "./agent-artifact-record-hold";
import { listedOwnersOf } from "./use-listed-chat-rows";

interface LoadingFocusTarget {
  readonly tabId: string;
  readonly paneId: string;
  readonly binding: MountedChatTileBinding;
  readonly token: string | null;
}

/** The agent's tile open in the visible header: `loading` is null while nothing is mounted for it. */
interface OpenTileTarget {
  readonly tabId: string;
  readonly paneId: string;
  readonly instanceId: string;
  readonly loading: Pick<LoadingFocusTarget, "binding" | "token"> | null;
}

interface FocusLoadingAgentInput {
  readonly agent: ReferencedAgent;
  readonly task: OpenEpicStoreHandle;
  readonly taskHostId: string;
  readonly navigate: NavigateNestedFocus;
}

const listeners = new Set<() => void>();
let mismatchInstanceId: string | null = null;
let activeCheck: {
  readonly target: LoadingFocusTarget;
  readonly agent: ReferencedAgent;
  readonly stop: () => void;
} | null = null;

function setMismatch(instanceId: string | null): void {
  if (mismatchInstanceId === instanceId) return;
  mismatchInstanceId = instanceId;
  for (const listener of [...listeners]) listener();
}

function subscribeMismatch(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAgentChipIdentityMismatch(instanceId: string): boolean {
  return useSyncExternalStore(
    subscribeMismatch,
    () => mismatchInstanceId === instanceId,
    () => false,
  );
}

function currentBinding(
  binding: MountedChatTileBinding,
  token: string | null,
): boolean {
  const { occurrence, handle, address } = binding;
  return (
    readMountedChatTileBinding(occurrence.instanceId) === binding &&
    (readChatOpenExpectation(occurrence)?.token ?? null) === token &&
    chatTileSessionStillServes({
      ...occurrence,
      address,
      handle,
      expectationToken: token,
    })
  );
}

function namesOccurrence(
  ref: EpicCanvasTileRef | undefined,
  occurrence: MountedChatTileBinding["occurrence"],
): boolean {
  return (
    ref?.type === "chat" &&
    ref.id === occurrence.chatId &&
    ref.hostId === occurrence.hostId &&
    ref.ownerUserId === occurrence.ownerTag
  );
}

function loadingBinding(
  ref: EpicCanvasTileRef,
  agent: ReferencedAgent,
): OpenTileTarget["loading"] {
  const binding = readMountedChatTileBinding(ref.instanceId);
  if (binding === null || !namesOccurrence(ref, binding.occurrence))
    return null;
  const { occurrence } = binding;
  if (occurrence.epicId !== agent.identity.taskId) return null;
  const expectation = readChatOpenExpectation(occurrence);
  if (
    !openAgreesWithHeldExpectation(expectation?.expected ?? null, {
      ownerUserId: agent.identity.ownerUserId,
      publicId: agent.publicId,
    })
  )
    return null;
  const stream = binding.handle.store.getState();
  const token = expectation?.token ?? null;
  if (
    stream.connectionStatus === "closed" ||
    stream.fatalClose !== null ||
    stream.poolChatIdentityMismatch ||
    (stream.connectionStatus === "open" &&
      stream.snapshotLoaded &&
      stream.transcriptBaselineEpoch === stream.connectionEpoch) ||
    !currentBinding(binding, token)
  )
    return null;
  return { binding, token };
}

/**
 * What a selection of the tile starts from: its loading body, null for a tile
 * with no body mounted, as one the app restored and has not shown yet, or
 * undefined when it may not be selected this way.
 */
function selectionStart(
  ref: EpicCanvasTileRef,
  agent: ReferencedAgent,
): OpenTileTarget["loading"] | undefined {
  const loading = loadingBinding(ref, agent);
  if (loading !== null) return loading;
  const { taskId, chatId, ownerUserId } = agent.identity;
  const held = readChatOpenExpectation({
    epicId: taskId,
    chatId,
    hostId: agent.ownerHostId,
  });
  return readMountedChatTileBinding(ref.instanceId) === null &&
    !readChatTileSurfaceMounted(ref.instanceId) &&
    openAgreesWithHeldExpectation(held?.expected ?? null, {
      ownerUserId,
      publicId: agent.publicId,
    })
    ? null
    : undefined;
}

function findTarget(
  input: Omit<FocusLoadingAgentInput, "navigate">,
): OpenTileTarget | null {
  const { agent, task, taskHostId } = input;
  const { taskId: epicId, chatId, ownerUserId } = agent.identity;
  const state = useEpicCanvasStore.getState();
  const tabId = state.activeTabId;
  if (
    tabId === null ||
    !state.openTabOrder.includes(tabId) ||
    state.tabsById[tabId]?.epicId !== epicId ||
    task.epicId !== epicId ||
    !agentOpenTaskServed(task) ||
    listedAgentMatchIn(task, agent, taskHostId) !== "same"
  )
    return null;
  const canvas = state.canvasByTabId[tabId];
  if (canvas === undefined) return null;
  const occupants = Object.values(canvas.tilesByInstanceId).filter(
    (ref) =>
      ref?.type === "chat" &&
      ref.id === chatId &&
      ref.hostId === agent.ownerHostId,
  );
  const ref = occupants.length === 1 ? occupants[0] : undefined;
  if (
    ref?.type !== "chat" ||
    (ref.ownerUserId !== undefined && ref.ownerUserId !== ownerUserId)
  ) {
    return null;
  }
  const pane = collectPanes(canvas.root).find((candidate) =>
    candidate.tabInstanceIds.includes(ref.instanceId),
  );
  const loading = selectionStart(ref, agent);
  if (pane === undefined || loading === undefined) return null;
  return { tabId, paneId: pane.id, instanceId: ref.instanceId, loading };
}

/**
 * The agent's own tile, open in the header `tabId` while it is in front but
 * showing nothing yet, with no body mounted or one that has loaded nothing, or
 * `null`: what an open by address selects, to be judged once it shows
 * something ({@link observeOpenedAgentTile}). A body that had loaded and is
 * connecting again is not one: that open waits for it.
 */
export function pendingAgentTileIn(
  tabId: string,
  agent: ReferencedAgent,
  task: OpenEpicStoreHandle,
  fallbackHostId: string | null,
): string | null {
  const taskHostId = getEpicSessionHandleHostId(task) ?? fallbackHostId;
  if (agent.publicId === null || taskHostId === null) return null;
  const target = findTarget({ agent, task, taskHostId });
  if (target?.tabId !== tabId) return null;
  const shown = target.loading?.binding.handle.store.getState().snapshotLoaded;
  return shown === true ? null : target.instanceId;
}

function stillSelected(target: LoadingFocusTarget): boolean {
  const state = useEpicCanvasStore.getState();
  const { occurrence } = target.binding;
  const canvas = canvasOfChat(state, target.tabId, occurrence.chatId);
  if (
    state.activeTabId !== target.tabId ||
    !state.openTabOrder.includes(target.tabId) ||
    state.tabsById[target.tabId]?.epicId !== occurrence.epicId ||
    canvas?.activePaneId !== target.paneId ||
    !namesOccurrence(
      canvas.tilesByInstanceId[occurrence.instanceId],
      occurrence,
    )
  )
    return false;
  const pane = findPaneById(canvas.root, target.paneId);
  return (
    pane?.activeTabId === occurrence.instanceId &&
    currentBinding(target.binding, target.token)
  );
}

function observeSelection(
  input: Pick<FocusLoadingAgentInput, "agent" | "task" | "taskHostId">,
  target: LoadingFocusTarget,
): void {
  activeCheck?.stop();
  const { agent, task, taskHostId } = input;
  const taskRegistry = getOpenEpicRegistry();
  const { occurrence } = target.binding;
  const { ownerTag, instanceId } = occurrence;
  // The lane's answer for the chat id is kept current while the check runs.
  const releaseRecord = task.holdArtifactRecord(agent.identity.chatId);
  const stop = (): void => {
    for (const unsubscribe of subscriptions) unsubscribe();
    releaseRecord();
    if (activeCheck?.stop !== stop) return;
    activeCheck = null;
    setMismatch(null);
  };
  const evaluate = (): void => {
    if (
      taskRegistry.peek(task.epicId) !== task ||
      !stillSelected(target) ||
      target.binding.handle.store.getState().fatalClose !== null
    ) {
      stop();
      return;
    }
    const owner = readChatTileSurfaceOwner({
      ...occurrence,
      ownerUserId: ownerTag,
    });
    if (owner === null) return;
    const listed = task.store.getState();
    const match = listedAgentMatch(
      listed,
      agent,
      taskHostId,
      task.pinnedArtifactRecordIn(listed, agent.identity.chatId),
    );
    if (owner !== agent.identity.ownerUserId || match === "public-id-changed") {
      setMismatch(instanceId);
      return;
    }
    const publicId = agent.publicId;
    if (
      publicId !== null &&
      match === "same" &&
      listedOwnersOf(listed, occurrence.chatId).some(
        (row) =>
          typeof row.publicId === "string" &&
          publicIdsEqual(row.publicId, publicId),
      )
    )
      setMismatch(null);
  };
  const subscriptions = [
    useEpicCanvasStore.subscribe(evaluate),
    useAuthStore.subscribe(evaluate),
    subscribeChatSessionRegistry(evaluate),
    subscribeChatOpenExpectations(evaluate),
    subscribeChatTileSurface(evaluate),
    subscribeMountedChatTileBindings(evaluate),
    target.binding.handle.store.subscribe(evaluate),
    taskRegistry.subscribe(evaluate),
    task.store.subscribe(evaluate),
    task.subscribeArtifactRecords(evaluate),
  ];
  activeCheck = { target, agent, stop };
  evaluate();
}

export function observeOpenedAgentTile(
  task: OpenEpicStoreHandle,
  agent: ReferencedAgent,
  instanceId: string,
): void {
  const tabId = useEpicCanvasStore.getState().activeTabId;
  if (tabId === null) return;
  const taskHostId = getEpicSessionHandleHostId(task) ?? agent.ownerHostId;
  const stop = () => {
    offCanvas();
    offBindings();
  };
  const read = () => {
    const state = useEpicCanvasStore.getState();
    const canvas = canvasOfChat(state, tabId, agent.identity.chatId);
    const focused =
      canvas === undefined ? null : getCurrentNestedFocusTarget(canvas);
    if (state.activeTabId !== tabId || focused?.tileInstanceId !== instanceId) {
      stop();
      return;
    }
    const binding = readMountedChatTileBinding(instanceId);
    if (binding === null) return;
    stop();
    const token = readChatOpenExpectation(binding.occurrence)?.token ?? null;
    observeSelection(
      { agent, task, taskHostId },
      { tabId, paneId: focused.paneId, binding, token },
    );
  };
  const offCanvas = useEpicCanvasStore.subscribe(read);
  const offBindings = subscribeMountedChatTileBindings(read);
  read();
}

function isRepeatedSelection(
  target: LoadingFocusTarget,
  agent: ReferencedAgent,
): boolean {
  const pending = activeCheck;
  return (
    pending !== null &&
    pending.target.binding === target.binding &&
    pending.target.token === target.token &&
    pending.agent.identity.ownerUserId === agent.identity.ownerUserId &&
    pending.agent.publicId === agent.publicId &&
    stillSelected(target)
  );
}

/**
 * Selects an existing live occurrence with the same command as its pane tab.
 * The assistant's chats are not tabs of a pane: the open places them.
 */
export function focusLoadingAgentTile(args: {
  readonly agent: ReferencedAgent;
  readonly task: OpenEpicStoreHandle | null;
  readonly canvasHostId: string | null;
  readonly modifiers: TileOpenModifiers;
  readonly navigate: NavigateNestedFocus;
}): boolean {
  const { agent, task, canvasHostId, modifiers, navigate } = args;
  if (
    agent.publicId === null ||
    task === null ||
    agent.identity.taskId === readAssistantTaskId() ||
    opensWithModifier(modifiers)
  )
    return false;
  const taskHostId = getEpicSessionHandleHostId(task) ?? canvasHostId;
  if (taskHostId === null) return false;
  const input = { agent, task, taskHostId, navigate };
  const target = findTarget(input);
  if (target === null) {
    activeCheck?.stop();
    return false;
  }
  const { tabId, paneId, instanceId, loading } = target;
  const selection = loading === null ? null : { tabId, paneId, ...loading };
  if (selection !== null && isRepeatedSelection(selection, agent)) return true;
  const focused = input.navigate(
    input.task.epicId,
    tabId,
    () => {
      const current = findTarget(input);
      if (
        current?.instanceId !== instanceId ||
        current.tabId !== tabId ||
        current.paneId !== paneId ||
        current.loading?.binding !== loading?.binding ||
        current.loading?.token !== loading?.token
      ) {
        return null;
      }
      return useEpicCanvasStore
        .getState()
        .prepareSetActiveTileTabFocusTarget(tabId, paneId, instanceId);
    },
    "user",
  );
  if (focused?.tileInstanceId !== instanceId) return true;
  if (selection === null) observeOpenedAgentTile(task, agent, instanceId);
  else observeSelection(input, selection);
  return true;
}

function opensWithModifier(modifiers: TileOpenModifiers): boolean {
  return modifiers.middle || modifiers.shift || modifiers.alt;
}
