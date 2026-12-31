import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { BubbleActionButton } from "@/components/courier/courier-bubble-actions";
import {
  CourierFocusOverlay,
  type CourierFocusDismiss,
} from "@/components/courier/courier-focus-overlay";
import {
  CourierMessageDetailsButton,
  type CourierMessageDetails,
} from "@/components/courier/courier-message-details";
import { CourierReactionPicker } from "@/components/courier/courier-reaction-marks";
import type { CourierReactionEmoji } from "@/components/courier/courier-reactions";
import { blockingLayerClaimed } from "@/components/layout/shell/blocking-layer-claim";

const VISIBLE_RECT = new DOMRect(16, 300, 240, 80);
const OFF_SCREEN_RECT = new DOMRect(16, -120, 240, 80);

const MINIMAL_DETAILS: CourierMessageDetails = {
  sentAt: new Date(2026, 2, 3, 9, 20, 45).getTime(),
  steered: false,
  sentByStartedAgent: false,
  turn: null,
  openInDetailedView: null,
  detailedRowId: null,
};

interface MountedOverlay {
  readonly onDismiss: Mock<(how: CourierFocusDismiss) => void>;
  readonly onClosed: Mock<() => void>;
  readonly onReply: Mock<() => void>;
  readonly onCopy: Mock<() => void>;
  readonly onPick: Mock<(emoji: CourierReactionEmoji | null) => void>;
  readonly rerenderOverlay: (next: {
    readonly closing: boolean;
    readonly includeReactions?: boolean;
    readonly copyKey?: string;
    readonly includeCopy?: boolean;
    readonly includeRows?: boolean;
  }) => void;
  readonly bubble: HTMLDivElement;
}

const mountedBubbles: HTMLDivElement[] = [];

function createBubble(rect: DOMRect): HTMLDivElement {
  const bubble = document.createElement("div");
  bubble.tabIndex = -1;
  bubble.getBoundingClientRect = () => rect;
  document.body.appendChild(bubble);
  mountedBubbles.push(bubble);
  return bubble;
}

function buildActions(input: {
  readonly includeReactions: boolean;
  readonly onReply: () => void;
  readonly onCopy: () => void;
  readonly onEdit: () => void;
  readonly onThread: () => void;
  readonly onPick: (emoji: CourierReactionEmoji | null) => void;
  readonly details?: CourierMessageDetails;
  readonly copyKey: string;
  readonly includeCopy?: boolean;
  readonly includeRows?: boolean;
}): ReactNode {
  return (
    <>
      {input.includeRows === false ? null : (
        <>
          <BubbleActionButton label="Edit" onClick={input.onEdit}>
            <svg aria-hidden />
          </BubbleActionButton>
          <CourierMessageDetailsButton
            details={input.details ?? MINIMAL_DETAILS}
          />
          {input.includeCopy === false ? null : (
            <BubbleActionButton
              key={input.copyKey}
              label="Copy text"
              onClick={input.onCopy}
            >
              <svg aria-hidden />
            </BubbleActionButton>
          )}
        </>
      )}
      {input.includeReactions && input.includeRows !== false ? (
        <CourierReactionPicker
          blockId="block-1"
          current="👍"
          onPick={input.onPick}
        />
      ) : null}
      {input.includeRows === false ? null : (
        <>
          <BubbleActionButton label="Create thread" onClick={input.onThread}>
            <svg aria-hidden />
          </BubbleActionButton>
          <BubbleActionButton label="Reply" onClick={input.onReply}>
            <svg aria-hidden />
          </BubbleActionButton>
        </>
      )}
    </>
  );
}

