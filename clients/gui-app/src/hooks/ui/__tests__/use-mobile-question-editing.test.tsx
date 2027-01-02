import "../../../../__tests__/test-browser-apis";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { Editor } from "@tiptap/core";
import { useCallback, useRef, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InterviewQuestion } from "@traycer/protocol/persistence/epic/schemas";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import type { ChatComposerProps } from "@/components/chat/composer/chat-composer";
import { ComposerStartupTileContext } from "@/components/chat/composer/composer-startup-text-context";
import {
  OpeningChatComposerOwner,
  type OpeningComposerPreLive,
} from "@/components/chat/composer/opening-chat-composer";
import { PendingInterviewCard } from "@/components/chat/segments/pending-interview/pending-interview-card";
import { RequestQuestionCard } from "@/components/chat/segments/request-question-card";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { MobileAppHeader } from "@/components/layout/header/mobile-app-header";
import { MobileAppStatusBar } from "@/components/layout/status-bar/mobile-app-status-bar";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  useMobileQuestionEditingForTile,
  useMobileTranscriptQuestionEditing,
  useMobileTranscriptQuestionView,
} from "@/hooks/ui/use-mobile-question-editing";
import type { StatusColumn } from "@/lib/layout/status-column";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  choiceField,
  inputRequest,
  OWNER_ACCESS,
  openRequestSession,
  plainOption,
  questionInput,
  REQUEST_IDS,
  seatRequests,
  settlement,
  stampOf,
  type RequestSession,
} from "@/stores/chats/__tests__/request-test-support";
import { useRequestDraftStore } from "@/stores/composer/request-drafts";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import {
  IPHONE_17,
  lowerNativeKeyboard,
  raiseNativeKeyboard,
  restoreKeyboardEnvironment,
} from "../../../../__tests__/short-keyboard-viewport-harness";

const mockSession = vi.hoisted<{ handle: ChatSessionStoreHandle | null }>(
  () => ({ handle: null }),
);

vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/registries/chat-session-registry")
  >()),
  useExistingChatSessionHandle: () => mockSession.handle,
}));
vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Priya",
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", async () => ({
  ...(await vi.importActual<
    typeof import("@/components/epic-canvas/hooks/use-tab-host-id")
  >("@/components/epic-canvas/hooks/use-tab-host-id")),
  useTabHostId: () => "host-a",
}));
vi.mock("@/components/chat/composer/picker/use-mention-items", async () => ({
  ...(await vi.importActual<
    typeof import("@/components/chat/composer/picker/use-mention-items")
  >("@/components/chat/composer/picker/use-mention-items")),
  useMentionItems: () => undefined,
}));
vi.mock("@/components/chat/composer/chat-composer", () => ({
  ChatComposer: (_props: ChatComposerProps) => (
    <textarea aria-label="Message" />
  ),
}));
vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "light", themePreset: "default" }),
}));
vi.mock("@/components/layout/header/rate-limit-icon", () => ({
  RateLimitIconButton: () => <button type="button" aria-label="Usage limits" />,
}));
vi.mock("@/components/resources/resource-monitor-popover", () => ({
  ResourceMonitorPopover: () => (
    <button type="button" aria-label="Resource monitor" />
  ),
}));
vi.mock("@/components/notifications/mobile-notifications-button", () => ({
  MobileNotificationsButton: () => (
    <button type="button" aria-label="Notifications" />
  ),
}));
const duo = vi.hoisted<{ column: StatusColumn | null }>(() => ({
  column: null,
}));
vi.mock("@/lib/layout/status-column", () => ({
  readStatusColumn: () => duo.column,
  useStatusColumn: () => duo.column,
  useClockReach: () => undefined,
}));
vi.mock("@/components/layout/status-bar/app-status-bar", () => ({
  AppStatusBar: () => <div data-testid="app-status-bar" />,
}));

const SCOPE = {
  epicId: REQUEST_IDS.epicId,
  chatId: REQUEST_IDS.chatId,
  hostId: "host-a",
  servingHostId: "host-a",
  computerOutOfReach: false,
  imageWaitsFor: null,
  hostVersion: null,
  client: null,
};

