import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { useStore } from "zustand";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { ChatDockLineSegment } from "@/components/chat/chat-dock-compact-strip";
import { ChatBlockNavigationAnchor } from "@/components/chat/chat-navigation-highlight";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { useChatDockOpenStore } from "@/stores/chats/chat-dock-open-store";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import {
  choiceField,
  inputRequest,
  OWNER_ACCESS,
  openRequestSession,
  permissionRequest,
  questionInput,
  REQUEST_IDS,
  seatRequests,
  type InputRequest,
  type RequestSession,
} from "@/stores/chats/__tests__/request-test-support";
import { __resetHostNotificationsStoreForTests } from "@/stores/notifications/host-notifications-store";
import {
  EPIC,
  EpicSession,
  holdSession,
  PARENT,
  requestRow,
  setRequests,
  seedRows,
  warmTree,
  warmTreeWithWorkers,
} from "./child-request-support";

const mocks = vi.hoisted<{
  own: ChatSessionStoreHandle | null;
  phone: boolean;
  childHandles: Map<string, ChatSessionStoreHandle>;
}>(() => ({ own: null, phone: false, childHandles: new Map() }));

vi.mock("@/components/chat/segments/use-approval-settings-reach", () => ({
  useApprovalSettingsReach: () => ({ canOpenJudge: true, canDraftRule: true }),
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => mocks.phone,
}));
vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import("@/lib/registries/chat-session-registry")
    >();
  return {
    ...original,
    useExistingChatSessionHandle: (
      epicId: string,
      chatId: string,
      hostId: string | null,
    ) => {
      const held = original.useExistingChatSessionHandle(
        epicId,
        chatId,
        hostId,
      );
      return chatId === REQUEST_IDS.chatId ? mocks.own : held;
    },
    useChatSessionHandle: (chatId: string) =>
      mocks.childHandles.get(chatId) ?? null,
  };
});
vi.mock("@/lib/bots-in-tasks/use-set-aside-chat", () => ({
  useSetAsideChat: () => false,
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: () => undefined }),
}));
vi.mock("@/hooks/epic/use-epic-agent-open-ref", () => ({
  useEpicAgentOpenRef: () => () => ({}),
}));
vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Priya",
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: () => undefined }),
}));

import { ChildRequestSlot } from "@/components/chat/open-requests-bar";
import { OpenRequestsReader } from "@/components/chat/open-requests-reader";
import {
  OpenRequestsShownContext,
  useOpenRequestsShown,
  useOpenRequestsShownSlot,
  useStandingChild,
} from "@/components/chat/open-requests-shown";

function question(id: string, title: string): InputRequest {
  return inputRequest(
    id,
    questionInput(title, [choiceField(id, { pick: null })]),
    {},
  );
}

const CURRENCY = question("currency", "Currency");
const REGION = question("region", "Region");
const ACCOUNT = question("account", "Account");
const DEPLOY = question("deploy", "Deploy");
const SIGNOFF = question("signoff", "Signoff");
const QUESTIONS = [CURRENCY, REGION, ACCOUNT, DEPLOY, SIGNOFF] as const;

let session: RequestSession;

