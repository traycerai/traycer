import {
  afterEach,
  beforeEach,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import {
  abandonTaskOpen,
  commitOpeningPane,
  noteChatBytes,
  openingEndLanded,
  openingRowLanded,
  resolveOpeningJump,
  resolveOpeningMessage,
  selectRoute,
  selectPane,
  withTaskInput,
} from "../task-open";
import { rememberChatPreview, rememberReading } from "../task-open-paint";
import {
  chatTranscriptJumpKey,
  openWithTranscriptJump,
  useChatTranscriptJumpStore,
  type ChatTranscriptJumpTarget,
} from "@/stores/chats/chat-transcript-jump-store";

let warn: MockInstance;
let root: HTMLElement;
let transcript: HTMLElement;
function lines(): string {
  return warn.mock.calls.map(([line]) => String(line)).join("\n");
}
function mount(hostId: string, instanceId: string): () => void {
  const dispose = commitOpeningPane({
    element: root,
    epicId: "epic",
    tabId: "tab",
    hostId,
    node: { id: "chat", instanceId, type: "chat" },
  });
  if (!dispose) throw new Error("Expected an active observation");
  return dispose;
}
function frames(): void {
  vi.advanceTimersByTime(50);
}
beforeEach(() => {
  vi.useFakeTimers();
  useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
  localStorage.setItem("traycer:perf:telemetry", "1");
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  root = document.createElement("div");
  root.dataset.active = "true";
  transcript = document.createElement("div");
  transcript.dataset.openRow = "stale";
  root.append(transcript);
  document.body.append(root);
});
afterEach(() => {
  abandonTaskOpen();
  useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
  root.remove();
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("holds a host-pinned journey for the right host and sibling and separates byte arrival from DOM", () => {
  selectRoute(
    {
      epicId: "epic",
      tabId: "tab",
      hostId: "owner",
      resource: "chat",
      instance: "right",
    },
    "link",
  );
  const wrongHost = mount("other", "right");
  noteChatBytes("epic", "other", "chat");
  frames();
  expect(lines()).not.toContain('"stage":"shell"');
  expect(lines()).not.toContain('"stage":"content-ready"');
  wrongHost();
  const wrongSibling = mount("owner", "other-slot");
  noteChatBytes("epic", "owner", "chat");
  frames();
  expect(lines()).not.toContain('"stage":"shell"');
  expect(lines()).not.toContain('"stage":"content-ready"');
  wrongSibling();
  const right = mount("owner", "right");
  noteChatBytes("epic", "owner", "chat");
  frames();
  expect(lines()).toContain('"stage":"content-ready"');
  expect(lines()).not.toContain('"stage":"dom-ready"');
  expect(lines()).not.toContain('"stage":"useful-paint"');
  right();
});

it("uses the saved warm row after concealment and waits for a resolved assistant occurrence", () => {
  transcript.innerHTML =
    '<div data-row-key="stale"><span data-chat-find-unit>Stale synthetic text</span></div>';
  rememberReading(transcript, {
    mode: "free-scrolling",
    anchorMessageId: "assistant:turn:part:1",
    anchorRowKey: "assistant:turn",
    anchorIndex: 1,
    offset: 0,
  });
  selectRoute(
    { epicId: "epic", tabId: "tab", resource: "chat", instance: "right" },
    "link",
  );
  const hidden = mount("owner", "right");
  frames();
  expect(lines()).not.toContain('"stage":"dom-ready"');
  hidden();
  transcript.innerHTML +=
    '<div data-row-key="assistant:turn:part:1"><span data-chat-find-unit>Saved synthetic text</span></div>';
  const sibling = document.createElement("div");
  sibling.innerHTML =
    '<div data-open-row="assistant:turn:part:1"><div data-row-key="assistant:turn:part:1"><span data-chat-find-unit>Stale sibling draft</span></div></div>';
  document.body.append(sibling);
  const revealed = mount("owner", "right");
  frames();
  expect(lines()).toContain('"stage":"dom-ready"');
  expect(lines()).not.toContain('"stage":"content-ready"');
  expect(lines()).not.toContain('"stage":"useful-paint"');
  revealed();

  abandonTaskOpen();
  warn.mockClear();
  selectRoute(
    {
      epicId: "epic",
      tabId: "tab",
      resource: "chat",
      instance: "right",
      anchor: { kind: "message", id: "original" },
    },
    "link",
  );
  const jump = mount("owner", "right");
  resolveOpeningMessage("right", "original", "assistant:turn");
  openingRowLanded(transcript, "wrong", null, () => "assistant:turn:part:1");
  openingRowLanded(
    sibling.querySelector<HTMLElement>("[data-open-row]"),
    "assistant:turn",
    null,
    () => "assistant:turn:part:1",
  );
  frames();
  expect(lines()).not.toContain('"stage":"dom-ready"');
  openingRowLanded(
    transcript,
    "assistant:turn",
    null,
    () => "assistant:turn:part:1",
  );
  frames();
  expect(lines()).toContain('"stage":"dom-ready"');
  expect(lines()).not.toContain('"stage":"useful-paint"');
  jump();
  sibling.remove();
});

it("lands agent message and end jumps only from their focused transcript", () => {
  transcript.innerHTML =
    '<div data-row-key="assistant:turn:part:1"><span data-chat-find-unit>Message text</span></div>';
  selectRoute(
    { epicId: "epic", tabId: "tab", resource: "chat", instance: "right" },
    "link",
  );
  const focusedPane = mount("owner", "right");
  const peer = { id: "chat", hostId: "owner" };
  const openPeer = () =>
    selectPane(
      { epicId: "epic", tabId: "tab", instance: "right" },
      performance.now(),
      "selection",
    );
  withTaskInput(
    "selection",
    peer,
    { kind: "message", id: "original" },
    openPeer,
  );
  resolveOpeningMessage("right", "original", "assistant:turn");
  const rowKey = vi.fn(() => "assistant:turn:part:1");
  openingRowLanded(transcript, "other-message", null, rowKey);
  expect(rowKey).not.toHaveBeenCalled();
  openingRowLanded(transcript, "assistant:turn", null, rowKey);
  expect(rowKey).toHaveBeenCalledOnce();
  frames();
  expect(lines()).toContain('"stage":"dom-ready"');

  abandonTaskOpen();
  warn.mockClear();
  transcript.dataset.openTail = "tail";
  transcript.innerHTML =
    '<div data-row-key="tail"><span data-chat-find-unit>Tail text</span></div>';
  withTaskInput("selection", peer, { kind: "end" }, openPeer);
  const sibling = document.createElement("div");
  const siblingTranscript = document.createElement("div");
  siblingTranscript.dataset.openRow = "tail";
  sibling.append(siblingTranscript);
  document.body.append(sibling);
  openingEndLanded(siblingTranscript);
  frames();
  expect(lines()).not.toContain('"stage":"dom-ready"');
  openingEndLanded(transcript);
  frames();
  expect(lines()).toContain('"stage":"dom-ready"');
  sibling.remove();

  abandonTaskOpen();
  warn.mockClear();
  localStorage.removeItem("traycer:perf:telemetry");
  const disabledRowKey = vi.fn(() => "unused");
  withTaskInput(
    "selection",
    peer,
    { kind: "message", id: "disabled" },
    openPeer,
  );
  openingRowLanded(transcript, "disabled", null, disabledRowKey);
  openingEndLanded(transcript);
  expect(disabledRowKey).not.toHaveBeenCalled();
  expect(warn).not.toHaveBeenCalled();
  focusedPane();
});

it("observes a collapsed A2A tail through its message preview marker", () => {
  transcript.dataset.openTail = "tail";
  transcript.innerHTML =
    '<div data-row-key="tail"><div data-chat-message-preview>Collapsed assistant preview</div></div>';
  selectRoute(
    {
      epicId: "epic",
      tabId: "tab",
      resource: "chat",
      instance: "collapsed-tail",
      anchor: { kind: "end", landed: true },
    },
    "link",
  );
  const dispose = mount("owner", "collapsed-tail");
  frames();
  expect(lines()).toContain('"stage":"dom-ready"');
  expect(lines()).not.toContain('"stage":"useful-paint"');
  expect(lines()).not.toContain("Collapsed assistant preview");
  dispose();
});

it("holds a receipt jump over saved text until its projected sender card lands", () => {
  transcript.innerHTML =
    '<div data-row-key="saved"><span data-chat-find-unit>Saved text</span></div>';
  rememberReading(transcript, {
    mode: "free-scrolling",
    anchorMessageId: "saved",
    anchorRowKey: "saved",
    anchorIndex: 0,
    offset: 0,
  });
  const focusedPane = mount("owner", "right");
  const destination = { hostId: "owner", chatId: "chat", tileId: undefined };
  openWithTranscriptJump(
    destination,
    { kind: "receipt", messageId: "delivered-message" },
    () =>
      selectPane(
        { epicId: "epic", tabId: "tab", instance: "right" },
        performance.now(),
        "selection",
      ),
  );
  const key = chatTranscriptJumpKey("owner", "chat");
  const request = useChatTranscriptJumpStore.getState().requestsByChatId[key];
  if (!request) throw new Error("expected a parked receipt jump");
  frames();
  expect(lines()).not.toContain('"stage":"dom-ready"');
  expect(lines()).not.toContain('"stage":"useful-paint"');

  const rowKey = vi.fn(() => "receipt-row");
  resolveOpeningJump(
    "right",
    request.requestId - 1,
    "wrong-message",
    "wrong-card",
  );
  openingRowLanded(transcript, "wrong-message", "wrong-card", rowKey);
  expect(rowKey).not.toHaveBeenCalled();
  const sibling = document.createElement("div");
  sibling.innerHTML =
    '<div data-row-key="receipt-row"><span data-block-id="sender-card"><span data-chat-find-unit>Sibling card</span></span></div>';
  document.body.append(sibling);
  resolveOpeningJump(
    "right",
    request.requestId,
    "projected-message",
    "sender-card",
  );
  openingRowLanded(sibling, "projected-message", "sender-card", rowKey);
  openingRowLanded(transcript, "projected-message", "wrong-card", rowKey);
  openingRowLanded(transcript, "wrong-message", "sender-card", rowKey);
  expect(rowKey).not.toHaveBeenCalled();

  transcript.innerHTML =
    '<div data-row-key="receipt-row"><span data-block-id="sender-card"><span data-chat-find-unit>Projected sender card</span></span></div>';
  openingRowLanded(transcript, "projected-message", "sender-card", rowKey);
  expect(rowKey).toHaveBeenCalledOnce();
  frames();
  expect(lines()).toContain('"stage":"dom-ready"');
  expect(lines()).not.toMatch(
    /Saved text|delivered-message|receipt-row|sender-card/,
  );
  focusedPane();
  sibling.remove();
});

it("credits only the current same-tile chat jump, not an earlier inert preview", () => {
  root.dataset.openBound = "true";
  let visible = false;
  let hit: Element | null = null;
  vi.spyOn(Range.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(20, 20, 120, 16),
  );
  vi.spyOn(document, "elementFromPoint").mockImplementation(() => hit);
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 600, 600),
  );

  let dispose: (() => void) | undefined;
  try {
    const open = (target: ChatTranscriptJumpTarget): void =>
      openWithTranscriptJump(
        { hostId: "owner", chatId: "chat", tileId: "chat" },
        target,
        () =>
          selectPane(
            { epicId: "epic", tabId: "tab", instance: "right" },
            performance.now(),
            "selection",
          ),
      );
    const jumpKey = chatTranscriptJumpKey("owner", "chat");
    const latestParkedRequestId = () =>
      useChatTranscriptJumpStore.getState().requestsByChatId[jumpKey]
        ?.requestId;
    open({ kind: "message", messageId: "first-message" });
    const firstRequest =
      useChatTranscriptJumpStore.getState().requestsByChatId[jumpKey];
    if (!firstRequest) throw new Error("expected the first parked jump");
    transcript.innerHTML =
      '<div data-row-key="first-row"><span data-open-inert>First selected preview</span></div>';
    const firstPreview =
      transcript.querySelector<HTMLElement>("[data-open-inert]");
    if (!firstPreview) throw new Error("expected the inert chat preview");
    Object.defineProperty(firstPreview, "checkVisibility", {
      configurable: true,
      value: () => visible,
    });
    hit = firstPreview;
    rememberChatPreview(
      firstPreview,
      firstRequest.requestId,
      latestParkedRequestId,
    );
    dispose = mount("owner", "right");
    frames();
    expect(lines()).not.toContain('"stage":"useful-paint"');
    visible = true;
    root.dispatchEvent(new Event("scroll"));
    frames();
    expect(lines()).toContain('"stage":"useful-paint"');

    warn.mockClear();
    open({ kind: "message", messageId: "second-message" });
    const secondRequest =
      useChatTranscriptJumpStore.getState().requestsByChatId[jumpKey];
    if (!secondRequest) throw new Error("expected the second parked jump");
    frames();
    expect(lines()).not.toContain('"stage":"useful-paint"');

    firstPreview.remove();
    transcript.dataset.openConfirmed = "";
    transcript.insertAdjacentHTML(
      "beforeend",
      '<div data-row-key="second-row"><span data-chat-find-unit>Second selected message</span></div>',
    );
    const secondText = transcript.querySelector<HTMLElement>(
      '[data-row-key="second-row"] [data-chat-find-unit]',
    );
    if (!secondText) throw new Error("expected the second selected text");
    Object.defineProperty(secondText, "checkVisibility", {
      configurable: true,
      value: () => visible,
    });
    resolveOpeningJump(
      "right",
      secondRequest.requestId,
      "second-message",
      null,
    );
    openingRowLanded(transcript, "second-message", null, () => "second-row");
    hit = secondText;
    frames();
    expect(lines().match(/"stage":"useful-paint"/g)).toHaveLength(1);
    expect(lines()).not.toContain("First selected preview");
  } finally {
    dispose?.();
  }
});