const textField = (id: string, label: string) =>
  choiceField(id, { label, type: "text", options: [], pick: null });

const TEXT_QUESTION = questionInput("Name", [
  textField("name", "Project name"),
]);
const OTHER_QUESTION = questionInput("Currency", [
  choiceField("currency", {
    label: "Currency",
    pick: null,
    options: [plainOption("usd", "US dollars")],
  }),
]);
const TWO_PAGES = questionInput("Release", [
  textField("note", "Release note"),
  textField("signer", "Signer"),
]);

type QuestionInputDoc = typeof TEXT_QUESTION;

let session: RequestSession;
let width: number;

beforeEach(() => {
  width = window.innerWidth;
  setPhoneLayoutOnly(true);
  useRequestDraftStore.setState({ drafts: {} });
  useAuthStore.setState({
    profile: {
      userId: REQUEST_IDS.userId,
      userName: "Priya",
      email: "priya@example.com",
    },
  });
  vi.useFakeTimers();
  session = openRequestSession(true);
  mockSession.handle = session.handle;
});

afterEach(() => {
  cleanup();
  session.handle.dispose();
  mockSession.handle = null;
  duo.column = null;
  useAuthStore.setState({ profile: null });
  setPhoneLayoutOnly(false);
  window.innerWidth = width;
  restoreKeyboardEnvironment();
  DeliverableResizeObserver.instances.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Lets every pending frame and tap fallback run. */
function settle(): void {
  act(() => {
    vi.advanceTimersByTime(300);
  });
}

function seat(
  cards: ReadonlyArray<{
    readonly id: string;
    readonly input: QuestionInputDoc;
  }>,
): void {
  seatRequests(
    session,
    OWNER_ACCESS,
    cards.map(({ id, input }) => inputRequest(id, input, {})),
  );
}

function card(id: string, input: QuestionInputDoc): ReactNode {
  return (
    <RequestQuestionCard askedAt={null} stamp={stampOf(id, input, null)} />
  );
}

function Tile(props: {
  readonly name: string;
  readonly chatId: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <section
      data-testid="chat-tile"
      data-node-id={props.chatId}
      aria-label={props.name}
    >
      {props.children}
    </section>
  );
}

function TileProbe(props: { readonly chatId: string }): ReactNode {
  const editing = useMobileQuestionEditingForTile(null, props.chatId, null);
  return (
    <output aria-label={props.chatId}>{editing?.kind ?? "at rest"}</output>
  );
}

function wrap(children: ReactNode): ReactNode {
  return (
    <TooltipProvider>
      <ChatAttachmentScopeContext.Provider value={SCOPE}>
        {children}
      </ChatAttachmentScopeContext.Provider>
    </TooltipProvider>
  );
}

/** The phone header and status bar beside `children`, in one router. */
async function renderShell(children: ReactNode): Promise<void> {
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <MobileAppHeader />
        {children}
        <MobileAppStatusBar />
      </>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await act(() => router.load());
  render(
    <QueryClientProvider client={new QueryClient()}>
      {wrap(<RouterProvider router={router} />)}
    </QueryClientProvider>,
  );
}

function tile(name: string): HTMLElement {
  return screen.getByRole("region", { name });
}

function editingKind(element: HTMLElement): string | null {
  return element.getAttribute("data-mobile-question-editing");
}

function markedCards(element: HTMLElement): number {
  return element.querySelectorAll("[data-mobile-question-editing-card]").length;
}

function focus(element: HTMLElement): void {
  act(() => {
    element.focus();
  });
}

function liveEditor(): { readonly dom: HTMLElement; readonly editor: Editor } {
  const dom = document.querySelector<HTMLElement>("[data-composer-editor]");
  if (dom === null) throw new Error("no live editor");
  const editor: unknown = Reflect.get(dom, "editor");
  if (!(editor instanceof Editor)) throw new Error("no tiptap editor on dom");
  return { dom, editor };
}

function typeAnswer(text: string): void {
  act(() => {
    liveEditor().editor.commands.setContent({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    });
  });
}

/** A finger going down and up on `target`, with the focus lost in between. */
function tapAway(target: HTMLElement): void {
  fireEvent.pointerDown(target);
  act(() => {
    liveEditor().dom.blur();
  });
  fireEvent.pointerUp(target);
}

function appHeader(): HTMLElement {
  return screen.getByTestId("app-header");
}

async function openTextQuestion(outside: ReactNode): Promise<HTMLElement> {
  seat([{ id: "q1", input: TEXT_QUESTION }]);
  await renderShell(
    <>
      <Tile name="Front" chatId="chat-front">
        {card("q1", TEXT_QUESTION)}
      </Tile>
      {outside}
    </>,
  );
  focus(screen.getByRole("textbox", { name: "Project name" }));
  return tile("Front");
}

describe("mobile question editing on a desktop window", () => {
  it("leaves the card, header and status bar as they are", async () => {
    setPhoneLayoutOnly(false);
    window.innerWidth = 1024;
    const front = await openTextQuestion(<TileProbe chatId="chat-front" />);
    settle();

    expect(document.activeElement).toBe(liveEditor().dom);
    expect(editingKind(front)).toBeNull();
    expect(markedCards(front)).toBe(0);
    expect(appHeader().hidden).toBe(false);
    expect(screen.getByTestId("app-status-bar")).toBeTruthy();
    expect(screen.getByRole("status", { name: "chat-front" }).textContent).toBe(
      "at rest",
    );
  });
});

describe("mobile question editing of a transcript question", () => {
  it("marks only the tile being typed in, and takes the app chrome away", async () => {
    seat([
      { id: "q1", input: TEXT_QUESTION },
      { id: "q2", input: OTHER_QUESTION },
    ]);
    await renderShell(
      <>
        <Tile name="Front" chatId="chat-front">
          {card("q1", TEXT_QUESTION)}
        </Tile>
        <Tile name="Retained" chatId="chat-retained">
          {card("q2", OTHER_QUESTION)}
        </Tile>
        <TileProbe chatId="chat-front" />
        <TileProbe chatId="chat-retained" />
      </>,
    );
    expect(appHeader().hidden).toBe(false);
    expect(screen.getByTestId("app-status-bar")).toBeTruthy();

    focus(screen.getByRole("textbox", { name: "Project name" }));
    settle();

    expect(editingKind(tile("Front"))).toBe("transcript");
    expect(markedCards(tile("Front"))).toBe(1);
    expect(editingKind(tile("Retained"))).toBeNull();
    expect(markedCards(tile("Retained"))).toBe(0);
    expect(appHeader().hidden).toBe(true);
    expect(screen.queryByTestId("app-status-bar")).toBeNull();
    expect(screen.getByRole("status", { name: "chat-front" }).textContent).toBe(
      "transcript",
    );
    expect(
      screen.getByRole("status", { name: "chat-retained" }).textContent,
    ).toBe("at rest");
  });

  it.each(["open", "open-upright"] as const)(
    "hides the iPhone Duo's rail (%s) with the header, and brings it back after",
    async (column) => {
      duo.column = column;
      await openTextQuestion(<button type="button">Outside</button>);
      settle();
      expect(screen.queryByRole("button", { name: "Usage limits" })).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Notifications" }),
      ).toBeNull();

      focus(screen.getByRole("button", { name: "Outside" }));
      settle();
      expect(screen.getByRole("button", { name: "Usage limits" })).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Notifications" }),
      ).toBeTruthy();
    },
  );

  it("never drops the layout while the static answer box becomes the editor", async () => {
    seat([{ id: "q1", input: TEXT_QUESTION }]);
    await renderShell(
      <Tile name="Front" chatId="chat-front">
        {card("q1", TEXT_QUESTION)}
      </Tile>,
    );
    const front = tile("Front");
    const changes: MutationRecord[] = [];
    const observer = new MutationObserver((records) => {
      changes.push(...records);
    });
    observer.observe(front, {
      attributes: true,
      attributeFilter: ["data-mobile-question-editing"],
      attributeOldValue: true,
    });
    const box = screen.getByRole("textbox", { name: "Project name" });

    focus(box);
    // Chrome reports a blur with no next target as the static box goes away.
    fireEvent.focusOut(liveEditor().dom, { relatedTarget: null });
    settle();
    changes.push(...observer.takeRecords());
    observer.disconnect();

    expect(box.isConnected).toBe(false);
    expect(changes.map((change) => change.oldValue)).toEqual([null]);
    expect(editingKind(front)).toBe("transcript");
  });

  it("covers the typed answer of a choice question", async () => {
    seat([{ id: "q1", input: OTHER_QUESTION }]);
    await renderShell(
      <Tile name="Front" chatId="chat-front">
        {card("q1", OTHER_QUESTION)}
      </Tile>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Something else" }));
    settle();

    expect(document.activeElement).toBe(liveEditor().dom);
    expect(editingKind(tile("Front"))).toBe("transcript");
    expect(markedCards(tile("Front"))).toBe(1);
  });

  it("hides an unsent message box without replacing it", async () => {
    const owner = {
      epicId: "epic-1",
      chatId: "chat-front",
      viewTabId: "view-1",
      tileInstanceId: "tile-1",
    };
    const preLive: OpeningComposerPreLive = {
      isActive: true,
      settingsSeed: null,
      workspaceControls: null,
      onSubmitMessage: null,
      topSpacing: "normal",
      openingDraft: undefined,
      sendDisabled: false,
      sendDisabledHint: null,
      sendDisabledNotice: "toast",
      activeTurnStatus: "running",
      stopDisabled: false,
    };
    seat([{ id: "q1", input: TEXT_QUESTION }]);
    await renderShell(
      <>
        <Tile name="Front" chatId="chat-front">
          {card("q1", TEXT_QUESTION)}
          <TabHostContext value="host-a">
            <ComposerStartupTileContext value={owner}>
              <OpeningChatComposerOwner
                returning={false}
                tile={owner}
                topJoin={null}
                hostId="host-a"
                preLive={preLive}
                routeMatches
                presented
                liveReadOnly={false}
                composing={false}
              >
                {null}
              </OpeningChatComposerOwner>
            </ComposerStartupTileContext>
          </TabHostContext>
        </Tile>
        <button type="button">Outside</button>
      </>,
    );
    const message = screen.getByRole("textbox", { name: "Message" });
    fireEvent.change(message, { target: { value: "half a thought" } });

    focus(screen.getByRole("textbox", { name: "Project name" }));
    settle();
    expect(message.closest("[hidden]")).not.toBeNull();

    focus(screen.getByRole("button", { name: "Outside" }));
    settle();
    expect(message.closest("[hidden]")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Message" })).toBe(message);
    expect(message).toHaveProperty("value", "half a thought");
  });
});

describe("leaving a mobile question answer", () => {
  it("holds the layout until an outside button's click has run", async () => {
    const seenOnClick: (string | null)[] = [];
    const front = await openTextQuestion(
      <button
        type="button"
        onClick={() => {
          seenOnClick.push(editingKind(tile("Front")));
        }}
      >
        Outside
      </button>,
    );
    const outside = screen.getByRole("button", { name: "Outside" });

    tapAway(outside);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(editingKind(front)).toBe("transcript");
    expect(appHeader().hidden).toBe(true);
    fireEvent.click(outside);
    settle();

    expect(seenOnClick).toEqual(["transcript"]);
    expect(editingKind(front)).toBeNull();
    expect(markedCards(front)).toBe(0);
    expect(appHeader().hidden).toBe(false);
    expect(screen.getByTestId("app-status-bar")).toBeTruthy();
  });

  it.each([
    { name: "Send answer", answers: 1 },
    { name: "Skip", answers: 0 },
  ])("lets a tap on $name reach the card", async ({ name, answers }) => {
    const front = await openTextQuestion(null);
    typeAnswer("Apollo");
    raiseNativeKeyboard(IPHONE_17);
    const button = screen.getByRole("button", { name: new RegExp(`^${name}`) });

    tapAway(button);
    lowerNativeKeyboard();
    expect(editingKind(front)).toBe("transcript");
    fireEvent.click(button);
    settle();

    const sent = session.sent.filter((frame) => frame.kind === "requestAnswer");
    expect(sent).toHaveLength(1);
    expect(sent[0].answers?.length ?? 0).toBe(answers);
    expect(editingKind(front)).toBeNull();
    expect(appHeader().hidden).toBe(false);
  });

  it("restores the layout when a press gets no click", async () => {
    const front = await openTextQuestion(<p>Elsewhere</p>);

    tapAway(screen.getByText("Elsewhere"));
    settle();

    expect(editingKind(front)).toBeNull();
  });

  it("stays through a finger scrolling outside the card", async () => {
    const front = await openTextQuestion(<p>Elsewhere</p>);
    const elsewhere = screen.getByText("Elsewhere");

    fireEvent.pointerDown(elsewhere);
    fireEvent.pointerCancel(elsewhere);
    settle();
    expect(editingKind(front)).toBe("transcript");

    fireEvent.pointerDown(elsewhere);
    fireEvent.pointerUp(elsewhere);
    fireEvent.click(elsewhere);
    settle();
    expect(editingKind(front)).toBeNull();
  });

  it.each(["the answer's own mention menu", "a text entry popup"])(
    "stays while focus is in %s",
    async (popup) => {
      const front = await openTextQuestion(null);
      const surface = front
        .querySelector("[data-composer-shell]")
        ?.getAttribute("data-composer-shell");
      if (!surface) throw new Error("no answer surface");
      const menu = document.body.appendChild(document.createElement("div"));
      menu.setAttribute(
        popup === "a text entry popup"
          ? "data-text-entry-popup"
          : "data-composer-menu-owner",
        surface,
      );
      const entry = menu.appendChild(document.createElement("button"));

      focus(entry);
      settle();
      expect(editingKind(front)).toBe("transcript");

      menu.removeAttribute("data-text-entry-popup");
      menu.setAttribute("data-composer-menu-owner", "another-box");
      act(() => {
        entry.blur();
      });
      focus(entry);
      settle();
      expect(editingKind(front)).toBeNull();
      menu.remove();
    },
  );

  it("restores the layout when the keyboard that opened goes down", async () => {
    const front = await openTextQuestion(null);

    raiseNativeKeyboard(IPHONE_17);
    expect(editingKind(front)).toBe("transcript");
    lowerNativeKeyboard();

    expect(editingKind(front)).toBeNull();
    expect(appHeader().hidden).toBe(false);
    focus(liveEditor().dom);
    expect(editingKind(front)).toBe("transcript");
  });

  it("restores the layout when the question settles", () => {
    seat([{ id: "q1", input: TEXT_QUESTION }]);
    const shown = (settled: boolean): ReactNode =>
      wrap(
        <>
          <Tile name="Front" chatId="chat-front">
            <RequestQuestionCard
              askedAt={null}
              stamp={stampOf(
                "q1",
                TEXT_QUESTION,
                settled ? settlement({ outcome: "skipped" }) : null,
              )}
            />
          </Tile>
          <TileProbe chatId="chat-front" />
        </>,
      );
    const view = render(shown(false));
    focus(screen.getByRole("textbox", { name: "Project name" }));
    expect(editingKind(tile("Front"))).toBe("transcript");

    view.rerender(shown(true));

    expect(editingKind(tile("Front"))).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("at rest");
  });

  it("restores the layout when the card unmounts", () => {
    seat([{ id: "q1", input: TEXT_QUESTION }]);
    const shown = (mounted: boolean): ReactNode =>
      wrap(
        <>
          <Tile name="Front" chatId="chat-front">
            {mounted ? card("q1", TEXT_QUESTION) : null}
          </Tile>
          <TileProbe chatId="chat-front" />
        </>,
      );
    const view = render(shown(true));
    focus(screen.getByRole("textbox", { name: "Project name" }));
    expect(screen.getByRole("status").textContent).toBe("transcript");

    view.rerender(shown(false));

    expect(editingKind(tile("Front"))).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("at rest");
  });
});

describe("turning the page of a question being typed", () => {
  it.each(["Enter", "Next question"])(
    "carries the focus to the next page on %s",
    async (how) => {
      // Return submits only where a keyboard does: a touch phone's breaks the
      // line. A narrow window with a mouse takes this same layout.
      if (how === "Enter") {
        setPhoneLayoutOnly(false);
        window.innerWidth = 400;
      }
      seat([{ id: "q1", input: TWO_PAGES }]);
      await renderShell(
        <Tile name="Front" chatId="chat-front">
          {card("q1", TWO_PAGES)}
        </Tile>,
      );
      focus(screen.getByRole("textbox", { name: "Release note" }));
      typeAnswer("Ships today");

      if (how === "Enter") {
        fireEvent.keyDown(liveEditor().dom, { key: "Enter" });
      } else {
        const next = screen.getByRole("button", { name: how });
        tapAway(next);
        fireEvent.click(next);
      }
      settle();

      const second = screen.getByRole("textbox", { name: "Signer" });
      expect(second.contains(document.activeElement)).toBe(true);
      expect(editingKind(tile("Front"))).toBe("transcript");
      expect(markedCards(tile("Front"))).toBe(1);
    },
  );

  it("moves no focus on a desktop window", () => {
    setPhoneLayoutOnly(false);
    window.innerWidth = 1024;
    seat([{ id: "q1", input: TWO_PAGES }]);
    render(wrap(card("q1", TWO_PAGES)));
    focus(screen.getByRole("textbox", { name: "Release note" }));

    fireEvent.click(screen.getByRole("button", { name: "Next question" }));
    settle();

    expect(document.querySelector("[data-composer-editor]")).toBeNull();
  });
});

function interviewQuestion(
  options: InterviewQuestion["options"],
): InterviewQuestion {
  return {
    questionId: "notes",
    question: "What else should we include?",
    header: null,
    options,
    multiSelect: false,
    allowsCustomAnswer: null,
  };
}

describe("mobile question editing of an interview", () => {
  it("ends editing when an offline interview unmounts", () => {
    const view = render(
      wrap(
        <>
          <TileProbe chatId="chat-front" />
          <Tile name="Front" chatId="chat-front">
            <PendingInterviewCard
              epicId={REQUEST_IDS.epicId}
              chatId={REQUEST_IDS.chatId}
              blockId="offline"
              questions={[interviewQuestion([])]}
              isActive
              isBusy={false}
              onSubmit={null}
              onSkip={null}
              navigationHighlighted={false}
            />
          </Tile>
        </>,
      ),
    );
    focus(screen.getByRole("textbox"));
    expect(screen.getByRole("status").textContent).toBe("interview");
    view.rerender(wrap(<TileProbe chatId="chat-front" />));
    expect(screen.getByRole("status").textContent).toBe("at rest");
  });

  it.each([
    { field: "free-text", options: [] },
    {
      field: "Type your answer",
      options: [{ label: "Nothing", description: "", preview: null }],
    },
  ])("marks the card from its $field answer", async ({ field, options }) => {
    await renderShell(
      <Tile name="Front" chatId="chat-front">
        <PendingInterviewCard
          epicId={REQUEST_IDS.epicId}
          chatId={REQUEST_IDS.chatId}
          blockId="interview-1"
          questions={[interviewQuestion(options)]}
          isActive
          isBusy={false}
          onSubmit={() => null}
          onSkip={() => null}
          navigationHighlighted={false}
        />
      </Tile>,
    );

    if (field === "Type your answer") {
      fireEvent.click(screen.getByRole("button", { name: "Something else" }));
    }
    focus(screen.getByRole("textbox"));
    settle();

    expect(editingKind(tile("Front"))).toBe("interview");
    expect(markedCards(tile("Front"))).toBe(1);
    expect(
      screen
        .getByTestId("interview-card")
        .hasAttribute("data-mobile-question-editing-card"),
    ).toBe(true);
    expect(appHeader().hidden).toBe(true);
  });
});

const SCROLL_HEIGHT = 2000;
const VIEW_HEIGHT = 400;
const SAVED_TOP = 100;
/** The card's place in the scrolled content: below the view at `SAVED_TOP`. */
const CARD_TOP = 450;
const CARD_HEIGHT = 150;
/** Where the card's foot sits 8px above the view's. */
const REVEALED_TOP = CARD_TOP + CARD_HEIGHT - (VIEW_HEIGHT - 8);

function rect(top: number, height: number): DOMRect {
  return new DOMRect(0, top, 300, height);
}

/** A transcript scroller with stubbed boxes around one open question. */
function ScrollerFixture(props: { readonly followingEnd: boolean }): ReactNode {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const followingRef = useRef(props.followingEnd);
  const readerPositionGenerationRef = useRef(0);
  const editing = useMobileTranscriptQuestionEditing("tile-1", "chat-front");
  const getScroller = useCallback(() => scrollerRef.current, []);
  useMobileTranscriptQuestionView({
    session: editing,
    getScroller,
    isFollowingEndRef: followingRef,
    readerPositionGenerationRef,
  });
  const attachScroller = useCallback((node: HTMLDivElement | null) => {
    scrollerRef.current = node;
    if (node === null) return;
    Object.defineProperties(node, {
      scrollTop: { value: SAVED_TOP, writable: true },
      scrollHeight: { value: SCROLL_HEIGHT },
      clientHeight: { value: VIEW_HEIGHT },
    });
    node.getBoundingClientRect = () => rect(0, VIEW_HEIGHT);
  }, []);
  const attachCard = useCallback((node: HTMLDivElement | null) => {
    if (node === null) return;
    node.getBoundingClientRect = () =>
      rect(CARD_TOP - (scrollerRef.current?.scrollTop ?? 0), CARD_HEIGHT);
  }, []);
  return (
    <section data-testid="chat-tile" data-node-id="chat-front">
      <div
        ref={attachScroller}
        aria-label="Transcript"
        role="log"
        onWheel={() => {
          readerPositionGenerationRef.current += 1;
        }}
      >
        <div ref={attachCard} data-request-card="">
          <textarea
            aria-label="Answer"
            data-question-answer-input="transcript"
          />
        </div>
      </div>
      <button type="button">Outside</button>
    </section>
  );
}

describe("useMobileTranscriptQuestionView", () => {
  function openCard(followingEnd: boolean): HTMLElement {
    vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
    render(<ScrollerFixture followingEnd={followingEnd} />);
    const scroller = screen.getByRole("log");
    focus(screen.getByRole("textbox", { name: "Answer" }));
    settle();
    return scroller;
  }

  function leave(): void {
    focus(screen.getByRole("button", { name: "Outside" }));
    settle();
  }

  it("brings a clipped card into view and puts the reader back on leaving", () => {
    const scroller = openCard(false);
    expect(scroller.scrollTop).toBe(REVEALED_TOP);

    leave();

    expect(scroller.scrollTop).toBe(SAVED_TOP);
  });

  it("keeps the same question offset when earlier history grows", () => {
    const scroller = openCard(false);
    const card = screen.getByRole("textbox").closest("[data-request-card]");
    if (!card) throw new Error("question missing");
    const added = 320;
    card.getBoundingClientRect = () =>
      rect(CARD_TOP + added - scroller.scrollTop, CARD_HEIGHT);
    scroller.scrollTop += added;
    leave();
    expect(scroller.scrollTop).toBe(SAVED_TOP + added);
  });

  it("leaves the view at the end for a reader who was following it", () => {
    const scroller = openCard(true);

    leave();

    expect(scroller.scrollTop).toBe(REVEALED_TOP);
  });

  it("reveals the card again after a resize, but not after the reader scrolls", () => {
    const scroller = openCard(false);
    const resize = (height: number): void => {
      scroller.getBoundingClientRect = () => rect(0, height);
      act(() => {
        DeliverableResizeObserver.deliver();
      });
      settle();
    };
    act(() => {
      DeliverableResizeObserver.deliver();
    });
    settle();
    resize(VIEW_HEIGHT - 50);
    expect(scroller.scrollTop).toBe(REVEALED_TOP + 50);

    fireEvent.wheel(scroller);
    scroller.scrollTop = 20;
    resize(VIEW_HEIGHT - 80);
    expect(scroller.scrollTop).toBe(20);

    leave();
    expect(scroller.scrollTop).toBe(20);
  });
});