function resetStores(): void {
  useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
  useChatDockOpenStore.setState({
    openByChat: new Map(),
    queueCollapsedByHostChat: new Map(),
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  session = openRequestSession(true);
  mocks.own = session.handle;
  mocks.phone = false;
  mocks.childHandles.clear();
  resetStores();
});

afterEach(() => {
  cleanup();
  session.handle.dispose();
  mocks.own = null;
  mocks.childHandles.clear();
  disposeAllChatSessions();
  coolAllEpics();
  __resetHostNotificationsStoreForTests();
  resetStores();
  vi.useRealTimers();
});

function SurfaceProbe(): ReactNode {
  const standing = useStandingChild();
  const shown = useOpenRequestsShown();
  if (shown === null) return null;
  const child = shown.line.list === null ? standing : null;
  return (
    <>
      {child === null ? null : <ChildRequestSlot entry={child} />}
      <ChatDockLineSegment section={shown.line.section} wordsShown />
      {shown.line.list}
    </>
  );
}

function QuestionBlock(props: { readonly request: InputRequest }): ReactNode {
  const pending = useStore(
    session.handle.store,
    (state) => state.pendingRequests,
  );
  const open = pending.some((request) => request.id === props.request.id);
  return (
    <ChatBlockNavigationAnchor blockId={props.request.blockId}>
      <section data-request-card>
        {open ? (
          <button type="button" onClick={() => answerAndSettle(props.request)}>
            Answer {props.request.id}
          </button>
        ) : (
          <p>Answered</p>
        )}
      </section>
    </ChatBlockNavigationAnchor>
  );
}

function Surface(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly children: ReactNode;
}): ReactNode {
  const slot = useOpenRequestsShownSlot(props.epicId, props.chatId);
  return (
    <OpenRequestsShownContext value={slot}>
      <OpenRequestsReader />
      {props.children}
      <div data-chat-lower-surfaces-overlay>
        <SurfaceProbe />
        <textarea aria-label="Message" />
      </div>
    </OpenRequestsShownContext>
  );
}

function scoped(epicId: string, chatId: string): ReactNode {
  return (
    <TooltipProvider>
      <ChatAttachmentScopeContext.Provider
        value={{
          epicId,
          chatId,
          hostId: "host-a",
          servingHostId: "host-a",
          computerOutOfReach: false,
          imageWaitsFor: null,
          hostVersion: null,
          client: null,
        }}
      >
        <div data-chat-pane>
          <Surface epicId={epicId} chatId={chatId}>
            {QUESTIONS.map((request) => (
              <QuestionBlock key={request.id} request={request} />
            ))}
          </Surface>
        </div>
      </ChatAttachmentScopeContext.Provider>
    </TooltipProvider>
  );
}

function seat(requests: ReadonlyArray<InputRequest>): void {
  act(() => {
    seatRequests(session, OWNER_ACCESS, requests);
  });
}

function renderOwn(requests: ReadonlyArray<InputRequest>): RenderResult {
  seat(requests);
  return render(scoped(REQUEST_IDS.epicId, REQUEST_IDS.chatId));
}

function chip(): HTMLElement {
  return screen.getByTestId("chat-dock-requests-chip");
}

function words(): string | null | undefined {
  return chip().querySelector("[data-segment-words]")?.textContent;
}

function press(name: string): void {
  fireEvent.click(screen.getByRole("button", { name }));
}

function answerHere(request: InputRequest): void {
  act(() => {
    session.handle.store.getState().requestAnswer(request.id, null);
  });
}

/** The host turns our answer down: somebody else was first. */
function refuseAnswer(request: InputRequest): void {
  const action = session.sent
    .filter(
      (frame) =>
        frame.kind === "requestAnswer" && frame.requestId === request.id,
    )
    .at(-1);
  if (action?.kind !== "requestAnswer") throw new Error("answer was not sent");
  act(() => {
    session.callbacks().onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      ...REQUEST_IDS,
      clientActionId: action.clientActionId,
      action: "requestAnswer",
      status: "rejected",
      reason: "Someone else answered first",
      code: "REQUEST_ALREADY_SETTLED",
      backgroundStopTaskIds: [],
      token: null,
    });
  });
}

function answerAndSettle(request: InputRequest): void {
  answerHere(request);
  seat(
    session.handle.store
      .getState()
      .pendingRequests.filter((pending) => pending.id !== request.id)
      .filter((pending): pending is InputRequest => pending.kind === "input"),
  );
}

function wait(milliseconds: number): void {
  act(() => {
    vi.advanceTimersByTime(milliseconds);
  });
}

function jumpedTo(chatId: string) {
  return useChatTranscriptJumpStore.getState().requestsByChatId[
    chatTranscriptJumpKey("host-a", chatId)
  ]?.target;
}

function currentCard(blockId: string): HTMLElement {
  const card = document.querySelector<HTMLElement>(
    `[data-block-id="${blockId}"] [data-request-card]`,
  );
  if (card === null) throw new Error(`request card ${blockId} is missing`);
  return card;
}

