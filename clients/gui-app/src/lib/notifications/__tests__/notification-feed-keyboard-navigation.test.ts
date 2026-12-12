import { afterEach, describe, expect, it } from "vitest";
import {
  focusMountedNotificationFeedRow,
  handleNotificationFeedKeyboardNavigation,
} from "@/lib/notifications/notification-feed-keyboard-navigation";

/**
 * `b` has left Attention and now sits in Recent, while its old row is still
 * fading in the Attention slot. Arrows must step to the live row beside that
 * slot. Indexing `b` in this order would jump to `d`, the Recent neighbor.
 */
const ORDER = ["a", "c", "b", "d"] as const;

afterEach(() => {
  document.body.replaceChildren();
});

function row(feedId: string, departing: boolean): HTMLElement {
  const element = document.createElement("div");
  element.tabIndex = -1;
  element.dataset.notificationId = feedId;
  if (departing) element.setAttribute("data-notification-departing", "");
  return element;
}

function move(shell: HTMLElement, key: string): string | null {
  let landed: string | null = null;
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  });
  handleNotificationFeedKeyboardNavigation(shell, event, ORDER, (feedId) => {
    landed = feedId;
  });
  return landed;
}

describe("a fading Attention row", () => {
  it("steps to the live row on either side, not the id's Recent neighbor", () => {
    const shell = document.createElement("div");
    const before = row("a", false);
    const otherGhost = row("x", true);
    const ghost = row("b", true);
    const after = row("c", false);
    const live = row("b", false);
    shell.append(before, otherGhost, ghost, after, live);
    document.body.append(shell);
    ghost.focus();

    expect(move(shell, "ArrowDown")).toBe("c");
    expect(move(shell, "ArrowUp")).toBe("a");
    expect(move(shell, "Home")).toBe("a");
    expect(move(shell, "End")).toBe("d");
    expect(focusMountedNotificationFeedRow(shell, "b")).toBe(true);
    expect(document.activeElement).toBe(live);
  });

  it("does not treat an exiting copy as a mounted row", () => {
    const shell = document.createElement("div");
    const ghost = row("b", true);
    shell.append(ghost);
    document.body.append(shell);
    ghost.focus();

    expect(focusMountedNotificationFeedRow(shell, "b")).toBe(false);
    expect(document.activeElement).toBe(ghost);
  });

  it("still walks the full order from a live row", () => {
    const shell = document.createElement("div");
    const before = row("a", false);
    const ghost = row("b", true);
    const after = row("c", false);
    shell.append(before, ghost, after);
    document.body.append(shell);
    after.focus();

    expect(move(shell, "ArrowDown")).toBe("b");
    expect(move(shell, "ArrowUp")).toBe("a");
  });
});
