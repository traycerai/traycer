import { useState } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_PAIRS } from "@/components/migration-lesson/before-now-example";
import {
  beforeNowPairs,
  type BeforeNowChat,
  type BeforeNowPair,
} from "@/components/migration-lesson/before-now-pairs";
import { BeforeNowView } from "@/components/migration-lesson/before-now-view";
import { NOTHING_LIT_OR_OPEN } from "@/components/migration-lesson/before-now-state";
import type { BeforeNowState } from "@/components/migration-lesson/before-now-state";
import { dropLibraryStylesheets } from "@/__tests__/drop-library-stylesheets";

function View(props: {
  readonly pairs: readonly BeforeNowPair[];
  readonly nowSlot: string | null;
}) {
  const [state, setState] = useState<BeforeNowState>(NOTHING_LIT_OR_OPEN);
  return (
    <BeforeNowView
      pairs={props.pairs}
      state={state}
      onStateChange={setState}
      nowSlot={props.nowSlot}
    />
  );
}

function chat(
  id: string,
  kind: BeforeNowChat["kind"],
  upper: string | null,
): BeforeNowChat {
  return {
    id,
    name: id,
    appearance: null,
    wasUnder: upper,
    kind,
    isUnder: upper,
    threadOf: kind === "thread" ? "bot" : null,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  dropLibraryStylesheets();
});

describe("<BeforeNowView />", () => {
  it("shows equal Before and Now groups, counts, one face per bot and the three word card", () => {
    render(<View pairs={EXAMPLE_PAIRS} nowSlot="An example task" />);
    expect(screen.getByRole("heading", { name: "Before" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Now" })).toBeTruthy();
    expect(screen.getByText("9 chats")).toBeTruthy();
    expect(screen.getByText("5 bots, 4 workers")).toBeTruthy();
    expect(screen.getByText("An example task")).toBeTruthy();
    expect(
      screen.getByText("You write to it. It has its own row in your sidebar."),
    ).toBeTruthy();
    expect(
      screen.getByText("A side chat with that bot. You can write in it too."),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Does jobs for that bot. It is not in your sidebar, so write to the bot.",
      ),
    ).toBeTruthy();
    const nowGroups = screen.getAllByRole("group", { name: "Now" });
    expect(nowGroups).toHaveLength(4);
    expect(
      nowGroups.reduce(
        (count, group) =>
          count + within(group).queryAllByTestId(/^bot-mascot-/).length,
        0,
      ),
    ).toBe(5);
  });

  it("shows one face for a bot with a thread and three workers", () => {
    const pairs = beforeNowPairs([
      chat("bot", "bot", null),
      chat("thread", "thread", "bot"),
      chat("worker-a", "worker", "bot"),
      chat("worker-b", "worker", "bot"),
      chat("worker-c", "worker", "bot"),
    ]);
    render(<View pairs={pairs} nowSlot={null} />);
    expect(screen.getByText("5 chats")).toBeTruthy();
    expect(screen.getByText("1 bot, 1 thread, 3 workers")).toBeTruthy();
    const nowGroup = screen.getByRole("group", { name: "Now" });
    expect(within(nowGroup).getAllByTestId(/^bot-mascot-/)).toHaveLength(1);
  });

  it("shows one moved line for a pair with no chats left on Now", () => {
    const pairs = beforeNowPairs([
      { ...chat("moved-worker", "worker", null), isUnder: "target-bot" },
      chat("target-bot", "bot", null),
    ]);
    render(<View pairs={pairs} nowSlot={null} />);
    expect(screen.getAllByText("Works for target-bot now")).toHaveLength(1);
  });

  it("pressing a worker under Before opens its bot under Now and lights both rows", () => {
    render(<View pairs={EXAMPLE_PAIRS} nowSlot="An example task" />);
    const handlerBefore = within(
      screen.getAllByRole("group", { name: "Before" })[0],
    ).getByRole("button", { name: "Webhook handler" });
    const otherBot = within(
      screen.getAllByRole("group", { name: "Now" })[1],
    ).getByRole("button", { name: "Checkout page redesign" });
    fireEvent.click(handlerBefore);
    const handlerNow = within(
      screen.getAllByRole("group", { name: "Now" })[0],
    ).getByRole("button", { name: "Webhook handler" });
    expect(handlerBefore.getAttribute("aria-pressed")).toBe("true");
    expect(handlerNow.getAttribute("aria-pressed")).toBe("true");
    expect(
      screen
        .getByRole("button", { name: "3 workers" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    expect(otherBot.getAttribute("aria-pressed")).toBe("false");
    expect(
      screen
        .getByRole("button", { name: "Review the payment form" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("scrolls the opposite row into sight, never the pressed row, and toggles the light off on a second press", () => {
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    render(<View pairs={EXAMPLE_PAIRS} nowSlot="An example task" />);
    const handlerBefore = within(
      screen.getAllByRole("group", { name: "Before" })[0],
    ).getByRole("button", { name: "Webhook handler" });
    fireEvent.click(handlerBefore);
    const handlerNow = within(
      screen.getAllByRole("group", { name: "Now" })[0],
    ).getByRole("button", { name: "Webhook handler" });
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.instances[0]).toBe(handlerNow);
    expect(scrollIntoView.mock.instances[0]).not.toBe(handlerBefore);
    fireEvent.click(handlerBefore);
    expect(handlerBefore.getAttribute("aria-pressed")).toBe("false");
    expect(handlerNow.getAttribute("aria-pressed")).toBe("false");
  });

  it("keeps same-named chats independent and lights only the pressed id", () => {
    const pairs = beforeNowPairs([
      { ...chat("a", "bot", null), name: "Same name" },
      { ...chat("b", "bot", null), name: "Same name" },
    ]);
    render(<View pairs={pairs} nowSlot={null} />);
    const names = screen.getAllByRole("button", { name: "Same name" });
    fireEvent.click(names[3]);
    expect(names.map((row) => row.getAttribute("aria-pressed"))).toEqual([
      "false",
      "false",
      "true",
      "true",
    ]);
  });

  it("keeps every chat row and worker fold keyboard reachable and retains fold focus", () => {
    render(<View pairs={EXAMPLE_PAIRS} nowSlot="An example task" />);
    const workers = screen.getByRole("button", { name: "3 workers" });
    const folds = screen
      .getAllByRole("button")
      .filter((button) => button.hasAttribute("aria-expanded"));
    expect(folds).toHaveLength(2);
    for (const fold of folds) {
      expect(fold.getAttribute("disabled")).toBeNull();
      expect(fold.getAttribute("tabindex")).not.toBe("-1");
    }
    for (const fold of folds) fireEvent.click(fold);
    const rows = screen.getAllByRole("group").flatMap((group) =>
      within(group)
        .getAllByRole("button")
        .filter((button) => button.hasAttribute("aria-pressed")),
    );
    expect(rows).toHaveLength(18);
    for (const row of rows) {
      expect(row.getAttribute("disabled")).toBeNull();
      expect(row.getAttribute("tabindex")).not.toBe("-1");
    }
    const nowGroup = screen.getAllByRole("group", { name: "Now" })[0];
    workers.focus();
    fireEvent.click(workers);
    expect(
      within(nowGroup).queryByRole("button", { name: "Webhook tests" }),
    ).toBeNull();
    expect(document.activeElement).toBe(workers);
    fireEvent.click(workers);
    expect(
      within(nowGroup).getByRole("button", { name: "Webhook tests" }),
    ).toBeTruthy();
    expect(document.activeElement).toBe(workers);
  });
});
