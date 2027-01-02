import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useId } from "react";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import type { ChatRequestStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import type { CourierChatScope } from "@/components/courier/courier-chat-scope";
import { CourierOtherPersonContext } from "@/components/courier/courier-other-person";
import { CourierThreadContext } from "@/components/courier/courier-thread-context";
import type { CourierThreadMarks } from "@/components/courier/courier-thread-marks";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  clearCourierReply,
  readCourierReply,
} from "@/stores/courier/courier-reply-store";
import {
  answerRow,
  seatAskingBlock,
  row,
  withScope,
  type RequestAnswerScope,
} from "@/components/chat/__tests__/request-answer-fixtures";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  choiceField,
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

const NOW = 1_700_000_000_000;
const OWNER_ID = "owner-1";
const ANSWER_ID = "request-answer:q1";
const SCOPE: CourierChatScope = {
  taskId: REQUEST_IDS.epicId,
  chatId: REQUEST_IDS.chatId,
  hostId: "host-a",
  botChatId: REQUEST_IDS.chatId,
  botName: "Helper",
  botTitle: null,
  canCreateThread: true,
};
const QUESTION = questionInput("Currency", [
  choiceField("currency", {
    label: "Currency",
    pick: null,
    options: [plainOption("usd", "US dollars")],
  }),
]);
const ANSWERED_STAMP = stampOf(
  "q1",
  QUESTION,
  settlement({
    answers: [
      { fieldId: "currency", value: { optionIds: ["usd"], text: null } },
    ],
  }),
);
const identityProbe = vi.hoisted(() => ({
  componentIds: new Set<string>(),
  names: new Map<
    string,
    { readonly displayName: string; readonly avatarUrl: null }
  >(),
}));
const mockSession = vi.hoisted<{ handle: ChatSessionStoreHandle | null }>(
  () => ({ handle: null }),
);

interface StubMediaQueryList {
  readonly matches: boolean;
  readonly media: string;
  readonly onchange: null;
  readonly addEventListener: Mock<(type: string, listener: () => void) => void>;
  readonly removeEventListener: Mock<
    (type: string, listener: () => void) => void
  >;
  readonly dispatchEvent: Mock<(event: Event) => boolean>;
}

// A bubble's actions are drawn when the page is idle, which it is here at once.
vi.mock("@/lib/when-idle", () => ({
  whenIdle: (run: () => void) => {
    run();
    return () => undefined;
  },
}));

vi.mock("@/hooks/identity/use-person-identity", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/identity/use-person-identity")
  >()),
  usePersonIdentityResolver: () => {
    identityProbe.componentIds.add(useId());
    return (userId: string) => identityProbe.names.get(userId) ?? null;
  },
}));
vi.mock("@/lib/registries/chat-session-registry", () => ({
  useExistingChatSessionHandle: () => mockSession.handle,
}));

