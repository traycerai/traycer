import {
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

const VISIBLE_RECT = new DOMRect(16, 300, 240, 80);
const OFF_SCREEN_RECT = new DOMRect(16, -120, 240, 80);

const MINIMAL_DETAILS: CourierMessageDetails = {
  sentAt: new Date(2026, 2, 3, 9, 20, 45).getTime(),
  steered: false,
  sentByStartedAgent: false,
  turn: null,
  openInDetailedView: null,
};

interface MountedOverlay {
  readonly onDismiss: Mock<(how: CourierFocusDismiss) => void>;
  readonly onClosed: Mock<() => void>;
  readonly onReply: Mock<() => void>;
  readonly onCopy: Mock<() => void>;
  readonly onPick: Mock<(emoji: CourierReactionEmoji | null) => void>;
  readonly rerenderOverlay: (next: { readonly closing: boolean }) => void;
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
}): ReactNode {
  return (
    <>
      <BubbleActionButton label="Edit" onClick={input.onEdit}>
        <svg aria-hidden />
      </BubbleActionButton>
      <CourierMessageDetailsButton details={MINIMAL_DETAILS} />
      <BubbleActionButton label="Copy text" onClick={input.onCopy}>
        <svg aria-hidden />
      </BubbleActionButton>
      {input.includeReactions ? (
        <CourierReactionPicker
          blockId="block-1"
          current="👍"
          onPick={input.onPick}
        />
      ) : null}
      <BubbleActionButton label="Create thread" onClick={input.onThread}>
        <svg aria-hidden />
      </BubbleActionButton>
      <BubbleActionButton label="Reply" onClick={input.onReply}>
        <svg aria-hidden />
      </BubbleActionButton>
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
    rerenderOverlay: ({ closing }) => {
      view.rerender(
        <CourierFocusOverlay
          bubble={bubble}
          align="start"
          actions={actions}
          closing={closing}
          onDismiss={onDismiss}
          onClosed={onClosed}
        />,
      );
    },
  };
}

afterEach(() => {
  cleanup();
  for (const bubble of mountedBubbles.splice(0)) {
    bubble.remove();
  }
});

describe("CourierFocusOverlay", () => {
  it("renders a modal dialog named Message actions", () => {
    mountOverlay({ rect: VISIBLE_RECT, includeReactions: true });

    const dialog = screen.getByRole("dialog", { name: "Message actions" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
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

  it("calls onDismiss with outside when the dim path is clicked", () => {
    const { onDismiss } = mountOverlay({
      rect: VISIBLE_RECT,
      includeReactions: true,
    });

    const path = screen.getByTestId("courier-focus-dim").querySelector("path");
    expect(path).not.toBeNull();
    if (path !== null) fireEvent.click(path);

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