function block(blockId: string): HTMLElement {
  const node = document.querySelector<HTMLElement>(
    `[data-block-id="${blockId}"]`,
  );
  if (node === null) throw new Error(`block ${blockId} is missing`);
  return node;
}

function rect(top: number, bottom: number): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    bottom,
    left: 0,
    right: 600,
    width: 600,
    height: bottom - top,
    toJSON: () => ({}),
  };
}

describe("stepping through open requests", () => {
  it("lands on one request per press and wraps at both ends without opening the list", () => {
    renderOwn(QUESTIONS.slice(0, 3));

    press("Next request");
    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: CURRENCY.blockId,
    });
    expect(words()).toBe("1 of 3");
    expect(screen.queryByTestId("open-requests-list")).toBeNull();

    press("Next request");
    expect(words()).toBe("2 of 3");
    press("Previous request");
    expect(words()).toBe("1 of 3");
    press("Previous request");
    expect(words()).toBe("3 of 3");
    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: ACCOUNT.blockId,
    });
  });

  it("opens the current row with the words and closes the list on a row pick", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    press("Next request");

    fireEvent.click(chip());
    const list = screen.getByTestId("open-requests-list");
    expect(
      within(list)
        .getByRole("button", { name: /Region/ })
        .getAttribute("aria-current"),
    ).toBe("true");
    fireEvent.click(within(list).getByRole("button", { name: /Account/ }));

    expect(screen.queryByTestId("open-requests-list")).toBeNull();
    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: ACCOUNT.blockId,
    });
    expect(words()).toBe("3 of 3");
  });

  it("keeps the answered card and 2 of 5 for 1200 ms, then lands on the next open request", () => {
    renderOwn(QUESTIONS);
    press("Next request");
    press("Next request");

    press("Answer region");

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: REGION.blockId,
    });
    expect(words()).toBe("2 of 5");
    expect(block(REGION.blockId).getAttribute("data-current-request")).toBe("");
    wait(1_199);
    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: REGION.blockId,
    });
    expect(words()).toBe("2 of 5");
    wait(1);
    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: ACCOUNT.blockId,
    });
    expect(words()).toBe("2 of 4");
  });

  it("does not move when another person settles the current request", () => {
    renderOwn(QUESTIONS);
    press("Next request");
    press("Next request");

    seat([CURRENCY, ACCOUNT, DEPLOY, SIGNOFF]);
    expect(words()).toBe("4 need you");
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: REGION.blockId,
    });
    expect(words()).toBe("4 need you");
  });

  it("does not move when the host rejects our answer because another person was first", () => {
    renderOwn(QUESTIONS);
    press("Next request");
    press("Next request");
    answerHere(REGION);
    refuseAnswer(REGION);
    seat([CURRENCY, ACCOUNT, DEPLOY, SIGNOFF]);
    expect(words()).toBe("4 need you");
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: REGION.blockId,
    });
    expect(words()).toBe("4 need you");
  });

  it("does not move when the host's rejection comes after the other person's answer", () => {
    renderOwn(QUESTIONS);
    press("Next request");
    press("Next request");
    answerHere(REGION);
    seat([CURRENCY, ACCOUNT, DEPLOY, SIGNOFF]);
    refuseAnswer(REGION);
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: REGION.blockId,
    });
    expect(words()).toBe("4 need you");
  });

  it("does not move while the message field has focus", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    press("Answer currency");
    screen.getByRole("textbox", { name: "Message" }).focus();
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: CURRENCY.blockId,
    });
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Message" }),
    );
    expect(words()).toBe("2 need you");
  });

  it("does not move while a field in an open shadow root has focus", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    press("Answer currency");
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "open" });
    const editor = document.createElement("input");
    shadow.append(editor);
    document.body.append(host);
    editor.focus();
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: CURRENCY.blockId,
    });
    expect(shadow.activeElement).toBe(editor);
    expect(words()).toBe("2 need you");
    host.remove();
  });

  it("leaves the answer in place when the request list opens and after it closes", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    press("Answer currency");
    fireEvent.click(chip());
    wait(1_200);
    expect(screen.getByTestId("open-requests-list")).toBeDefined();
    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: CURRENCY.blockId,
    });
    fireEvent.click(chip());
    wait(1_200);
    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: CURRENCY.blockId,
    });
  });

  it("stays put when another dock list opens and remains put after it closes", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    press("Answer currency");
    act(() => {
      useChatDockOpenStore
        .getState()
        .setWorkerList(REQUEST_IDS.epicId, REQUEST_IDS.chatId, {
          list: "working",
          shown: true,
        });
    });
    wait(1_200);
    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: CURRENCY.blockId,
    });
    act(() => {
      useChatDockOpenStore
        .getState()
        .setWorkerList(REQUEST_IDS.epicId, REQUEST_IDS.chatId, null);
    });
    wait(1_200);
    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: CURRENCY.blockId,
    });
  });

  it("stops when a person scrolls after answering, with the answered card still in view", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    press("Answer currency");
    const pane = document.querySelector<HTMLElement>("[data-chat-pane]");
    if (pane === null) throw new Error("chat pane is missing");
    const overlay = pane.querySelector<HTMLElement>(
      "[data-chat-lower-surfaces-overlay]",
    );
    if (overlay === null) throw new Error("lower surfaces are missing");
    pane.getBoundingClientRect = () => rect(0, 600);
    overlay.getBoundingClientRect = () => rect(500, 600);
    block(CURRENCY.blockId).getBoundingClientRect = () => rect(100, 300);

    fireEvent.wheel(pane);
    fireEvent.scroll(pane);
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: CURRENCY.blockId,
    });
    expect(words()).toBe("2 need you");
  });

  it("keeps stepping after the app scrolls by itself", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    press("Answer currency");
    const pane = document.querySelector<HTMLElement>("[data-chat-pane]");
    if (pane === null) throw new Error("chat pane is missing");
    fireEvent.scroll(pane);
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: REGION.blockId,
    });
  });

  it("stops after the last answer and says 1 needs you when one remains", () => {
    renderOwn([CURRENCY, REGION]);
    press("Next request");
    press("Next request");
    press("Answer region");
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: REGION.blockId,
    });
    expect(words()).toBe("1 needs you");

    cleanup();
    seat([CURRENCY]);
    render(scoped(REQUEST_IDS.epicId, REQUEST_IDS.chatId));
    press("Go to request");
    press("Answer currency");
    expect(screen.queryByTestId("chat-dock-requests-chip")).toBeNull();
    wait(1_200);
    expect(screen.queryByTestId("chat-dock-requests-chip")).toBeNull();
  });

  it("keeps a worker's answered card for 1200 ms, then steps to the next request", () => {
    warmTree();
    seedRows([
      requestRow({
        chatId: "child",
        requestKind: "permission",
        epicId: EPIC,
        resolvedAt: null,
      }),
    ]);
    holdSession(PARENT, "host-a", [CURRENCY]);
    const child = holdSession("child", "host-b", [
      permissionRequest("child-permission", {}),
    ]);
    render(<EpicSession>{scoped(EPIC, PARENT)}</EpicSession>);
    press("Next request");
    press("Next request");
    expect(
      block("block-child-permission").getAttribute("data-current-request"),
    ).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    setRequests(child, []);

    expect(screen.getByTestId("child-request-slot")).toBeDefined();
    expect(
      block("block-child-permission").getAttribute("data-current-request"),
    ).toBe("");
    wait(1_199);
    expect(screen.getByTestId("child-request-slot")).toBeDefined();
    wait(1);
    expect(screen.queryByTestId("child-request-slot")).toBeNull();
    expect(jumpedTo(PARENT)).toMatchObject({ blockId: CURRENCY.blockId });
  });

  it("keeps the standing worker's denial field when an earlier worker asks again", () => {
    warmTreeWithWorkers();
    seedRows([
      requestRow({
        chatId: "worker-a",
        requestKind: "permission",
        epicId: EPIC,
        resolvedAt: null,
      }),
      requestRow({
        chatId: "worker-b",
        requestKind: "permission",
        epicId: EPIC,
        resolvedAt: null,
      }),
    ]);
    holdSession(PARENT, "host-a", []);
    const firstRequest = permissionRequest("worker-a-request", {});
    const laterRequest = permissionRequest("worker-b-request", {});
    const firstWorker = holdSession("worker-a", "host-a", [firstRequest]);
    const laterWorker = holdSession("worker-b", "host-b", [laterRequest]);
    mocks.childHandles.set("worker-a", firstWorker);
    mocks.childHandles.set("worker-b", laterWorker);
    render(<EpicSession>{scoped(EPIC, PARENT)}</EpicSession>);

    setRequests(firstWorker, []);
    const standing = screen.getByTestId("child-request-slot");
    expect(
      standing.querySelector('[data-block-id="block-worker-b-request"]'),
    ).not.toBeNull();
    fireEvent.click(within(standing).getByRole("button", { name: "Deny…" }));
    const note = within(standing).getByRole<HTMLInputElement>("textbox");
    fireEvent.change(note, { target: { value: "wait for the first worker" } });
    expect(document.activeElement).toBe(note);

    setRequests(firstWorker, [permissionRequest("worker-a-late", {})]);
    expect(screen.getByTestId("child-request-slot")).toBe(standing);
    expect(within(standing).getByRole<HTMLInputElement>("textbox")).toBe(note);
    expect(note.value).toBe("wait for the first worker");
    expect(document.activeElement).toBe(note);

    setRequests(laterWorker, []);
    expect(
      screen
        .getByTestId("child-request-slot")
        .querySelector('[data-block-id="block-worker-a-late"]'),
    ).not.toBeNull();
  });

  it("moves focus to the next card for keyboard answers but not pointer answers", () => {
    const view = renderOwn(QUESTIONS.slice(0, 2));
    press("Next request");
    const answer = screen.getByRole("button", { name: "Answer currency" });
    fireEvent.keyDown(answer, { key: "Enter" });
    fireEvent.click(answer, { detail: 0 });
    wait(1_200);
    expect(document.activeElement).toBe(
      document.querySelector(
        `[data-block-id="${REGION.blockId}"] [data-request-card]`,
      ),
    );

    view.unmount();
    seat([CURRENCY, REGION]);
    render(scoped(REQUEST_IDS.epicId, REQUEST_IDS.chatId));
    press("Next request");
    fireEvent.click(screen.getByRole("button", { name: "Answer currency" }));
    wait(1_200);
    expect(document.activeElement).toBe(document.body);
  });

  it("does not jump after answering a request that was never stepped to", () => {
    renderOwn([CURRENCY, REGION]);
    press("Answer currency");
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toBeUndefined();
    expect(words()).toBe("1 needs you");
  });

  it("offers a direct focus path to the current own card and worker card", () => {
    renderOwn([CURRENCY, REGION]);
    press("Next request");
    press("Go to card");
    expect(document.activeElement).toBe(currentCard(CURRENCY.blockId));

    cleanup();
    mocks.phone = true;
    warmTree();
    seedRows([
      requestRow({
        chatId: "child",
        requestKind: "permission",
        epicId: EPIC,
        resolvedAt: null,
      }),
    ]);
    holdSession(PARENT, "host-a", []);
    holdSession("child", "host-b", [permissionRequest("child-focus", {})]);
    render(<EpicSession>{scoped(EPIC, PARENT)}</EpicSession>);
    press("Go to request");
    press("Go to card");
    expect(document.activeElement).toBe(currentCard("block-child-focus"));
  });

  it("marks own and worker cards after the 2200 ms navigation flash", () => {
    renderOwn([CURRENCY]);
    press("Go to request");
    wait(2_200);
    expect(block(CURRENCY.blockId).getAttribute("data-current-request")).toBe(
      "",
    );

    cleanup();
    warmTree();
    seedRows([
      requestRow({
        chatId: "child",
        requestKind: "permission",
        epicId: EPIC,
        resolvedAt: null,
      }),
    ]);
    holdSession(PARENT, "host-a", []);
    holdSession("child", "host-b", [permissionRequest("child-marked", {})]);
    render(<EpicSession>{scoped(EPIC, PARENT)}</EpicSession>);
    fireEvent.click(chip());
    fireEvent.click(
      within(screen.getByTestId("open-requests-list")).getByRole("button", {
        name: /Apply the migration/,
      }),
    );
    wait(2_200);
    expect(
      block("block-child-marked").getAttribute("data-current-request"),
    ).toBe("");
  });

  it("returns to the count on Escape", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    const next = screen.getByRole("button", { name: "Next request" });
    fireEvent.keyDown(next, { key: "Escape" });
    expect(words()).toBe("3 need you");
  });

  it("returns to the count when a person scrolls until 30 px of the card remains", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    const pane = document.querySelector<HTMLElement>("[data-chat-pane]");
    if (pane === null) throw new Error("chat pane is missing");
    const overlay = pane.querySelector<HTMLElement>(
      "[data-chat-lower-surfaces-overlay]",
    );
    if (overlay === null) throw new Error("lower surfaces are missing");
    pane.getBoundingClientRect = () => rect(0, 600);
    overlay.getBoundingClientRect = () => rect(500, 600);
    block(CURRENCY.blockId).getBoundingClientRect = () => rect(470, 760);
    fireEvent.wheel(pane);
    fireEvent.scroll(pane);
    expect(words()).toBe("3 need you");
  });

  it("keeps the current request when 60 px of its card remains", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    const pane = document.querySelector<HTMLElement>("[data-chat-pane]");
    if (pane === null) throw new Error("chat pane is missing");
    const overlay = pane.querySelector<HTMLElement>(
      "[data-chat-lower-surfaces-overlay]",
    );
    if (overlay === null) throw new Error("lower surfaces are missing");
    pane.getBoundingClientRect = () => rect(0, 600);
    overlay.getBoundingClientRect = () => rect(500, 600);
    block(CURRENCY.blockId).getBoundingClientRect = () => rect(440, 730);
    fireEvent.wheel(pane);
    fireEvent.scroll(pane);
    expect(words()).toBe("1 of 3");
  });

  it("checks the card again 200 ms after a person scrolls", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    const pane = document.querySelector<HTMLElement>("[data-chat-pane]");
    if (pane === null) throw new Error("chat pane is missing");
    const overlay = pane.querySelector<HTMLElement>(
      "[data-chat-lower-surfaces-overlay]",
    );
    if (overlay === null) throw new Error("lower surfaces are missing");
    pane.getBoundingClientRect = () => rect(0, 600);
    overlay.getBoundingClientRect = () => rect(500, 600);
    const current = block(CURRENCY.blockId);
    current.getBoundingClientRect = () => rect(440, 730);
    fireEvent.wheel(pane);
    fireEvent.scroll(pane);
    expect(words()).toBe("1 of 3");

    current.getBoundingClientRect = () => rect(470, 760);
    wait(200);
    expect(words()).toBe("3 need you");
  });

  it("on a phone, stepping blurs the message field and a tap outside the current card resets the count", () => {
    mocks.phone = true;
    renderOwn(QUESTIONS.slice(0, 3));
    const message = screen.getByRole("textbox", { name: "Message" });
    message.focus();
    press("Next request");
    expect(document.activeElement).toBe(document.body);
    expect(words()).toBe("1 of 3");

    fireEvent.click(block(ACCOUNT.blockId));
    expect(words()).toBe("3 need you");
  });

  it("does not reset on a phone tap inside the current card", () => {
    mocks.phone = true;
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    const current = document.querySelector(
      `[data-block-id="${CURRENCY.blockId}"]`,
    );
    if (!(current instanceof HTMLElement))
      throw new Error("current card is missing");
    fireEvent.click(current);
    expect(words()).toBe("1 of 3");
    fireEvent.click(block(ACCOUNT.blockId));
    expect(words()).toBe("3 need you");
  });

  it("does not reset on a desktop tap outside the current card", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    fireEvent.click(block(ACCOUNT.blockId));
    expect(words()).toBe("1 of 3");
  });
});