function mountOverlay(options: {
  readonly rect: DOMRect;
  readonly includeReactions: boolean;
}): MountedOverlay {
  const bubble = createBubble(options.rect);
  const onDismiss = vi.fn<(how: CourierFocusDismiss) => void>();
  const onClosed = vi.fn<() => void>();
  const onReply = vi.fn<() => void>();
  const onCopy = vi.fn<() => void>();
  const onEdit = vi.fn<() => void>();
  const onThread = vi.fn<() => void>();
  const onPick = vi.fn<(emoji: CourierReactionEmoji | null) => void>();

  const actions = buildActions({
    includeReactions: options.includeReactions,
    onReply,
    onCopy,
    onEdit,
    onThread,
    onPick,
    copyKey: "copy",
  });

  const view = render(
    <CourierFocusOverlay
      bubble={bubble}
      align="start"
      actions={actions}
      closing={false}
      onDismiss={onDismiss}
      onClosed={onClosed}
    />,
  );

  return {
    onDismiss,
    onClosed,
    onReply,
    onCopy,
    onPick,
    bubble,
    rerenderOverlay: ({
      closing,
      includeReactions = options.includeReactions,
      copyKey = "copy",
      includeCopy,
      includeRows,
    }) => {
      const nextActions = buildActions({
        includeReactions,
        onReply,
        onCopy,
        onEdit,
        onThread,
        onPick,
        copyKey,
        includeCopy,
        includeRows,
      });
      view.rerender(
        <CourierFocusOverlay
          bubble={bubble}
          align="start"
          actions={nextActions}
          closing={closing}
          onDismiss={onDismiss}
          onClosed={onClosed}
        />,
      );
    },
  };
}

/** The dim around the message, which a click outside it lands on. */
function dimPath(): SVGPathElement {
  const path = screen.getByTestId("courier-focus-dim").querySelector("path");
  if (path === null) throw new Error("the dim has no path");
  return path;
}

afterEach(() => {
  cleanup();
  for (const bubble of mountedBubbles.splice(0)) {
    bubble.remove();
  }
});

