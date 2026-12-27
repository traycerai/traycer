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
import { useLayoutEffect, type ReactNode } from "react";
import { useStore } from "zustand";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { ChatDockLineSegment } from "@/components/chat/chat-dock-compact-strip";
import { ChatBlockNavigationAnchor } from "@/components/chat/chat-navigation-highlight";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider } from "@/providers/theme-provider";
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
  approvalRow,
  holdSession,
  PARENT,
  requestRow,
  acceptLastAction,
  setRequests,
  setApprovalsWithRealActions,
  seedRows,
  warmTree,
  warmTreeWithWorkers,
  waitingCommand,
  waitingEdit,
} from "./child-request-support";

const mocks = vi.hoisted<{
  own: ChatSessionStoreHandle | null;
  phone: boolean;
  childHandles: Map<string, ChatSessionStoreHandle>;
}>(() => ({ own: null, phone: false, childHandles: new Map() }));

vi.mock("@/components/chat/segments/use-approval-settings-reach", () => ({
  useApprovalSettingsReach: () => ({ canOpenJudge: true, canDraftRule: true }),
  useApprovalSettingsReachOn: () => ({
    canOpenJudge: true,
    canDraftRule: true,
  }),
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

import {
  ChildRequestSlot,
  OpenRequestsSheetChip,
} from "@/components/chat/open-requests-bar";
import { OpenRequestsReader } from "@/components/chat/open-requests-reader";
import { noteReaderMoved } from "@/components/chat/open-requests-shown";
import {
  OpenRequestsShownContext,
  useOpenRequestsShown,
  useOpenRequestsShownSlot,
  useStandingChild,
  type OpenRequestsShownSlot,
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
let shownSlot: OpenRequestsShownSlot | null = null;
const hiddenRequests = new Set<string>();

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
  shownSlot = null;
  hiddenRequests.clear();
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
      <OpenRequestsSheetChip entries={shown.entries} />
      {shown.line.list}
    </>
  );
}

function QuestionBlock(props: { readonly request: InputRequest }): ReactNode {
  const pending = useStore(
    session.handle.store,
    (state) => state.pendingRequests,
  );
  if (hiddenRequests.has(props.request.id)) return null;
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
  readonly showReader: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const slot = useOpenRequestsShownSlot(props.epicId, props.chatId);
  useLayoutEffect(() => {
    shownSlot = slot;
    return () => {
      if (shownSlot === slot) shownSlot = null;
    };
  }, [slot]);
  return (
    <OpenRequestsShownContext value={slot}>
      {props.showReader ? <OpenRequestsReader /> : null}
      {props.children}
      <div data-chat-lower-surfaces-overlay>
        <SurfaceProbe />
        <textarea aria-label="Message" />
      </div>
    </OpenRequestsShownContext>
  );
}

function scoped(epicId: string, chatId: string): ReactNode {
  return scopedWithReader(epicId, chatId, true);
}

function scopedWithoutReader(epicId: string, chatId: string): ReactNode {
  return scopedWithReader(epicId, chatId, false);
}

function scopedWithReader(
  epicId: string,
  chatId: string,
  showReader: boolean,
): ReactNode {
  return (
    <TooltipProvider>
      <ThemeProvider>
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
            <Surface epicId={epicId} chatId={chatId} showReader={showReader}>
              {QUESTIONS.map((request) => (
                <QuestionBlock key={request.id} request={request} />
              ))}
            </Surface>
          </div>
        </ChatAttachmentScopeContext.Provider>
      </ThemeProvider>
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

function holdApprovalChats(): {
  readonly earlierWorker: ChatSessionStoreHandle;
  readonly approvalWorker: ChatSessionStoreHandle;
} {
  warmTreeWithWorkers();
  seedRows([
    requestRow({
      chatId: "worker-a",
      requestKind: "permission",
      epicId: EPIC,
      resolvedAt: null,
    }),
    approvalRow("worker-b"),
  ]);
  holdSession(PARENT, "host-a", [CURRENCY]);
  const earlierWorker = holdSession("worker-a", "host-a", []);
  const approvalWorker = holdSession("worker-b", "host-b", []);
  mocks.childHandles.set("worker-a", earlierWorker);
  mocks.childHandles.set("worker-b", approvalWorker);
  return { earlierWorker, approvalWorker };
}

function renderApprovalSurface(): RenderResult {
  return render(<EpicSession>{scoped(EPIC, PARENT)}</EpicSession>);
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

function answerByKeyboard(request: InputRequest): void {
  const answer = screen.getByRole("button", {
    name: `Answer ${request.id}`,
  });
  answer.focus();
  fireEvent.keyDown(answer, { key: "Enter" });
  answerAndSettle(request);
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
      epicId: action.epicId,
      chatId: action.chatId,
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

function acceptAnswer(request: InputRequest): void {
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
      epicId: action.epicId,
      chatId: action.chatId,
      clientActionId: action.clientActionId,
      action: "requestAnswer",
      status: "accepted",
      reason: null,
      code: null,
      backgroundStopTaskIds: [],
      token: null,
    });
  });
}

function readerMoved(): void {
  if (shownSlot !== null) act(() => noteReaderMoved(currentShownSlot()));
}

function currentShownSlot(): OpenRequestsShownSlot {
  if (shownSlot === null)
    throw new Error("The open requests slot is not mounted");
  return shownSlot;
}

function answerAndSettle(request: InputRequest): void {
  answerHere(request);
  acceptAnswer(request);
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

function placeCurrentCardInView(blockId: string): HTMLElement {
  const pane = document.querySelector<HTMLElement>("[data-chat-pane]");
  if (pane === null) throw new Error("chat pane is missing");
  const overlay = pane.querySelector<HTMLElement>(
    "[data-chat-lower-surfaces-overlay]",
  );
  if (overlay === null) throw new Error("lower surfaces are missing");
  pane.getBoundingClientRect = () => rect(0, 600);
  overlay.getBoundingClientRect = () => rect(500, 600);
  const current = block(blockId);
  current.getBoundingClientRect = () => rect(100, 300);
  return pane;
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

  it("stays when our answer is refused after the answer window", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    answerHere(CURRENCY);
    seat([REGION, ACCOUNT]);
    wait(1_200);
    refuseAnswer(CURRENCY);
    wait(100);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: CURRENCY.blockId,
    });
    expect(words()).toBe("2 need you");
  });

  it("stays when our answer never receives a host acknowledgement", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    answerHere(CURRENCY);
    seat([REGION, ACCOUNT]);
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: CURRENCY.blockId,
    });
    expect(words()).toBe("2 need you");
  });

  it("chooses the next request by identity when an earlier request settles during the pause", () => {
    renderOwn(QUESTIONS);
    press("Next request");
    press("Next request");
    answerAndSettle(REGION);
    seat([ACCOUNT, DEPLOY, SIGNOFF]);
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: ACCOUNT.blockId,
    });
  });

  it("skips a request settled during the pause and goes to the next still open one", () => {
    renderOwn(QUESTIONS);
    press("Next request");
    press("Next request");
    answerAndSettle(REGION);
    seat([CURRENCY, DEPLOY, SIGNOFF]);
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: DEPLOY.blockId,
    });
  });

  it("does not include a request that opens after the answer was sent", () => {
    renderOwn([CURRENCY, REGION, ACCOUNT]);
    press("Next request");
    press("Next request");
    answerHere(REGION);
    seat([CURRENCY, REGION, ACCOUNT, DEPLOY]);
    acceptAnswer(REGION);
    seat([CURRENCY, ACCOUNT, DEPLOY]);
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: ACCOUNT.blockId,
    });
  });

  it("uses the new list for Next after a stay when C settled", () => {
    renderOwn(QUESTIONS);
    press("Next request");
    press("Next request");
    answerAndSettle(REGION);
    placeCurrentCardInView(REGION.blockId);
    readerMoved();
    seat([CURRENCY, DEPLOY, SIGNOFF]);
    wait(1_200);

    press("Next request");
    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: DEPLOY.blockId,
    });
  });

  it("steps to C after B settles and A settles during its stay", () => {
    renderOwn(QUESTIONS);
    press("Next request");
    press("Next request");
    answerAndSettle(REGION);
    placeCurrentCardInView(REGION.blockId);
    readerMoved();
    seat([ACCOUNT, DEPLOY, SIGNOFF]);
    wait(1_200);
    press("Next request");

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: ACCOUNT.blockId,
    });
  });

  it("steps back to A after B settles before C", () => {
    renderOwn(QUESTIONS.slice(0, 4));
    press("Next request");
    press("Next request");
    press("Next request");
    placeCurrentCardInView(ACCOUNT.blockId);
    answerHere(ACCOUNT);
    acceptAnswer(ACCOUNT);
    seat([CURRENCY, REGION, DEPLOY]);
    readerMoved();
    seat([CURRENCY, DEPLOY]);
    wait(1_200);
    press("Previous request");

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: CURRENCY.blockId,
    });
  });

  it("stays after a wheel that begins before settlement and ends after it", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    const pane = placeCurrentCardInView(CURRENCY.blockId);
    answerHere(CURRENCY);
    fireEvent.wheel(pane);
    readerMoved();
    expect(words()).toBe("1 of 3");
    acceptAnswer(CURRENCY);
    seat([REGION, ACCOUNT]);
    fireEvent.wheel(pane);
    readerMoved();
    expect(words()).toBe("1 of 3");
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: CURRENCY.blockId,
    });
    expect(words()).toBe("2 need you");
  });

  it("stays at the count when the last request gains a new request during the pause", () => {
    renderOwn([CURRENCY, REGION]);
    press("Next request");
    press("Next request");
    answerAndSettle(REGION);
    wait(600);
    seat([CURRENCY, ACCOUNT]);
    wait(600);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: REGION.blockId,
    });
    expect(words()).toBe("2 need you");
  });

  it("stays when a new request opens between sending and settling the last answer", () => {
    renderOwn([CURRENCY, REGION]);
    press("Next request");
    press("Next request");
    answerHere(REGION);
    seat([CURRENCY, REGION, ACCOUNT]);
    acceptAnswer(REGION);
    seat([CURRENCY, ACCOUNT]);
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: REGION.blockId,
    });
    expect(words()).toBe("2 need you");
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

  it("leaves the answer in place when the request list was already open", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    press("Next request");
    fireEvent.click(chip());
    answerHere(REGION);
    acceptAnswer(REGION);
    seat([CURRENCY, ACCOUNT]);
    wait(1_200);

    expect(screen.getByTestId("open-requests-list")).toBeDefined();
    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: REGION.blockId,
    });
    expect(words()).toBe("2 need you");
  });

  it("shows a worker card again after an own request ends and the worker asks", () => {
    warmTree();
    seedRows([
      requestRow({
        chatId: "child",
        requestKind: "permission",
        epicId: EPIC,
        resolvedAt: null,
      }),
    ]);
    const own = holdSession(PARENT, "host-a", [CURRENCY, REGION]);
    const worker = holdSession("child", "host-b", []);
    mocks.own = own;
    mocks.childHandles.set("child", worker);
    render(<EpicSession>{scoped(EPIC, PARENT)}</EpicSession>);
    press("Next request");
    setRequests(own, [REGION]);
    const request = permissionRequest("child-late-request", {});
    setRequests(worker, [request]);

    expect(screen.getByTestId("child-request-slot")).toBeDefined();
    expect(
      screen
        .getByTestId("child-request-slot")
        .querySelector('[data-block-id="block-child-late-request"]'),
    ).not.toBeNull();
  });

  it("leaves the answer in place when the phone sheet was already open", () => {
    mocks.phone = true;
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    press("Next request");
    fireEvent.click(screen.getByTestId("open-requests-chip"));
    answerHere(REGION);
    acceptAnswer(REGION);
    seat([CURRENCY, ACCOUNT]);
    wait(1_200);

    expect(screen.getByTestId("open-requests-sheet")).toBeDefined();
    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: REGION.blockId,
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

  it("keeps the answer in place when the phone sheet opens before it settles", () => {
    mocks.phone = true;
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    answerHere(CURRENCY);
    fireEvent.click(screen.getByTestId("open-requests-chip"));
    acceptAnswer(CURRENCY);
    seat([REGION, ACCOUNT]);
    wait(1_200);

    expect(screen.getByTestId("open-requests-sheet")).toBeDefined();
    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: CURRENCY.blockId,
    });
    expect(words()).toBe("2 need you");
  });

  it("keeps the answer in place when the phone sheet opens during its pause", () => {
    mocks.phone = true;
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    answerAndSettle(CURRENCY);
    fireEvent.click(screen.getByTestId("open-requests-chip"));
    wait(1_200);

    expect(screen.getByTestId("open-requests-sheet")).toBeDefined();
    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: CURRENCY.blockId,
    });
  });

  it("keeps the answer in place when the phone sheet opens and closes before settlement", () => {
    mocks.phone = true;
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    answerHere(CURRENCY);
    fireEvent.click(screen.getByTestId("open-requests-chip"));
    fireEvent.keyDown(screen.getByTestId("open-requests-sheet"), {
      key: "Escape",
    });
    acceptAnswer(CURRENCY);
    seat([REGION, ACCOUNT]);
    wait(1_200);

    expect(screen.queryByTestId("open-requests-sheet")).toBeNull();
    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: CURRENCY.blockId,
    });
  });

  it("keeps the answer in place when a dock list opens before settlement", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    answerHere(CURRENCY);
    fireEvent.click(chip());
    acceptAnswer(CURRENCY);
    seat([REGION, ACCOUNT]);
    wait(1_200);

    expect(screen.getByTestId("open-requests-list")).toBeDefined();
    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: CURRENCY.blockId,
    });
  });

  it("keeps the answer in place when a dock list opens and closes before settlement", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    answerHere(CURRENCY);
    fireEvent.click(chip());
    fireEvent.click(chip());
    acceptAnswer(CURRENCY);
    seat([REGION, ACCOUNT]);
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: CURRENCY.blockId,
    });
    expect(words()).toBe("2 need you");
  });

  it("stays after a wheel while the answer is waiting to settle", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    const pane = placeCurrentCardInView(CURRENCY.blockId);
    answerHere(CURRENCY);
    fireEvent.wheel(pane);
    readerMoved();
    expect(words()).toBe("1 of 3");
    acceptAnswer(CURRENCY);
    seat([REGION, ACCOUNT]);
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: CURRENCY.blockId,
    });
    expect(words()).toBe("2 need you");
  });

  it("stays after a press elsewhere while the answer is waiting to settle", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    answerHere(CURRENCY);
    fireEvent.pointerDown(document.body);
    acceptAnswer(CURRENCY);
    seat([REGION, ACCOUNT]);
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: CURRENCY.blockId,
    });
  });

  it("stays after a key press while the answer is waiting to settle", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    answerHere(CURRENCY);
    fireEvent.keyDown(window, { key: "ArrowDown" });
    acceptAnswer(CURRENCY);
    seat([REGION, ACCOUNT]);
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: CURRENCY.blockId,
    });
  });

  it("continues after a held key repeats while the answer is waiting to settle", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    answerHere(CURRENCY);
    fireEvent.keyDown(window, { key: "ArrowDown", repeat: true });
    acceptAnswer(CURRENCY);
    seat([REGION, ACCOUNT]);
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: REGION.blockId,
    });
  });

  it("stays after the transcript reports a reader move while the answer is waiting to settle", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    placeCurrentCardInView(CURRENCY.blockId);
    answerHere(CURRENCY);
    readerMoved();
    expect(words()).toBe("1 of 3");
    acceptAnswer(CURRENCY);
    seat([REGION, ACCOUNT]);
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: CURRENCY.blockId,
    });
  });

  it("stops when a person scrolls after answering, with the answered card still in view", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    press("Answer currency");
    const pane = placeCurrentCardInView(CURRENCY.blockId);

    fireEvent.wheel(pane);
    readerMoved();
    expect(words()).toBe("1 of 3");
    fireEvent.scroll(pane);
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: CURRENCY.blockId,
    });
    expect(words()).toBe("2 need you");
  });

  it.each([
    ["wheel", () => fireEvent.wheel(window)],
    ["key", () => fireEvent.keyDown(window, { key: "ArrowDown" })],
    ["press", () => fireEvent.pointerDown(document.body)],
    [
      "dock list",
      () => {
        act(() => {
          useChatDockOpenStore
            .getState()
            .setWorkerList(REQUEST_IDS.epicId, REQUEST_IDS.chatId, {
              list: "working",
              shown: true,
            });
        });
      },
    ],
    [
      "phone sheet",
      () => {
        mocks.phone = true;
        fireEvent.click(screen.getByTestId("open-requests-chip"));
      },
    ],
    ["window blur", () => fireEvent.blur(window)],
  ] as const)(
    "takes back a parked next-request jump after %s",
    (_input, input) => {
      renderOwn(QUESTIONS.slice(0, 3));
      press("Next request");
      press("Answer currency");
      wait(1_200);

      const parked =
        useChatTranscriptJumpStore.getState().requestsByChatId[
          chatTranscriptJumpKey("host-a", REQUEST_IDS.chatId)
        ];
      if (parked === undefined) throw new Error("the next jump was not parked");
      expect(parked.takenBack.aborted).toBe(false);
      expect(parked.target).toEqual({ kind: "block", blockId: REGION.blockId });

      input();

      expect(parked.takenBack.aborted).toBe(true);
      expect(document.querySelector("[data-current-request]")).toBeNull();
      expect(words()).toBe("2 need you");

      if (screen.queryByTestId("open-requests-sheet") !== null)
        fireEvent.keyDown(screen.getByTestId("open-requests-sheet"), {
          key: "Escape",
        });
      press("Next request");
      expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
        blockId: REGION.blockId,
      });
      expect(words()).toBe("1 of 2");
    },
  );

  it("drops a parked jump when someone else settles its next request", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    press("Answer currency");
    wait(1_200);
    const parked =
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey("host-a", REQUEST_IDS.chatId)
      ];
    if (parked === undefined) throw new Error("the next jump was not parked");

    seat([ACCOUNT]);

    expect(parked.takenBack.aborted).toBe(true);
    expect(document.querySelector("[data-current-request]")).toBeNull();
    expect(words()).toBe("1 needs you");
  });

  it("takes back the picked jump when someone else settles the current request", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    const parked =
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey("host-a", REQUEST_IDS.chatId)
      ];
    if (parked === undefined) throw new Error("the picked jump was not parked");

    seat([REGION, ACCOUNT]);

    expect(parked.takenBack.aborted).toBe(true);
    expect(words()).toBe("2 need you");
  });

  it("drops the parked own-request jump when stepping to a worker request", () => {
    warmTreeWithWorkers();
    seedRows([
      requestRow({
        chatId: "worker-a",
        requestKind: "permission",
        epicId: EPIC,
        resolvedAt: null,
      }),
    ]);
    holdSession(PARENT, "host-a", [CURRENCY]);
    const workerRequest = permissionRequest("worker-a-permission", {});
    const worker = holdSession("worker-a", "host-a", [workerRequest]);
    mocks.childHandles.set("worker-a", worker);
    render(<EpicSession>{scoped(EPIC, PARENT)}</EpicSession>);

    press("Next request");
    expect(jumpedTo(PARENT)).toMatchObject({ blockId: CURRENCY.blockId });
    const parked =
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey("host-a", PARENT)
      ];
    if (parked === undefined)
      throw new Error("the own-request jump was not parked");
    press("Next request");

    expect(parked.takenBack.aborted).toBe(true);
    expect(
      document
        .querySelector("[data-current-request]")
        ?.closest<HTMLElement>("[data-block-id]")
        ?.getAttribute("data-block-id"),
    ).toBe(`block-${workerRequest.id}`);
  });

  it("removes an answered worker card when its requests are hidden", () => {
    warmTreeWithWorkers();
    seedRows([
      requestRow({
        chatId: "worker-a",
        requestKind: "permission",
        epicId: EPIC,
        resolvedAt: null,
      }),
    ]);
    holdSession(PARENT, "host-a", [CURRENCY]);
    const firstRequest = permissionRequest("worker-a-permission", {});
    const firstWorker = holdSession("worker-a", "host-a", [firstRequest]);
    mocks.childHandles.set("worker-a", firstWorker);
    const view = render(<EpicSession>{scoped(EPIC, PARENT)}</EpicSession>);
    press("Next request");
    press("Next request");
    expect(
      block("block-worker-a-permission").getAttribute("data-current-request"),
    ).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    acceptLastAction(firstWorker);
    setRequests(firstWorker, []);
    expect(screen.getByTestId("child-request-slot")).toBeDefined();

    view.rerender(
      <EpicSession>{scopedWithoutReader(EPIC, PARENT)}</EpicSession>,
    );

    expect(screen.queryByTestId("child-request-slot")).toBeNull();
    wait(1_200);
    view.rerender(<EpicSession>{scoped(EPIC, PARENT)}</EpicSession>);

    expect(screen.queryByTestId("child-request-slot")).toBeNull();
    expect(words()).toBe("1 needs you");
    expect(document.querySelector("[data-current-request]")).toBeNull();
  });

  it("keeps an in-view next request current after its jump was already taken", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    press("Answer currency");
    wait(1_200);
    const jump =
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey("host-a", REQUEST_IDS.chatId)
      ];
    if (jump === undefined) throw new Error("the next jump was not parked");

    act(() => {
      useChatTranscriptJumpStore
        .getState()
        .consumeJump("host-a", REQUEST_IDS.chatId, jump.requestId);
    });
    placeCurrentCardInView(REGION.blockId);
    fireEvent.keyDown(window, { key: "ArrowDown" });

    expect(
      document
        .querySelector("[data-current-request]")
        ?.getAttribute("data-block-id"),
    ).toBe(REGION.blockId);
    expect(words()).toBe("1 of 2");
    block(REGION.blockId).getBoundingClientRect = () => rect(-400, -200);
    fireEvent.keyDown(window, { key: "ArrowDown" });

    expect(
      document
        .querySelector("[data-current-request]")
        ?.getAttribute("data-block-id"),
    ).toBe(REGION.blockId);
    expect(words()).toBe("1 of 2");
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey("host-a", REQUEST_IDS.chatId)
      ],
    ).toBeUndefined();
  });

  it("returns to the count when a taken next jump is out of view on input", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    press("Answer currency");
    wait(1_200);
    const jump =
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey("host-a", REQUEST_IDS.chatId)
      ];
    if (jump === undefined) throw new Error("the next jump was not parked");

    act(() => {
      useChatTranscriptJumpStore
        .getState()
        .consumeJump("host-a", REQUEST_IDS.chatId, jump.requestId);
    });
    block(REGION.blockId).getBoundingClientRect = () => rect(-400, -200);
    fireEvent.keyDown(window, { key: "ArrowDown" });

    expect(document.querySelector("[data-current-request]")).toBeNull();
    expect(words()).toBe("2 need you");

    press("Next request");
    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: REGION.blockId,
    });
    expect(words()).toBe("1 of 2");
  });

  it("keeps stepping when an old scroll check sees the answered card move out of view", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    const pane = placeCurrentCardInView(CURRENCY.blockId);
    fireEvent.wheel(pane);
    readerMoved();
    fireEvent.scroll(pane);
    readerMoved();
    wait(100);
    answerHere(CURRENCY);
    block(CURRENCY.blockId).getBoundingClientRect = () => rect(-400, -200);
    wait(100);
    acceptAnswer(CURRENCY);
    seat([REGION, ACCOUNT]);

    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: REGION.blockId,
    });
  });

  it.each([
    ["window blur", () => fireEvent.blur(window)],
    [
      "hidden document",
      () => {
        const visibility = vi.spyOn(document, "visibilityState", "get");
        try {
          visibility.mockReturnValue("hidden");
          fireEvent(document, new Event("visibilitychange"));
        } finally {
          visibility.mockRestore();
        }
      },
    ],
  ] as const)(
    "takes back the answer jump after %s without key or press",
    (_leave, leave) => {
      renderOwn(QUESTIONS.slice(0, 3));
      press("Next request");
      answerAndSettle(CURRENCY);

      leave();
      wait(1_200);

      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[
          chatTranscriptJumpKey("host-a", REQUEST_IDS.chatId)
        ],
      ).toMatchObject({
        target: { kind: "block", blockId: CURRENCY.blockId },
      });
      expect(words()).toBe("2 need you");
    },
  );

  it("a field losing focus after the answer does not count as leaving the window", () => {
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    answerAndSettle(CURRENCY);
    const message = screen.getByRole("textbox", { name: "Message" });
    message.focus();
    message.blur();
    wait(1_200);

    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: REGION.blockId,
    });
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

  it("steps onto a child approval and announces its title", () => {
    const { approvalWorker } = holdApprovalChats();
    setApprovalsWithRealActions(
      approvalWorker,
      [waitingCommand("approval-run", {}), waitingCommand("approval-next", {})],
      [],
    );
    renderApprovalSurface();

    press("Next request");
    press("Next request");

    expect(words()).toBe("2 of 3");
    expect(screen.getByRole("status").textContent).toBe(
      "2 of 3. Permission for Later worker: Run the tests",
    );
    const slot = screen.getByTestId("child-request-slot");
    expect(slot.querySelectorAll("[data-request-card]")).toHaveLength(1);
    expect(
      block("worker-b:approval-run").getAttribute("data-current-request"),
    ).toBe("");
  });

  it.each(["command", "file edit"] as const)(
    "goes on after the person's %s approval is accepted",
    (kind) => {
      const { approvalWorker } = holdApprovalChats();
      const targetId = `approval-${kind}`;
      const nextId = `approval-next-${kind}`;
      if (kind === "command") {
        setApprovalsWithRealActions(
          approvalWorker,
          [waitingCommand(targetId, {}), waitingCommand(nextId, {})],
          [],
        );
      } else {
        setApprovalsWithRealActions(
          approvalWorker,
          [],
          [
            waitingEdit(targetId, ["/repo/target.ts"]),
            waitingEdit(nextId, ["/repo/next.ts"]),
          ],
        );
      }
      renderApprovalSurface();
      press("Next request");
      press("Next request");
      const targetBlockId = `worker-b:${targetId}`;
      expect(block(targetBlockId).getAttribute("data-current-request")).toBe(
        "",
      );

      fireEvent.click(
        within(screen.getByTestId("child-request-slot")).getByRole("button", {
          name: "Approve",
        }),
      );
      acceptLastAction(approvalWorker);
      if (kind === "command")
        setApprovalsWithRealActions(
          approvalWorker,
          [waitingCommand(nextId, {})],
          [],
        );
      else
        setApprovalsWithRealActions(
          approvalWorker,
          [],
          [waitingEdit(nextId, ["/repo/next.ts"])],
        );

      expect(screen.queryByTestId("child-request-slot")).toBeNull();
      expect(document.querySelector("[data-current-request]")).toBeNull();
      expect(words()).toBe("2 of 3");
      wait(1_199);
      expect(words()).toBe("2 of 3");
      wait(1);

      expect(words()).toBe("2 of 2");
      expect(
        block(`worker-b:${nextId}`).getAttribute("data-current-request"),
      ).toBe("");
    },
  );

  it("does not go on when somebody else settles a child approval", () => {
    const { approvalWorker } = holdApprovalChats();
    setApprovalsWithRealActions(
      approvalWorker,
      [waitingCommand("approval-run", {}), waitingCommand("approval-next", {})],
      [],
    );
    renderApprovalSurface();
    press("Next request");
    press("Next request");
    setApprovalsWithRealActions(
      approvalWorker,
      [waitingCommand("approval-next", {})],
      [],
    );

    wait(1_200);

    expect(document.querySelector("[data-current-request]")).toBeNull();
    expect(words()).toBe("2 need you");
  });

  it("focuses an approval card selected by keyboard from the list", () => {
    const { approvalWorker } = holdApprovalChats();
    setApprovalsWithRealActions(
      approvalWorker,
      [
        waitingCommand("approval-focus", {}),
        waitingCommand("approval-next", {}),
      ],
      [],
    );
    renderApprovalSurface();
    fireEvent.click(chip());
    const row = document.querySelector<HTMLButtonElement>(
      '[data-request-row="worker-b:approval-focus"]',
    );
    if (row === null) throw new Error("approval row is missing");
    row.focus();
    fireEvent.click(row, { detail: 0 });
    wait(48);

    const slot = screen.getByTestId("child-request-slot");
    const card = currentCard("worker-b:approval-focus");
    expect(slot.contains(card)).toBe(true);
    expect(document.activeElement).toBe(card);
  });

  it("keeps the first of one worker's approval cards standing when an earlier worker asks", () => {
    const { earlierWorker, approvalWorker } = holdApprovalChats();
    setApprovalsWithRealActions(
      approvalWorker,
      [
        waitingCommand("approval-first", {}),
        waitingCommand("approval-second", {}),
      ],
      [],
    );
    renderApprovalSurface();
    const standing = screen.getByTestId("child-request-slot");
    expect(standing.querySelectorAll("[data-request-card]")).toHaveLength(1);
    expect(
      standing.querySelector('[data-block-id="worker-b:approval-first"]'),
    ).not.toBeNull();

    setRequests(earlierWorker, [permissionRequest("worker-a-request", {})]);

    expect(screen.getByTestId("child-request-slot")).toBe(standing);
    expect(standing.querySelectorAll("[data-request-card]")).toHaveLength(1);
    expect(
      standing.querySelector('[data-block-id="worker-b:approval-first"]'),
    ).not.toBeNull();
  });

  it("keeps a worker's answered card for 1200 ms, then steps to the next request, which a key leaves current", () => {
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
    const firstRequest = permissionRequest("worker-a-permission", {});
    const secondRequest = permissionRequest("worker-b-permission", {});
    const firstWorker = holdSession("worker-a", "host-a", [firstRequest]);
    const secondWorker = holdSession("worker-b", "host-b", [secondRequest]);
    mocks.childHandles.set("worker-a", firstWorker);
    mocks.childHandles.set("worker-b", secondWorker);
    render(<EpicSession>{scoped(EPIC, PARENT)}</EpicSession>);
    press("Next request");
    press("Next request");
    const currentBlock = document
      .querySelector("[data-current-request]")
      ?.closest<HTMLElement>("[data-block-id]")
      ?.getAttribute("data-block-id");
    expect(currentBlock).toBe("block-worker-a-permission");
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    acceptLastAction(firstWorker);
    setRequests(firstWorker, []);

    expect(screen.getByTestId("child-request-slot")).toBeDefined();
    expect(
      block("block-worker-a-permission").getAttribute("data-current-request"),
    ).toBe("");
    wait(1_199);
    expect(screen.getByTestId("child-request-slot")).toBeDefined();
    wait(1);
    expect(
      document
        .querySelector("[data-current-request]")
        ?.closest<HTMLElement>("[data-block-id]")
        ?.getAttribute("data-block-id"),
    ).toBe("block-worker-b-permission");

    fireEvent.keyDown(window, { key: "ArrowDown" });

    expect(
      document
        .querySelector("[data-current-request]")
        ?.closest<HTMLElement>("[data-block-id]")
        ?.getAttribute("data-block-id"),
    ).toBe("block-worker-b-permission");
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
    session.handle.dispose();
    session = openRequestSession(true);
    mocks.own = session.handle;
    seat([REGION, ACCOUNT]);
    render(scoped(REQUEST_IDS.epicId, REQUEST_IDS.chatId));
    press("Next request");
    fireEvent.click(screen.getByRole("button", { name: "Answer region" }));
    wait(1_200);
    expect(jumpedTo(REQUEST_IDS.chatId)).toMatchObject({
      blockId: ACCOUNT.blockId,
    });
    expect(document.activeElement).not.toBe(currentCard(ACCOUNT.blockId));
  });

  it("keeps message focus when the next card mounts after its focus wait", () => {
    hiddenRequests.add(REGION.id);
    const view = renderOwn([CURRENCY, REGION]);
    press("Next request");
    const answer = screen.getByRole("button", { name: "Answer currency" });
    fireEvent.keyDown(answer, { key: "Enter" });
    answerAndSettle(CURRENCY);
    wait(1_200);
    const message = screen.getByRole("textbox", { name: "Message" });
    message.focus();
    hiddenRequests.delete(REGION.id);
    view.rerender(scoped(REQUEST_IDS.epicId, REQUEST_IDS.chatId));
    wait(48);

    expect(document.activeElement).toBe(message);
  });

  it("focuses the late next card when nothing else happens", () => {
    hiddenRequests.add(REGION.id);
    const view = renderOwn([CURRENCY, REGION]);
    press("Next request");
    answerByKeyboard(CURRENCY);
    wait(1_200);
    hiddenRequests.delete(REGION.id);
    view.rerender(scoped(REQUEST_IDS.epicId, REQUEST_IDS.chatId));
    wait(16);

    expect(document.activeElement).toBe(currentCard(REGION.blockId));
  });

  it("does not focus the late card after a new landing", () => {
    hiddenRequests.add(REGION.id);
    const view = renderOwn([CURRENCY, REGION, ACCOUNT]);
    press("Next request");
    answerByKeyboard(CURRENCY);
    wait(1_200);
    press("Next request");
    const focusBeforeLateMount = document.activeElement;
    hiddenRequests.delete(REGION.id);
    view.rerender(scoped(REQUEST_IDS.epicId, REQUEST_IDS.chatId));
    wait(16);

    expect(document.activeElement).toBe(focusBeforeLateMount);
  });

  it("does not focus the late card when a request list is open", () => {
    hiddenRequests.add(REGION.id);
    const view = renderOwn([CURRENCY, REGION]);
    press("Next request");
    answerByKeyboard(CURRENCY);
    wait(1_200);
    fireEvent.click(chip());
    hiddenRequests.delete(REGION.id);
    view.rerender(scoped(REQUEST_IDS.epicId, REQUEST_IDS.chatId));
    wait(16);

    expect(document.activeElement).not.toBe(currentCard(REGION.blockId));
  });

  it("does not focus the late card after Escape leaves the requests", () => {
    hiddenRequests.add(REGION.id);
    const view = renderOwn([CURRENCY, REGION]);
    press("Next request");
    answerByKeyboard(CURRENCY);
    wait(1_200);
    fireEvent.keyDown(screen.getByRole("button", { name: "Go to request" }), {
      key: "Escape",
    });
    hiddenRequests.delete(REGION.id);
    view.rerender(scoped(REQUEST_IDS.epicId, REQUEST_IDS.chatId));
    wait(16);

    expect(document.activeElement).not.toBe(currentCard(REGION.blockId));
  });

  it("keeps message focus when a keyboard-picked list row mounts late", () => {
    hiddenRequests.add(REGION.id);
    const view = renderOwn([CURRENCY, REGION]);
    press("Next request");
    fireEvent.click(chip());
    const row = within(screen.getByTestId("open-requests-list")).getByRole(
      "button",
      { name: /Region/ },
    );
    fireEvent.click(row, { detail: 0 });
    const message = screen.getByRole("textbox", { name: "Message" });
    message.focus();
    hiddenRequests.delete(REGION.id);
    view.rerender(scoped(REQUEST_IDS.epicId, REQUEST_IDS.chatId));
    wait(16);

    expect(document.activeElement).toBe(message);
  });

  it("keeps message focus when Go to card is waiting for the late card", () => {
    hiddenRequests.add(CURRENCY.id);
    const view = renderOwn([CURRENCY, REGION]);
    press("Next request");
    fireEvent.click(screen.getByRole("button", { name: "Go to card" }));
    const message = screen.getByRole("textbox", { name: "Message" });
    message.focus();
    hiddenRequests.delete(CURRENCY.id);
    view.rerender(scoped(REQUEST_IDS.epicId, REQUEST_IDS.chatId));
    wait(16);

    expect(document.activeElement).toBe(message);
  });

  it("moves focus from a keyboard-picked phone sheet row to its card", () => {
    mocks.phone = true;
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    fireEvent.click(screen.getByTestId("open-requests-chip"));
    const sheet = screen.getByTestId("open-requests-sheet");
    const row = within(sheet).getByRole("button", { name: /Region/ });
    row.focus();
    fireEvent.keyDown(row, { key: "Enter" });
    fireEvent.click(row, { detail: 0 });

    expect(screen.queryByTestId("open-requests-sheet")).toBeNull();
    wait(0);
    expect(document.activeElement).toBe(currentCard(REGION.blockId));
  });

  it("opens the phone sheet scrolled to the current row", () => {
    mocks.phone = true;
    renderOwn(QUESTIONS.slice(0, 3));
    press("Next request");
    press("Next request");
    const geometry = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (
          this.querySelector('[aria-current="true"]') !== null &&
          this.closest('[data-testid="open-requests-sheet"]') !== null
        )
          return rect(0, 100);
        if (this.getAttribute("data-request-row") !== null)
          return rect(120, 150);
        return rect(0, 0);
      });
    try {
      fireEvent.click(screen.getByTestId("open-requests-chip"));
      const row = within(screen.getByTestId("open-requests-sheet")).getByRole(
        "button",
        { name: /Region/ },
      );
      const list = row.parentElement?.parentElement;
      if (!(list instanceof HTMLElement))
        throw new Error("phone request list is missing");
      expect(list.scrollTop).toBeGreaterThan(0);
    } finally {
      geometry.mockRestore();
    }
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
    const parked =
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey("host-a", REQUEST_IDS.chatId)
      ];
    if (parked === undefined) throw new Error("the jump was not parked");
    const next = screen.getByRole("button", { name: "Next request" });
    fireEvent.keyDown(next, { key: "Escape" });
    expect(parked.takenBack.aborted).toBe(true);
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
    readerMoved();
    fireEvent.scroll(pane);
    readerMoved();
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
    readerMoved();
    fireEvent.scroll(pane);
    readerMoved();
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
    readerMoved();
    fireEvent.scroll(pane);
    readerMoved();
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
