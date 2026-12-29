import { createRef, type ReactNode } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BlankPlaceholdersContext } from "@/components/chat/chat-placeholder-paint-log";
import { ChatTranscriptPlaceholderRow } from "@/components/chat/chat-transcript-placeholder-row";
import { ChatListHandoff } from "../chat-list-handoff";

function measure(node: HTMLDivElement | null) {
  if (!node) return;
  node.getBoundingClientRect = () => new DOMRect(0, 0, 300, 120);
  // WebView 119 only understands the original visibility options.
  node.checkVisibility = (options) =>
    !(
      options?.checkVisibilityCSS &&
      (node.hidden || node.closest(".invisible"))
    ) && !(options?.checkOpacity && node.classList.contains("measuring"));
}

function setup(fold: boolean) {
  const ref = createRef<HTMLDivElement>();
  const view = (
    revision: number,
    chat: string,
    empty: boolean,
    content: ReactNode,
  ) => (
    <ChatListHandoff key={chat} container={ref} revision={revision}>
      <div key={revision} ref={ref} data-chat-empty={empty ? "" : undefined}>
        {content ?? (
          <div
            ref={measure}
            data-row-key={fold ? undefined : "row"}
            data-testid={fold ? "old-history-fold" : undefined}
            hidden={revision > 0}
          >
            {revision === 0 ? "Departing" : "Arriving"}
          </div>
        )}
      </div>
    </ChatListHandoff>
  );
  const ui = render(view(0, "same", false, null));
  // The viewport itself also needs a non-zero box on every replacement.
  const box = vi
    .spyOn(HTMLDivElement.prototype, "getBoundingClientRect")
    .mockImplementation(() => new DOMRect(0, 0, 300, 120));
  return {
    swap: (revision: number, chat: string, empty: boolean) =>
      ui.rerender(view(revision, chat, empty, null)),
    replace: (content: ReactNode) =>
      ui.rerender(view(1, "same", false, content)),
    layer: () => ui.container.querySelector<HTMLElement>("[data-chat-handoff]"),
    arriving: () => ui.getByText("Arriving"),
    unmount: () => {
      ui.unmount();
      box.mockRestore();
    },
  };
}

describe("the first layout of a fresh list", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("releases on a painted unavailable preview without carrying that preview forward", () => {
    const ui = setup(false);
    const preview = (blank: boolean) => (
      <div ref={(el) => el?.querySelectorAll("div").forEach(measure)}>
        <BlankPlaceholdersContext value={blank}>
          <ChatTranscriptPlaceholderRow
            entry={{
              rowId: "missing",
              role: "user",
              createdAt: 1,
              bodyDigest: "d0",
              byteLength: 1_980,
              preview: "Remembered question",
            }}
            ordinal={1}
            heightMemory={null}
            unavailableStamp="missing"
          />
        </BlankPlaceholdersContext>
      </div>
    );
    ui.replace(preview(true));
    vi.advanceTimersToNextFrame();
    expect(ui.layer()?.textContent).toBe("Departing");
    ui.replace(preview(false));
    vi.advanceTimersToNextFrame();
    expect(ui.layer()).toBeNull();
    ui.swap(2, "same", false);
    expect(ui.layer()).toBeNull();
  });

  it.each(["ready", "empty", "reveal", "timeout"])(
    "leaves no departing rows in React's snapshot after %s",
    (exit) => {
      const snapshot = vi.spyOn(
        ChatListHandoff.prototype,
        "getSnapshotBeforeUpdate",
      );
      const ui = setup(false);
      if (exit === "ready") {
        ui.replace(
          <div ref={measure} data-row-key="ready">
            Arriving
          </div>,
        );
      } else ui.swap(1, "same", exit === "empty");
      if (exit === "reveal" || exit === "timeout") {
        expect(ui.layer()?.textContent).toBe("Departing");
        if (exit === "reveal") {
          ui.arriving().hidden = false;
          vi.advanceTimersToNextFrame();
        } else vi.advanceTimersByTime(1_000);
      }
      expect(ui.layer()).toBeNull();
      expect(snapshot.mock.results.at(-1)?.value).toHaveLength(0);
    },
  );

  it("keeps one inert layer across replacements until the delayed list appears", () => {
    const ui = setup(false);
    ui.swap(1, "same", false);
    const first = ui.layer();
    expect(first?.textContent).toBe("Departing");
    expect(first?.inert).toBe(true);
    expect(first?.getAttribute("aria-hidden")).toBe("true");
    ui.swap(2, "same", false);
    vi.advanceTimersToNextFrame();
    ui.swap(3, "same", false);
    expect(ui.layer()).toBe(first);
    vi.advanceTimersByTime(600);
    expect(first?.isConnected).toBe(true);
    ui.arriving().hidden = false;
    vi.advanceTimersToNextFrame();
    expect(ui.layer()).toBeNull();
  });

  it.each(["empty", "chat", "unmount"])("clears immediately on %s", (exit) => {
    const ui = setup(true);
    ui.swap(1, "same", false);
    const layer = ui.layer();
    expect(layer?.textContent).toBe("Departing");
    expect(layer?.querySelector("[data-testid]")).toBeNull();
    if (exit === "unmount") ui.unmount();
    else ui.swap(2, exit === "chat" ? "other" : "same", exit === "empty");
    expect(layer?.isConnected).toBe(false);
    expect(ui.layer()).toBeNull();
  });

  it("expires at the original deadline across replacements with frames paused", () => {
    vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    const ui = setup(false);
    ui.swap(1, "same", false);
    vi.advanceTimersByTime(700);
    ui.swap(2, "same", false);
    expect(ui.layer()).not.toBeNull();
    vi.advanceTimersByTime(301);
    expect(ui.layer()).toBeNull();
  });

  it.each(["hidden", "class"])(
    "removes stale rows on a divider revealed only by %s",
    async (change) => {
      const ui = setup(true);
      ui.swap(1, "same", false);
      const row = ui.arriving();
      if (change === "class") {
        row.className = "measuring";
        row.hidden = false;
        await Promise.resolve();
      }
      expect(ui.layer()).not.toBeNull();
      if (change === "class") row.className = "";
      else row.hidden = false;
      await Promise.resolve();
      expect(ui.layer()).toBeNull();
    },
  );
});