describe("CourierFocusOverlay", () => {
  it("renders a dialog named Message actions that leaves hiding the page to itself", () => {
    mountOverlay({ rect: VISIBLE_RECT, includeReactions: true });

    const dialog = screen.getByRole("dialog", { name: "Message actions" });
    expect(dialog.getAttribute("aria-modal")).toBeNull();
  });

  it("keeps the Message details card readable while hiding other body children", async () => {
    mountOverlay({ rect: VISIBLE_RECT, includeReactions: true });
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Message details" }),
    );

    const details = screen.getByTestId("courier-message-details");
    expect(details.closest('[aria-hidden="true"]')).toBeNull();
    const detailsPortal = details.closest(
      "[data-radix-popper-content-wrapper]",
    );
    expect(detailsPortal).not.toBeNull();
    const dialog = screen.getByTestId("courier-focus");
    const otherBodyChildren = Array.from(document.body.children).filter(
      (child) =>
        child !== dialog &&
        child !== detailsPortal &&
        !child.matches("[data-radix-focus-guard]"),
    );
    expect(otherBodyChildren.length).toBeGreaterThan(0);
    for (const child of otherBodyChildren) {
      expect(child.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("orders menu items into their canonical slots with a separator before Message details", () => {
    mountOverlay({ rect: VISIBLE_RECT, includeReactions: true });

    const menu = screen.getByRole("menu", { name: "Actions" });
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Reply",
      "Create thread",
      "Copy text",
      "Edit",
      "Message details",
    ]);

    const separator = within(menu).getByRole("separator");
    const edit = items[3];
    const details = items[4];
    expect(
      edit.compareDocumentPosition(separator) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      separator.compareDocumentPosition(details) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("renders the six reactions in the toolbar with only Thumbs up pressed", () => {
    mountOverlay({ rect: VISIBLE_RECT, includeReactions: true });

    const toolbar = screen.getByRole("toolbar", { name: "Reactions" });
    const buttons = within(toolbar).getAllByRole("button");
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Thumbs up",
      "Eyes",
      "Check mark",
      "Party popper",
      "Heart",
      "Smile",
    ]);
    expect(
      buttons.map((button) => button.getAttribute("aria-pressed")),
    ).toEqual(["true", "false", "false", "false", "false", "false"]);
  });

  it("invokes Reply or Copy text once and dismisses with action on a single click", () => {
    const first = mountOverlay({ rect: VISIBLE_RECT, includeReactions: true });
    fireEvent.click(screen.getByRole("menuitem", { name: "Reply" }));
    expect(first.onReply).toHaveBeenCalledTimes(1);
    expect(first.onDismiss).toHaveBeenCalledExactlyOnceWith("action");

    cleanup();
    const second = mountOverlay({ rect: VISIBLE_RECT, includeReactions: true });
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy text" }));
    expect(second.onCopy).toHaveBeenCalledTimes(1);
    expect(second.onDismiss).toHaveBeenCalledExactlyOnceWith("action");
  });

  it("picks an unpressed reaction or clears the pressed reaction and dismisses with action", () => {
    const first = mountOverlay({ rect: VISIBLE_RECT, includeReactions: true });
    fireEvent.click(screen.getByRole("button", { name: "Eyes" }));
    expect(first.onPick).toHaveBeenCalledExactlyOnceWith("👀");
    expect(first.onDismiss).toHaveBeenCalledExactlyOnceWith("action");

    cleanup();
    const second = mountOverlay({ rect: VISIBLE_RECT, includeReactions: true });
    fireEvent.click(screen.getByRole("button", { name: "Thumbs up" }));
    expect(second.onPick).toHaveBeenCalledExactlyOnceWith(null);
    expect(second.onDismiss).toHaveBeenCalledExactlyOnceWith("action");
  });

  it("focuses the first menu item on open, wraps ArrowDown, and cycles Tab between menu and pressed reaction", () => {
    mountOverlay({ rect: VISIBLE_RECT, includeReactions: true });

    const menu = screen.getByRole("menu", { name: "Actions" });
    const items = within(menu).getAllByRole("menuitem");
    expect(document.activeElement).toBe(items[0]);

    for (let index = 1; index < items.length; index += 1) {
      fireEvent.keyDown(items[index - 1], { key: "ArrowDown" });
      expect(document.activeElement).toBe(items[index]);
    }
    fireEvent.keyDown(items[items.length - 1], { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[0]);

    const thumbsUp = screen.getByRole("button", { name: "Thumbs up" });
    fireEvent.keyDown(items[0], { key: "Tab" });
    expect(document.activeElement).toBe(thumbsUp);

    fireEvent.keyDown(thumbsUp, { key: "Tab" });
    expect(document.activeElement).toBe(items[0]);
  });

  it("calls onDismiss with escape when Escape is pressed on the document", () => {
    const { onDismiss } = mountOverlay({
      rect: VISIBLE_RECT,
      includeReactions: true,
    });

    fireEvent.keyDown(document, { key: "Escape" });

    expect(onDismiss).toHaveBeenCalledExactlyOnceWith("escape");
  });

  it("calls onDismiss with outside for a click on the dim only if the press began there", () => {
    const { onDismiss } = mountOverlay({
      rect: VISIBLE_RECT,
      includeReactions: true,
    });

    // The end of a double tap, whose press came before the dim did.
    fireEvent.click(dimPath());
    expect(onDismiss).not.toHaveBeenCalled();

    fireEvent.pointerDown(dimPath());
    fireEvent.click(dimPath());
    expect(onDismiss).toHaveBeenCalledExactlyOnceWith("outside");
  });

  it("leaves the reactions toolbar empty when no reaction picker is among the actions", () => {
    mountOverlay({ rect: VISIBLE_RECT, includeReactions: false });

    const toolbar = screen.getByRole("toolbar", { name: "Reactions" });
    expect(within(toolbar).queryAllByRole("button")).toHaveLength(0);
  });

  it("calls onDismiss with gone when the bubble rect is outside the screen", () => {
    const { onDismiss } = mountOverlay({
      rect: OFF_SCREEN_RECT,
      includeReactions: true,
    });

    expect(onDismiss).toHaveBeenCalledExactlyOnceWith("gone");
  });

  it("calls onClosed immediately on closing when Element.animate is unavailable", () => {
    const { onClosed, rerenderOverlay } = mountOverlay({
      rect: VISIBLE_RECT,
      includeReactions: true,
    });
    expect(typeof Element.prototype.animate).not.toBe("function");

    rerenderOverlay({ closing: true });

    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it("hides outside body children from assistive technology and restores only its own changes", () => {
    const preserved = document.createElement("div");
    preserved.setAttribute("aria-hidden", "true");
    const exposed = document.createElement("div");
    document.body.append(preserved, exposed);
    const { rerenderOverlay } = mountOverlay({
      rect: VISIBLE_RECT,
      includeReactions: true,
    });
    const root = screen.getByTestId("courier-focus");
    for (const child of document.body.children) {
      if (
        child === root ||
        child.matches("[data-radix-popper-content-wrapper]")
      )
        continue;
      expect(child.getAttribute("aria-hidden")).toBe("true");
    }
    cleanup();
    expect(preserved.getAttribute("aria-hidden")).toBe("true");
    expect(exposed.hasAttribute("aria-hidden")).toBe(false);
    preserved.remove();
    exposed.remove();
    void rerenderOverlay;
  });

  it("claims the blocking layer only while mounted", () => {
    mountOverlay({ rect: VISIBLE_RECT, includeReactions: true });
    expect(blockingLayerClaimed()).toBe(true);
    cleanup();
    expect(blockingLayerClaimed()).toBe(false);
  });

  it("dismisses focus outside but permits focus on the bubble and details card", async () => {
    const { onDismiss, bubble } = mountOverlay({
      rect: VISIBLE_RECT,
      includeReactions: true,
    });
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    expect(onDismiss).toHaveBeenLastCalledWith("outside");
    onDismiss.mockClear();
    bubble.focus();
    expect(onDismiss).not.toHaveBeenCalled();
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Message details" }),
    );
    onDismiss.mockClear();
    const details = screen.getByTestId("courier-message-details");
    details.setAttribute("tabindex", "-1");
    details.focus();
    expect(onDismiss).not.toHaveBeenCalled();
    outside.remove();
  });

  it("lets the hidden Close button dismiss with escape", () => {
    const { onDismiss } = mountOverlay({
      rect: VISIBLE_RECT,
      includeReactions: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onDismiss).toHaveBeenCalledExactlyOnceWith("escape");
  });

  it("does not dismiss when the dim is clicked while closing", () => {
    const { onDismiss, rerenderOverlay } = mountOverlay({
      rect: VISIBLE_RECT,
      includeReactions: true,
    });
    rerenderOverlay({ closing: true });
    fireEvent.pointerDown(dimPath());
    fireEvent.click(dimPath());
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("dismisses when message words change but ignores changes outside the find unit", async () => {
    const bubble = createBubble(VISIBLE_RECT);
    const words = document.createElement("div");
    words.dataset.chatFindUnit = "";
    words.textContent = "before";
    const timestamp = document.createElement("time");
    timestamp.textContent = "9:20";
    bubble.append(words, timestamp);
    const onDismiss = vi.fn<(how: CourierFocusDismiss) => void>();
    render(
      <CourierFocusOverlay
        bubble={bubble}
        align="start"
        actions={buildActions({
          includeReactions: true,
          onReply: vi.fn(),
          onCopy: vi.fn(),
          onEdit: vi.fn(),
          onThread: vi.fn(),
          onPick: vi.fn(),
          copyKey: "copy",
        })}
        closing={false}
        onDismiss={onDismiss}
        onClosed={vi.fn()}
      />,
    );
    await act(async () => {
      const firstWord = words.firstChild;
      if (firstWord === null) throw new Error("Expected message words");
      firstWord.textContent = "after";
      await Promise.resolve();
    });
    expect(onDismiss).toHaveBeenCalledWith("gone");

    cleanup();
    const next = mountOverlay({ rect: VISIBLE_RECT, includeReactions: true });
    const stamp = document.createElement("time");
    stamp.textContent = "9:20";
    next.bubble.append(stamp);
    await act(async () => {
      stamp.textContent = "9:21";
      await Promise.resolve();
    });
    expect(next.onDismiss).not.toHaveBeenCalled();
  });

  it("recovers focus to a remaining action when the reaction picker disappears", async () => {
    const { rerenderOverlay } = mountOverlay({
      rect: VISIBLE_RECT,
      includeReactions: true,
    });
    const emoji = screen.getByRole("button", { name: "Thumbs up" });
    emoji.focus();
    rerenderOverlay({ closing: false, includeReactions: false });
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(
      screen.getByRole("menuitem", { name: "Reply" }),
    );
  });

  it("keeps focus with a replaced action, then its neighboring row, then the bubble", async () => {
    const { bubble, rerenderOverlay } = mountOverlay({
      rect: VISIBLE_RECT,
      includeReactions: true,
    });
    const copy = screen.getByRole("menuitem", { name: "Copy text" });
    copy.focus();
    rerenderOverlay({ closing: false, copyKey: "replacement" });
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(
      screen.getByRole("menuitem", { name: "Copy text" }),
    );

    screen.getByRole("menuitem", { name: "Copy text" }).focus();
    rerenderOverlay({ closing: false, includeCopy: false });
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(
      screen.getByRole("menuitem", { name: "Edit" }),
    );

    screen.getByRole("menuitem", { name: "Edit" }).focus();
    rerenderOverlay({
      closing: false,
      includeRows: false,
      includeReactions: false,
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(bubble);
  });

  it("dismisses when its bubble becomes inert on the next animation frame", () => {
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
    });
    try {
      const { bubble, onDismiss } = mountOverlay({
        rect: VISIBLE_RECT,
        includeReactions: true,
      });
      const ancestor = document.createElement("section");
      bubble.replaceWith(ancestor);
      ancestor.append(bubble);
      ancestor.setAttribute("inert", "");
      act(() => {
        vi.advanceTimersToNextFrame();
      });
      expect(onDismiss).toHaveBeenCalledWith("gone");
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns focus to the chat's detailed-view toggle after opening Detailed view", async () => {
    const bubble = createBubble(VISIBLE_RECT);
    const tile = document.createElement("div");
    tile.dataset.testid = "chat-tile";
    const toggle = document.createElement("button");
    toggle.dataset.testid = "courier-detailed-view-toggle";
    tile.append(toggle, bubble);
    document.body.append(tile);
    const openInDetailedView = vi.fn();
    const details: CourierMessageDetails = {
      ...MINIMAL_DETAILS,
      openInDetailedView,
    };
    const onDismiss = vi.fn<(how: CourierFocusDismiss) => void>();
    const actions = buildActions({
      includeReactions: true,
      onReply: vi.fn(),
      onCopy: vi.fn(),
      onEdit: vi.fn(),
      onThread: vi.fn(),
      onPick: vi.fn(),
      details,
      copyKey: "copy",
    });
    render(
      <CourierFocusOverlay
        bubble={bubble}
        align="start"
        actions={actions}
        closing={false}
        onDismiss={onDismiss}
        onClosed={vi.fn()}
      />,
    );
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Message details" }),
    );
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
    });
    try {
      fireEvent.click(
        screen.getByRole("button", { name: "Open in Detailed view" }),
      );
      expect(openInDetailedView).toHaveBeenCalledOnce();
      act(() => {
        vi.advanceTimersToNextFrame();
      });
      expect(document.activeElement).toBe(toggle);
    } finally {
      vi.useRealTimers();
    }
    tile.remove();
  });

  it("opens the Message details card and calls onDismiss with action when Escape closes it", async () => {
    const { onDismiss } = mountOverlay({
      rect: VISIBLE_RECT,
      includeReactions: true,
    });

    await userEvent.click(
      screen.getByRole("menuitem", { name: "Message details" }),
    );
    expect(screen.getByTestId("courier-message-details")).toBeTruthy();

    await userEvent.keyboard("{Escape}");

    expect(screen.queryByTestId("courier-message-details")).toBeNull();
    expect(onDismiss).toHaveBeenCalledExactlyOnceWith("action");
  });
});