let session: RequestSession;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  identityProbe.componentIds.clear();
  identityProbe.names.clear();
  warmEpic(REQUEST_IDS.epicId, [
    chatProjection(REQUEST_IDS.chatId, {
      title: SCOPE.botName,
      userId: "viewer",
      hostId: SCOPE.hostId,
      chatKind: "bot",
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(REQUEST_IDS.epicId);
  if (handle === null) throw new Error("The answer reader task did not open");
  handleHostIds.set(handle, SCOPE.hostId);
  session = openRequestSession(true);
  mockSession.handle = session.handle;
  seatRequests(session, OWNER_ACCESS, []);
});

afterEach(() => {
  cleanup();
  clearCourierReply({ hostId: SCOPE.hostId, chatId: SCOPE.chatId });
  coolAllEpics();
  session.handle.dispose();
  mockSession.handle = null;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function answerActionScope(skin: boolean): RequestAnswerScope {
  const handle = __getOpenEpicRegistryForTests().peek(REQUEST_IDS.epicId);
  if (handle === null) throw new Error("The answer reader task is not open");
  return { kind: "courier", value: SCOPE, skin, epicSession: handle };
}

function threadMarks(
  memberId: string | null,
  answerLoaded: boolean,
): CourierThreadMarks {
  return {
    dayBefore: new Map(),
    botBubbleTime: new Map(),
    personBubbleTime: answerLoaded
      ? new Map([[ANSWER_ID, { at: NOW + 10, label: "10:00 AM" }]])
      : new Map(),
    afterRunEnd: new Set(),
    group: true,
    botFace: true,
    authorStart: new Set(),
    otherPersonRows: new Map([[ANSWER_ID, memberId]]),
    cardRunTime: new Map(),
    unreadFrom: null,
    unreadReply: null,
    unreadCount: 0,
    unreadMore: false,
  };
}

function renderOtherPersonAnswer(memberId: string | null): void {
  seatAskingBlock(session, ANSWERED_STAMP, null);
  render(
    withScope(
      <CourierOtherPersonContext value>
        <CourierThreadContext value={threadMarks(memberId, true)}>
          <UserMessageBody actions={null} message={answerRow("q1", NOW + 10)} />
        </CourierThreadContext>
      </CourierOtherPersonContext>,
      answerActionScope(true),
    ),
  );
}

function renderAnswerWithoutActions(
  id: string,
  skin: boolean,
  stamp: ChatRequestStamp,
): void {
  seatAskingBlock(session, stamp, null);
  render(
    withScope(
      <UserMessageBody actions={null} message={answerRow(id, NOW + 10)} />,
      answerActionScope(skin),
    ),
  );
}

function expectNoActionFrame(): void {
  const bubble = document.querySelector("[data-request-answer]");
  const frame = bubble?.querySelector(":scope > div");
  expect(document.querySelector("[data-courier-bubble-group]")).toBeNull();
  expect(document.querySelector("[data-courier-bubble-box]")).toBeNull();
  expect(frame?.hasAttribute("tabindex")).toBe(false);
  expect(frame?.getAttribute("style") ?? "").toBe("");
}

function stubMatchMedia(): Mock<(media: string) => StubMediaQueryList> {
  const matchMedia = vi.fn((media: string): StubMediaQueryList => ({
    matches: false,
    media,
    onchange: null,
    addEventListener: vi.fn<(type: string, listener: () => void) => void>(),
    removeEventListener: vi.fn<(type: string, listener: () => void) => void>(),
    dispatchEvent: vi.fn<(event: Event) => boolean>().mockReturnValue(true),
  }));
  vi.stubGlobal("matchMedia", matchMedia);
  return matchMedia;
}

describe("answer action setup", () => {
  it("skips frame setup for a question answer in the detailed view", () => {
    renderAnswerWithoutActions("q1", false, ANSWERED_STAMP);
    expectNoActionFrame();
  });

  it("skips frame setup for a permission answer in the focused view", () => {
    renderAnswerWithoutActions(
      "p1",
      true,
      stampOf("p1", null, settlement({ outcome: "allowedOnce" })),
    );
    expectNoActionFrame();
  });

  it("does not subscribe to media queries for a detailed question answer", () => {
    const matchMedia = stubMatchMedia();
    renderAnswerWithoutActions("q1", false, ANSWERED_STAMP);
    expect(matchMedia).not.toHaveBeenCalled();
  });

  it("does not subscribe to media queries for a focused permission answer", () => {
    const matchMedia = stubMatchMedia();
    renderAnswerWithoutActions(
      "p1",
      true,
      stampOf("p1", null, settlement({ outcome: "allowedOnce" })),
    );
    expect(matchMedia).not.toHaveBeenCalled();
  });

  it("keeps an actionable question the same width as a plain person bubble and a permission bubble unnarrowed", () => {
    seatAskingBlock(session, ANSWERED_STAMP, null);
    const question = render(
      withScope(
        <>
          <UserMessageBody actions={null} message={answerRow("q1", NOW + 10)} />
          <UserMessageBody actions={null} message={row("plain", "user", [])} />
        </>,
        answerActionScope(true),
      ),
    );
    const questionFrame = document.querySelector(
      "[data-request-answer] [data-courier-bubble-box]",
    );
    const plainFrame = Array.from(
      document.querySelectorAll("[data-courier-bubble-box]"),
    ).find((frame) => frame.closest("[data-request-answer]") === null);
    expect(questionFrame?.className).toBe(plainFrame?.className);
    question.unmount();

    seatAskingBlock(
      session,
      stampOf("p1", null, settlement({ outcome: "allowedOnce" })),
      null,
    );
    render(
      withScope(
        <>
          <UserMessageBody actions={null} message={answerRow("p1", NOW + 10)} />
          <UserMessageBody actions={null} message={row("plain", "user", [])} />
        </>,
        answerActionScope(false),
      ),
    );
    const permissionFrame = document.querySelector(
      "[data-request-answer] > div",
    );
    const detailedPlainFrame = Array.from(
      document.querySelectorAll("[data-user-message-display] > div"),
    ).find((frame) => frame.closest("[data-request-answer]") === null);
    expect(permissionFrame?.className).toBe(detailedPlainFrame?.className);
  });
});

describe("identity for an answer bubble's actions", () => {
  it("does not look up the viewer's identity when drawing their own answer without a query client", () => {
    seatAskingBlock(session, ANSWERED_STAMP, null);
    render(
      withScope(
        <UserMessageBody actions={null} message={answerRow("q1", NOW + 10)} />,
        answerActionScope(true),
      ),
    );

    expect(screen.getByRole("button", { name: "Reply" })).toBeTruthy();
    expect(identityProbe.componentIds.size).toBe(0);
  });

  it("looks up another answerer's identity once per render", () => {
    identityProbe.names.set(OWNER_ID, {
      displayName: "Priya Owner",
      avatarUrl: null,
    });
    renderOtherPersonAnswer(OWNER_ID);

    expect(identityProbe.componentIds.size).toBe(1);
  });

  it("does not look up an unnamed answerer and replies as Teammate", () => {
    renderOtherPersonAnswer(null);
    expect(identityProbe.componentIds.size).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));

    expect(
      readCourierReply({ hostId: SCOPE.hostId, chatId: SCOPE.chatId }),
    ).toEqual({
      author: "Teammate",
      text: "US dollars",
      quoted: { kind: "message", messageId: ANSWER_ID },
    });
  });
});
