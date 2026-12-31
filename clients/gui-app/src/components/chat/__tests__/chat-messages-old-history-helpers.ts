import { act, fireEvent, render, screen, within } from "@testing-library/react";
import {
  installAnimationDouble,
  type AnimationDoubles,
} from "./animation-double";
import { QueryClient } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import type { ChatFindAdapter } from "@/components/chat/chat-find";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { UNRESOLVED_MEMBERS } from "@/lib/identity/member-directory";
import { getDefaultBindings } from "@/lib/keybindings/actions";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { forgetPendingHydrationRestore } from "@/stores/chats/chat-tab-pending-hydration-restore";
import type { ChatTabPersistenceIdentity } from "@/stores/chats/chat-tab-persistence-key";
import { evictChatTabStateForEpic } from "@/stores/chats/chat-tab-state-cache";
import type {
  ChatMessage,
  SubagentSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";
import {
  advanceLegendListFrames,
  installLegendListTestClock,
  installLegendListViewportMetrics,
  listItemShellFor,
  settleLegendList,
} from "./legend-list-test-environment";
import { makeMessageAt } from "./chat-message-fixtures";
import {
  SceneProviders,
  type SceneProps,
} from "./chat-messages-old-history-support";

export type { SceneProps } from "./chat-messages-old-history-support";

/**
 * What the `chat-messages-old-history-*` suites share besides the scene's
 * components (`chat-messages-old-history-support.tsx`): the transcript of a bot
 * made before bots in tasks, its builders, and the mount and environment
 * helpers.
 */

export const EPIC_ID = "epic-fold";
export const HOST = "host-fold";
export const BOT = "bot-fold";

export function sendTool(id: string, message: string): ToolSegment {
  return {
    id,
    kind: "tool",
    toolName: "mcp__traycer_a2a__traycer_send_message",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message,
      responseId: `${id}-response`,
      expectReply: false,
    },
    managedCommand: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    status: "completed",
    isStreaming: false,
    endState: null,
    stopped: false,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    startedAt: 1,
    durationMs: null,
    parentId: null,
  };
}

/** A subagent's card holding `children`, as the full transcript draws one. */
export function subagentHolding(
  id: string,
  children: SubagentSegment["children"],
): SubagentSegment {
  return {
    id,
    kind: "subagent",
    name: "Deck worker",
    agentType: "worker",
    task: "Update slides",
    progressUpdates: [],
    result: null,
    isStreaming: false,
    endState: null,
    stopped: false,
    startedAt: 1,
    durationMs: null,
    spawnToolCallId: null,
    parentId: null,
    workflowMeta: null,
    toolImageResults: [],
    children,
  };
}

/** A subagent's card holding one send to the person. */
export function subagentWithSend(
  id: string,
  sendId: string,
  message: string,
): SubagentSegment {
  return subagentHolding(id, [sendTool(sendId, message)]);
}

export function userRow(
  index: number,
  content: string,
  createdAt: number,
): ChatMessage {
  return { ...makeMessageAt(index, "user", createdAt), content };
}

export function proseRow(
  index: number,
  prose: string,
  createdAt: number,
  running: boolean,
): ChatMessage {
  return {
    ...makeMessageAt(index, "assistant", createdAt),
    completedAt: running ? null : createdAt + 1,
    runState: running ? "running" : null,
    segments: [
      {
        id: `prose-${String(index)}`,
        kind: "text",
        markdown: prose,
        isStreaming: running,
      },
    ],
  };
}

export function bubbleRow(
  index: number,
  text: string,
  createdAt: number,
  running: boolean,
): ChatMessage {
  return {
    ...makeMessageAt(index, "assistant", createdAt),
    completedAt: running ? null : createdAt + 1,
    runState: running ? "running" : null,
    segments: [sendTool(`send-${String(index)}`, text)],
  };
}

/** Her first message since the update is `message-2`; every row before it is old. */
export const HER_MESSAGE = "message-2";
export const CUT_AT = 5_000;
export const UNFOLDED: ChatOldHistory = { version: 1, state: "unfolded" };
export const FOLDED: ChatOldHistory = {
  version: 1,
  state: "folded",
  messageId: HER_MESSAGE,
  at: CUT_AT,
};

export const OLD_ROWS: readonly ChatMessage[] = [
  userRow(0, "Old question", 100),
  proseRow(1, "Old answer prose", 200, false),
];
export const TRANSCRIPT: readonly ChatMessage[] = [
  ...OLD_ROWS,
  userRow(2, "Her new message", CUT_AT),
  bubbleRow(3, "New bubble reply", 5_100, false),
];

export interface Mounted {
  readonly update: (patch: Partial<SceneProps>) => void;
}

export function mount(initial: SceneProps): Mounted {
  return mountChat(initial, "bot");
}

