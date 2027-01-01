import {
  bodySeam,
  BOT,
  doc,
  endDraftTileCase,
  EPIC,
  HOST,
  locks,
  mountDraftTile,
  startDraftTileCase,
  USER,
  type MountedTileRig,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  CreateChatRequestV18,
  CreateChatResponseV18,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { untilClockless } from "@/__tests__/until-clockless";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { forgetSentText } from "@/lib/bots-in-tasks/sent-draft-box";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { readComposerDraftSnapshot } from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  closeSentDraft,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  editChatDraft,
  useChatDrafts,
} from "@/stores/task-bots/chat-draft-store";

// These cases exercise the handoff, including workspace resolution, but
// never interact with the folder picker before Send.
vi.mock(
  "@/components/home/host-workspace-selector/host-workspace-selector",
  () => ({
    ActiveHostWorkspaceControls: () => null,
    HostWorkspaceSelector: () => null,
  }),
);

const toasts = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast: toasts.error,
}));

export { toasts };

/** `epic.createChat` calls, each answered by the test. */
export function heldCreates(): {
  readonly requests: CreateChatRequestV18[];
  readonly answers: ReadonlyArray<PromiseWithResolvers<CreateChatResponseV18>>;
  readonly handlers: MockHandlerMap<HostRpcRegistry>;
} {
  const requests: CreateChatRequestV18[] = [];
  const answers = [
    Promise.withResolvers<CreateChatResponseV18>(),
    Promise.withResolvers<CreateChatResponseV18>(),
    Promise.withResolvers<CreateChatResponseV18>(),
  ];
  return {
    requests,
    answers,
    handlers: {
      "epic.createChat": (request) => {
        requests.push(request);
        return answers[requests.length - 1].promise;
      },
    },
  };
}

/** A draft holding "sent words", with Send pressed and the create unanswered. */
export async function sendWords() {
  const creates = heldCreates();
  const rig = await mountDraftTile(
    (created) => editChatDraft(created, { content: doc("sent words") }),
    [],
    creates.handlers,
  );
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await untilClockless(() => creates.requests.length === 1);
  return { ...rig, creates };
}

export function type(content: JsonContent): void {
  act(() => {
    bodySeam.latestProps?.onDocumentChange(content, { from: 1, to: 1 });
  });
}

export function blocks(...texts: ReadonlyArray<string>): JsonContent {
  return {
    type: "doc",
    content: texts.flatMap((text) => doc(text).content ?? []),
  };
}

/** What each mounted copy's box holds. */
export function boxes(): ReadonlyArray<string | null> {
  return screen.getAllByTestId("draft-box").map((box) => box.textContent);
}

/** The sent chat's row reaching the task, which lets its tab become the chat. */
export function chatArrives(chatId: string): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC);
  if (handle === null) throw new Error("the task is not warm");
  act(() => {
    handle.store.setState((state) => ({
      chats: {
        allIds: [...state.chats.allIds, chatId],
        byId: {
          ...state.chats.byId,
          [chatId]: chatProjection(chatId, {
            hostId: HOST,
            userId: USER,
            ownedByViewer: true,
            chatKind: "thread",
            threadOf: BOT,
            parentId: BOT,
            title: "Sent",
          }),
        },
      },
    }));
  });
}

export function tilesOf(tabId: string) {
  return Object.values(
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ?? {},
  );
}

export function composerContent(chatId: string): JsonContent {
  return readComposerDraftSnapshot({ epicId: EPIC, chatId }).content;
}

/** No send holds its draft; a tab keeps its turn to hand over for longer. */
export function sendLocksFree(): boolean {
  return (locks?.heldNames() ?? []).every((name) =>
    name.startsWith("traycer-chat-draft-hand-over:"),
  );
}

function storeRefusal(chatId: string): CreateChatResponseV18 {
  return {
    chatId,
    refusal: {
      kind: "local-store-unavailable",
      message: "The store is closed.",
      remedy: "Reopen it.",
    },
  };
}

export async function answerRefused(
  answer: PromiseWithResolvers<CreateChatResponseV18>,
  chatId: string,
): Promise<void> {
  await act(async () => {
    answer.resolve(storeRefusal(chatId));
    await untilClockless(sendLocksFree);
  });
}

export async function answerCreated(
  answer: PromiseWithResolvers<CreateChatResponseV18>,
  chatId: string,
): Promise<void> {
  await act(async () => {
    answer.resolve({ chatId, resolution: "created" });
    await untilClockless(sendLocksFree);
  });
}

export async function draftRemoved(draftId: string): Promise<void> {
  await act(async () => {
    await untilClockless(
      () => useChatDrafts.getState().get(draftId) === undefined,
    );
  });
}

/** Lets the 150 ms save of the box run. */
export async function saveDebounce(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(150);
  });
}

/** A page reload forgets the send this window had under way, and its locks. */
export function reloadPage(rig: MountedTileRig): void {
  locks?.release([rig.draft.id]);
  forgetSentText(rig.draft.id);
  act(() => {
    closeSentDraft(rig.draft.id);
  });
  rig.reload();
}

/** Writes the draft without this window's store and box hearing of it. */
export async function inAnotherWindow(
  draftId: string,
  write: (row: MountedTileRig["draft"]) => Promise<unknown>,
): Promise<void> {
  const seen = useChatDrafts.getState();
  const row = seen.get(draftId);
  if (row === undefined) throw new Error("expected the draft");
  await act(async () => {
    await write(row);
    useChatDrafts.setState(seen, true);
  });
}

export async function editInAnotherWindow(
  draftId: string,
  content: JsonContent,
): Promise<void> {
  await inAnotherWindow(draftId, (row) => editChatDraft(row, { content }));
}

beforeEach(() => {
  startDraftTileCase();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  endDraftTileCase();
  useAgentActivityStore.getState().resetHost(HOST);
  useInitialChatHandoffStore.getState().resetForTests();
});

/** Runs `then` as the next `method` request of a draft transaction is made. */
export function atNextRequest(method: "get" | "delete", then: () => void) {
  const spy = vi
    .spyOn(IDBObjectStore.prototype, method)
    .mockImplementationOnce(function (this: IDBObjectStore, key) {
      spy.mockRestore();
      then();
      return this[method](key);
    });
  return spy;
}