export function mountChat(
  initial: SceneProps,
  chatKind: "bot" | "agent",
): Mounted {
  warmEpic(EPIC_ID, [
    chatProjection(BOT, {
      title: "Old bot",
      userId: "me",
      hostId: HOST,
      chatKind,
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("the task is not warm");
  handleHostIds.set(handle, HOST);
  const client = new QueryClient();
  const jsx = (props: SceneProps): ReactElement =>
    createElement(SceneProviders, { client, handle, scene: props });
  let current = initial;
  const result = render(jsx(current));
  return {
    update: (patch) => {
      current = { ...current, ...patch };
      result.rerender(jsx(current));
    },
  };
}

/** {@link mount} in a tile that offers find, and the adapter the list registers. */
export function mountWithFind(
  initial: SceneProps,
): Mounted & { readonly adapter: () => ChatFindAdapter } {
  let registered: ChatFindAdapter | null = null;
  const mounted = mount({
    ...initial,
    tileFind: {
      tileInstanceId: "instance-fold",
      registerAdapter: (adapter) => {
        // A chat's list registers only its own ChatFindAdapter.
        registered = adapter as ChatFindAdapter;
        return () => {
          if (registered === adapter) registered = null;
        };
      },
    },
  });
  return {
    ...mounted,
    adapter: () => {
      if (registered === null) throw new Error("the list registered no find");
      return registered;
    },
  };
}

function noViewportReport(): void {}

const NO_WORKER_CHANGES: SceneProps["workerSkillChanges"] = [];

export function scene(
  oldHistory: ChatOldHistory | null,
  messages: readonly ChatMessage[],
): SceneProps {
  return {
    epicId: EPIC_ID,
    chatId: BOT,
    hostId: HOST,
    windowedHostId: null,
    onFindReadOrdinalChange: () => undefined,
    oldHistory,
    messages,
    workerSkillChanges: NO_WORKER_CHANGES,
    scrollRequest: null,
    boundWhenWindowed: false,
    transcriptWindow: null,
    heightCap: null,
    courierSkin: true,
    teamChat: false,
    teammateChat: false,
    visible: true,
    getMessageActions: null,
    tileFind: null,
    members: UNRESOLVED_MEMBERS,
    onVisibleOrdinalRangeChange: noViewportReport,
    onRowsDrawn: null,
  };
}

export function rowOf(messageId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    `[data-message-id="${messageId}"][data-row-key]`,
  );
}

/** The list's own container of a row: the node the list keeps while the row inside it is redrawn. */
export function shellOf(messageId: string): HTMLElement | null {
  const row = rowOf(messageId);
  return row === null ? null : listItemShellFor(row);
}

export function foldToggle(): HTMLElement {
  return within(screen.getByTestId("old-history-fold")).getByRole("button");
}

export async function settle(): Promise<void> {
  await settleLegendList();
}

export async function scrollAwayFromEnd(): Promise<void> {
  const node = screen.getByTestId("chat-messages-scroll");
  await act(async () => {
    node.scrollTop = 0;
    fireEvent.scroll(node);
    await advanceLegendListFrames(1);
  });
}

/** The turn rail's list, opened: one label per entry, in order. */
export function railEntries(): string[] {
  fireEvent.mouseEnter(
    screen.getByRole("group", { name: "Message minimap controls" }),
  );
  return Array.from(
    screen
      .getByTestId("chat-turn-minimap-card")
      .querySelectorAll("[data-minimap-list-row]"),
    (row) => row.textContent,
  );
}

export function newReplyPillShown(): boolean {
  return (
    screen.queryByRole("button", { name: "New reply, jump to latest" }) !== null
  );
}

/** Before each case: the list's test clock and viewport, the stores a list reads, and the host's thread creation. */
export function installOldHistoryEnvironment(): void {
  animations = installAnimationDouble();
  installLegendListTestClock();
  installLegendListViewportMetrics();
  useKeybindingStore.setState({ bindings: getDefaultBindings() });
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  useSettingsStore.setState({ quoteReplyEnabled: false });
  recordNegotiatedHostManifest(HOST, {
    "epic.createChat": { major: 1, minor: 6 },
  });
}

/**
 * jsdom has no Web Animations, which the divider's arrival calls: the case
 * has a double for them, put back after.
 */
let animations: AnimationDoubles | null = null;

/** After each case. */
export function cleanUpOldHistoryEnvironment(): void {
  animations?.restore();
  animations = null;
  coolAllEpics();
  resetNegotiatedManifests();
  // A saved reading position outlives its mount: the next case starts clean.
  evictChatTabStateForEpic(EPIC_ID);
  forgetPendingHydrationRestore(sceneIdentity(HOST));
  forgetPendingHydrationRestore(sceneIdentity(null));
}

/**
 * The tab identity the scene's list saves and reads its reading position
 * under. A bot's conversation, drawn under the courier skin, keeps its
 * positions under keys of their own. The scene binds no host on the windowed
 * line (`hostId` null) and `HOST` on the legacy one.
 */
export function sceneIdentity(
  hostId: string | null,
): ChatTabPersistenceIdentity {
  return {
    tileInstanceId: "courier:instance-fold",
    epicId: EPIC_ID,
    chatId: `courier:${BOT}`,
    hostId,
  };
}
