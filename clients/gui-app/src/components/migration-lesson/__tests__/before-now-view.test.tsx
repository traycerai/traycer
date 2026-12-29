import { useState } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_PAIRS } from "@/components/migration-lesson/before-now-example";
import {
  beforeNowPairs,
  type BeforeNowChat,
  type BeforeNowPair,
} from "@/components/migration-lesson/before-now-pairs";
import {
  BeforeNowView,
  BeforeNowWait,
} from "@/components/migration-lesson/before-now-view";
import { NOTHING_LIT_OR_OPEN } from "@/components/migration-lesson/before-now-state";
import type { BeforeNowState } from "@/components/migration-lesson/before-now-state";
import { dropLibraryStylesheets } from "@/__tests__/drop-library-stylesheets";

const phoneLayout = vi.hoisted(() => ({ enabled: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => phoneLayout.enabled,
}));

function View(props: {
  readonly pairs: readonly BeforeNowPair[];
  readonly nowSlot: string | null;
  readonly showsNumbers?: boolean;
  readonly archived?: { readonly before: number; readonly now: number } | null;
  readonly initialState?: BeforeNowState;
}) {
  const [state, setState] = useState<BeforeNowState>(
    props.initialState ?? NOTHING_LIT_OR_OPEN,
  );
  return (
    <BeforeNowView
      shown={{ side: "now", onSideChange: () => undefined }}
      pairs={props.pairs}
      found={null}
      state={state}
      onStateChange={setState}
      nowSlot={props.nowSlot}
      showsNumbers={props.showsNumbers ?? true}
      archived={props.archived ?? null}
      notKnownLine={null}
      nowRowEnd={null}
      pull={null}
    />
  );
}

function WaitView(props: {
  readonly pairs: readonly BeforeNowPair[];
  readonly showsNumbers: boolean;
}) {
  const [state, setState] = useState<BeforeNowState>(NOTHING_LIT_OR_OPEN);
  return (
    <BeforeNowWait
      shown={{ side: "now", onSideChange: () => undefined }}
      pairs={props.pairs}
      state={state}
      onStateChange={setState}
      nowSlot="You can change chats when this finishes"
      showsNumbers={props.showsNumbers}
      archived={{ before: 0, now: 0 }}
      spoken={null}
    />
  );
}

function PhoneWaitView(props: { readonly showsNumbers: boolean }) {
  const [state, setState] = useState<BeforeNowState>(NOTHING_LIT_OR_OPEN);
  return (
    <BeforeNowWait
      shown={{ side: "now", onSideChange: () => undefined }}
      pairs={[]}
      state={state}
      onStateChange={setState}
      nowSlot="Waiting for chats"
      showsNumbers={props.showsNumbers}
      archived={{ before: 2, now: 1 }}
      spoken={null}
    />
  );
}

function EmptyPhoneWaitView() {
  const [state, setState] = useState<BeforeNowState>(NOTHING_LIT_OR_OPEN);
  return (
    <BeforeNowWait
      shown={{ side: "now", onSideChange: () => undefined }}
      pairs={[]}
      state={state}
      onStateChange={setState}
      nowSlot="You can change chats when this finishes"
      showsNumbers
      archived={{ before: 0, now: 0 }}
      spoken={null}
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
    isNew: false,
    isArchived: false,
  };
}

function oldGroup(size: number, promoted: number): readonly BeforeNowChat[] {
  return [
    chat("parent", "bot", null),
    ...Array.from({ length: size }, (_, index) => {
      const id = `child-${String(index + 1)}`;
      return {
        ...chat(id, "worker", "parent"),
        ...(index < promoted ? { isUnder: null } : {}),
      };
    }),
  ];
}

/** Steps from 0 to 6, each at most one further in than the row above it. */
function generatedDepths(count: number): readonly number[] {
  let seed = 2;
  const depths = [0];
  while (depths.length < count) {
    seed = (seed * 1_664_525 + 1_013_904_223) % 2 ** 32;
    const back = [0, 0, 0, 1, 2, 4][Math.floor((seed / 2 ** 32) * 6)];
    const furthest = Math.min(depths[depths.length - 1] + 1, 6);
    depths.push(Math.max(furthest - back, 0));
  }
  return depths;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  phoneLayout.enabled = false;
  dropLibraryStylesheets();
});

function panelOf(tab: HTMLElement): HTMLElement {
  const id = tab.getAttribute("aria-controls");
  if (id === null) throw new Error("tab has no panel id");
  const panel = document.getElementById(id);
  if (panel === null) throw new Error("tab panel is missing");
  return panel;
}

function greyShapeBars(panel: HTMLElement): NodeListOf<HTMLSpanElement> {
  return panel.querySelectorAll<HTMLSpanElement>(
    '[aria-hidden] span[style*="rem"]',
  );
}

it("shows archived counts instead of grey shapes only while phone chat numbers are shown", () => {
  phoneLayout.enabled = true;
  const mounted = render(<PhoneWaitView showsNumbers />);
  const before = panelOf(screen.getByRole("tab", { name: /^Before/ }));
  const after = panelOf(screen.getByRole("tab", { name: /^After/ }));

  expect(greyShapeBars(before)).toHaveLength(0);
  expect(greyShapeBars(after)).toHaveLength(0);
  expect(within(before).getByText("2 archived")).toBeTruthy();
  expect(within(after).getByText("1 archived")).toBeTruthy();

  mounted.rerender(<PhoneWaitView showsNumbers={false} />);
  expect(greyShapeBars(before).length).toBeGreaterThan(0);
  expect(greyShapeBars(after).length).toBeGreaterThan(0);
  expect(within(before).queryByText("2 archived")).toBeNull();
  expect(within(after).queryByText("1 archived")).toBeNull();
});

it("shows the empty line without the change prompt on phone", () => {
  phoneLayout.enabled = true;
  render(<EmptyPhoneWaitView />);
  expect(screen.getAllByText("You have no chats in this task.")).toHaveLength(
    2,
  );
  expect(
    screen.queryByText("You can change chats when this finishes"),
  ).toBeNull();
});

it("shows the empty line instead of the change prompt when both lists are empty", () => {
  render(<WaitView pairs={[]} showsNumbers />);
  expect(screen.getByText("You have no chats in this task.")).toBeTruthy();
  expect(
    screen.queryByText("You can change chats when this finishes"),
  ).toBeNull();
});

it("shows no empty line while chat lists are not known", () => {
  render(<WaitView pairs={[]} showsNumbers={false} />);
  expect(screen.queryByText("You have no chats in this task.")).toBeNull();
  expect(
    screen.getByText("You can change chats when this finishes"),
  ).toBeTruthy();
});

it("shows the archived count on each completed side", () => {
  const pairs = beforeNowPairs([chat("live bot", "bot", null)]);
  render(
    <View pairs={pairs} nowSlot={null} archived={{ before: 3, now: 2 }} />,
  );

  expect(screen.getByText("3 archived")).toBeTruthy();
  expect(screen.getByText("2 archived")).toBeTruthy();
});

describe("<BeforeNowView />", () => {
  it("keeps a known worker and unknown chats together in the wait", () => {
    const pairs = beforeNowPairs([
      chat("parent", "bot", null),
      chat("known-worker", "worker", "parent"),
      ...Array.from({ length: 59 }, (_, index) => ({
        ...chat(`unknown-${String(index + 1)}`, "not-known", "parent"),
      })),
    ]);
    render(<WaitView pairs={pairs} showsNumbers={false} />);

    const before = screen.getByRole("group", { name: "Before" });
    const after = screen.getByRole("group", { name: "After" });
    expect(
      within(before)
        .getByRole("button", { name: "60 chats inside" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    expect(
      within(after)
        .getByRole("button", { name: "1 worker" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    expect(
      within(after).queryByRole("button", { name: "60 chats inside" }),
    ).toBeNull();

    fireEvent.click(within(after).getByRole("button", { name: "1 worker" }));
    expect(
      within(before).getAllByRole("button", {
        name: /^unknown-|known-worker$/,
      }),
    ).toHaveLength(10);
    expect(
      within(after).getAllByRole("button", { name: /^unknown-|known-worker$/ }),
    ).toHaveLength(10);
    expect(
      within(after).getByRole("button", { name: "Show 50 more" }),
    ).toBeTruthy();

    fireEvent.click(
      within(after).getByRole("button", { name: "Show 50 more" }),
    );
    expect(
      within(before).getAllByRole("button", {
        name: /^unknown-|known-worker$/,
      }),
    ).toHaveLength(60);
    expect(
      within(after).getAllByRole("button", { name: /^unknown-|known-worker$/ }),
    ).toHaveLength(60);
  });

  it("settles Before only after the wait gets all its chats when numbers are hidden", () => {
    const mounted = render(
      <WaitView pairs={beforeNowPairs(oldGroup(20, 0))} showsNumbers={false} />,
    );
    const before = screen.getByRole("group", { name: "Before" });
    expect(
      within(before).queryByRole("button", { name: /chats inside/ }),
    ).toBeNull();
    expect(
      within(before).getAllByRole("button", { name: /^child-/ }),
    ).toHaveLength(20);

    mounted.rerender(
      <WaitView pairs={beforeNowPairs(oldGroup(60, 0))} showsNumbers={false} />,
    );
    expect(
      within(before)
        .getByRole("button", { name: "60 chats inside" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("settles Before open from the first chats when numbers are shown", () => {
    const mounted = render(
      <WaitView pairs={beforeNowPairs(oldGroup(20, 0))} showsNumbers />,
    );
    const before = screen.getByRole("group", { name: "Before" });
    expect(
      within(before).queryByRole("button", { name: /chats inside/ }),
    ).toBeNull();
    expect(
      within(before).getAllByRole("button", { name: /^child-/ }),
    ).toHaveLength(20);

    mounted.rerender(
      <WaitView pairs={beforeNowPairs(oldGroup(60, 0))} showsNumbers />,
    );
    expect(
      within(before).queryByRole("button", { name: /chats inside/ }),
    ).toBeNull();
    expect(
      within(before).getAllByRole("button", { name: /^child-/ }),
    ).toHaveLength(60);
  });

  it.each([
    { old: 50, folded: false },
    { old: 51, folded: true },
  ])(
    "shows Before folded only above fifty old chats ($old)",
    ({ old, folded }) => {
      render(
        <View pairs={beforeNowPairs(oldGroup(old - 1, 0))} nowSlot={null} />,
      );
      const before = screen.getAllByRole("group", { name: "Before" })[0];
      expect(
        within(before).queryByRole("button", { name: /chats inside/i }) !==
          null,
      ).toBe(folded);
    },
  );

  it.each([
    { children: 12, more: null, place: null },
    { children: 13, more: "Show 3 more", place: "row 1 of 13" },
  ])(
    "opens $children workers with the right fold and row place",
    ({ children, more, place }) => {
      render(
        <View pairs={beforeNowPairs(oldGroup(children, 0))} nowSlot={null} />,
      );
      const fold = screen.getByRole("button", {
        name: `${String(children)} workers`,
      });
      fireEvent.click(fold);
      expect(screen.getAllByRole("button", { name: "child-1" })).toHaveLength(
        2,
      );
      expect(
        screen
          .queryAllByRole("button", { name: /^Show .* more$/ })
          .map((row) => row.textContent),
      ).toEqual(more === null ? [] : [more]);
      const row = within(
        screen.getAllByRole("group", { name: "Now" })[0],
      ).getByRole("button", { name: "child-1" });
      const descriptionId = row.getAttribute("aria-describedby");
      const description = document.getElementById(
        descriptionId ?? "",
      )?.textContent;
      if (place === null) expect(description).not.toMatch(/row \d+ of \d+/);
      else expect(description).toContain(place);
    },
  );

  it("opens a long old list on both sides and folds it back to ten on reopen", () => {
    render(<View pairs={beforeNowPairs(oldGroup(331, 1))} nowSlot={null} />);
    const beforeFold = screen.getByRole("button", { name: "331 chats inside" });
    fireEvent.click(beforeFold);
    expect(
      within(screen.getAllByRole("group", { name: "Before" })[0]).getAllByRole(
        "button",
        { name: /^child-/ },
      ),
    ).toHaveLength(11);
    expect(
      screen.getAllByRole("button", { name: "Show 50 more" }),
    ).toHaveLength(2);
    expect(
      within(screen.getAllByRole("group", { name: "Now" })[0]).getAllByRole(
        "button",
        { name: /^child-/ },
      ),
    ).toHaveLength(11);
    fireEvent.click(screen.getAllByRole("button", { name: "Show 50 more" })[0]);
    expect(
      within(screen.getAllByRole("group", { name: "Before" })[0]).getAllByRole(
        "button",
        { name: /^child-/ },
      ),
    ).toHaveLength(61);
    fireEvent.click(beforeFold);
    fireEvent.click(beforeFold);
    expect(
      within(screen.getAllByRole("group", { name: "Before" })[0]).getAllByRole(
        "button",
        { name: /^child-/ },
      ),
    ).toHaveLength(11);
  });

  it("offers Skip the list and 50 more while a list is long", () => {
    const mounted = render(
      <View
        pairs={beforeNowPairs(oldGroup(130, 0))}
        nowSlot={"After the list"}
      />,
    );
    expect(screen.getByRole("button", { name: "Skip the list" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "130 workers" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Show 50 more" })[0]);
    expect(screen.getByRole("button", { name: "Skip the list" })).toBeTruthy();
    mounted.rerender(<View pairs={EXAMPLE_PAIRS} nowSlot={"After the list"} />);
    expect(screen.queryByRole("button", { name: "Skip the list" })).toBeNull();
  });

  it("keeps a changed row behind Show more on both sides", () => {
    render(
      <View
        pairs={beforeNowPairs(oldGroup(55, 0))}
        nowSlot={null}
        initialState={{
          ...NOTHING_LIT_OR_OPEN,
          changed: new Set(["child-55"]),
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "55 chats inside" }));
    expect(screen.getAllByRole("button", { name: "child-55" })).toHaveLength(2);
    expect(
      screen
        .getAllByRole("button", { name: /^Show .* more$/ })
        .map((row) => row.textContent),
    ).toEqual(["Show 44 more", "Show 44 more"]);
  });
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
    const botDescription = within(nowGroup)
      .getByRole("button", { name: "bot" })
      .getAttribute("aria-describedby");
    const threadDescription = within(nowGroup)
      .getByRole("button", { name: "thread" })
      .getAttribute("aria-describedby");
    expect(document.getElementById(botDescription ?? "")?.textContent).toBe(
      "a bot",
    );
    expect(document.getElementById(threadDescription ?? "")?.textContent).toBe(
      "a thread of bot",
    );
  });

  it.each([
    { below: "none", workers: [], lines: [2, 1, 1, 0] },
    {
      below: "the workers",
      workers: [chat("worker", "worker", "bot")],
      lines: [2, 1, 2, 1],
    },
  ])(
    "draws the lines beside a thread on to the rows below it, with $below under the last",
    ({ workers, lines }) => {
      const pairs = beforeNowPairs([
        chat("bot", "bot", null),
        chat("thread-a", "thread", "bot"),
        chat("thread-b", "thread", "thread-a"),
        chat("thread-c", "thread", "bot"),
        chat("thread-d", "thread", "thread-c"),
        ...workers,
      ]);
      render(<View pairs={pairs} nowSlot={null} />);
      const now = screen.getByRole("group", { name: "Now" });
      const linesBeside = (name: string): number | undefined =>
        within(now)
          .getByRole("button", { name })
          .parentElement?.parentElement?.querySelectorAll(
            ':scope > [aria-hidden="true"]',
          ).length;
      expect(
        ["thread-a", "thread-b", "thread-c", "thread-d"].map(linesBeside),
      ).toEqual(lines);
    },
  );

  it("draws a line for each step that a row below still hangs on, in a deep group", () => {
    const depths = generatedDepths(50);
    const above = ["bot"];
    const threads = depths.map((depth, index) => {
      const id = `thread-${String(index)}`;
      above[depth + 1] = id;
      return chat(id, "thread", above[depth]);
    });
    const worker = chat("worker", "worker", "bot");
    render(
      <View
        pairs={beforeNowPairs([chat("bot", "bot", null), ...threads, worker])}
        nowSlot={null}
      />,
    );
    const now = screen.getByRole("group", { name: "Now" });
    const lines = within(now)
      .getAllByRole("button", { name: /^thread-/ })
      .map((row) => [
        ...(row.parentElement?.parentElement?.querySelectorAll<HTMLElement>(
          ':scope > [aria-hidden="true"]',
        ) ?? []),
      ]);
    // Only the line of a row's own step starts at its bend.
    const stepAt = new Map(
      lines.flatMap((beside, index) =>
        beside
          .filter((line) => line.classList.contains("top-2"))
          .map((line) => [line.style.left, depths[index]] as const),
      ),
    );
    expect(stepAt.size).toBe(7);

    // The workers are the last row, on the first step.
    const rows = [...depths, 0];
    expect(
      lines.map((beside) => beside.map((line) => stepAt.get(line.style.left))),
    ).toEqual(
      depths.map((_, index) => {
        const below = rows.slice(index + 1);
        return below.filter((step, at) =>
          below.slice(0, at).every((each) => each > step),
        );
      }),
    );
  });

  it("keeps rows visible without chat counts or archived lines while numbers are hidden", () => {
    render(
      <View
        pairs={EXAMPLE_PAIRS}
        nowSlot={null}
        showsNumbers={false}
        archived={{ before: 1, now: 2 }}
      />,
    );

    expect(screen.queryByText("9 chats")).toBeNull();
    expect(screen.queryByText("5 bots, 4 workers")).toBeNull();
    expect(screen.queryByText(/archived/i)).toBeNull();
    expect(
      screen.getAllByRole("button", { name: "Plan the Stripe move" }),
    ).toHaveLength(2);
    expect(
      screen.getAllByRole("button", { name: "Checkout page redesign" }),
    ).toHaveLength(2);
    const [fold] = screen.getAllByRole("button", { name: "Workers" });
    expect(screen.queryByText("3 workers")).toBeNull();
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(
      screen.getAllByRole("button", { name: "Webhook handler" }),
    ).toHaveLength(1);
    fireEvent.click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    expect(
      screen.getAllByRole("button", { name: "Webhook handler" }),
    ).toHaveLength(2);
    fireEvent.click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(
      screen.getAllByRole("button", { name: "Webhook handler" }),
    ).toHaveLength(1);
  });

  it("folds two actual workers when a thread stands between a worker and its worker", () => {
    const pairs = beforeNowPairs([
      chat("bot", "bot", null),
      chat("worker", "worker", "bot"),
      {
        ...chat("thread", "thread", "worker"),
        threadOf: "bot",
      },
      chat("nested-worker", "worker", "thread"),
    ]);
    render(<View pairs={pairs} nowSlot={null} />);
    expect(screen.getByText("1 bot, 1 thread, 2 workers")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "1 thread, 2 workers" }),
    ).toBeTruthy();
  });

  it("folds an archived worker with its thread under the bot", () => {
    const pairs = beforeNowPairs([
      chat("bot", "bot", null),
      { ...chat("old-worker", "worker", "bot"), isArchived: true },
      {
        ...chat("thread", "thread", "old-worker"),
        wasUnder: "old-worker",
        isUnder: "old-worker",
        threadOf: "bot",
      },
    ]);
    render(<View pairs={pairs} nowSlot={null} />);
    expect(screen.getByText("1 bot, 1 thread")).toBeTruthy();
    const fold = screen.getByRole("button", { name: "1 thread" });
    expect(screen.queryByText("0 workers")).toBeNull();
    expect(screen.getAllByRole("button", { name: "old-worker" })).toHaveLength(
      1,
    );
    expect(screen.getAllByRole("button", { name: "thread" })).toHaveLength(1);
    fireEvent.click(fold);
    expect(screen.getAllByRole("button", { name: "old-worker" })).toHaveLength(
      2,
    );
    expect(screen.getAllByRole("button", { name: "thread" })).toHaveLength(2);
  });

  it("says under an open bot how many of its workers are archived, without a grey one", () => {
    const pairs = beforeNowPairs([
      chat("bot", "bot", null),
      chat("live", "worker", "bot"),
      { ...chat("gone-1", "worker", "bot"), isArchived: true },
      { ...chat("gone-2", "worker", "bot"), isArchived: true },
      { ...chat("grey", "worker", "bot"), isArchived: true },
      chat("under-grey", "worker", "grey"),
    ]);
    render(<View pairs={pairs} nowSlot={null} />);
    expect(screen.queryByText(/archived$/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "2 workers" }));
    const now = screen.getByRole("group", { name: "Now" });
    expect(within(now).getByRole("button", { name: "grey" })).toBeTruthy();
    expect(within(now).getByText("2 archived")).toBeTruthy();
    expect(screen.getAllByText(/archived$/)).toHaveLength(1);
  });

  it("shows one moved line for a pair with no chats left on Now", () => {
    const pairs = beforeNowPairs([
      { ...chat("moved-worker", "worker", null), isUnder: "target-bot" },
      chat("target-bot", "bot", null),
    ]);
    render(<View pairs={pairs} nowSlot={null} />);
    expect(screen.getAllByText("Works for target-bot now")).toHaveLength(1);
  });

  it("predicts the destination for a worker during the wait", () => {
    const pairs = beforeNowPairs([
      { ...chat("moved-worker", "worker", null), isUnder: "worker-bot" },
      chat("worker-bot", "bot", null),
    ]);
    render(<WaitView pairs={pairs} showsNumbers={false} />);
    expect(screen.getByText("Will work for worker-bot")).toBeTruthy();
  });

  it("predicts the destination for a thread during the wait", () => {
    const pairs = beforeNowPairs([
      {
        ...chat("moved-thread", "thread", null),
        isUnder: "thread-bot",
        threadOf: "thread-bot",
      },
      chat("thread-bot", "bot", null),
    ]);
    render(<WaitView pairs={pairs} showsNumbers={false} />);
    expect(screen.getByText("Will be a thread of thread-bot")).toBeTruthy();
  });

  it("uses the lesson's current wording for a moved thread", () => {
    const pairs = beforeNowPairs([
      {
        ...chat("moved-thread", "thread", null),
        isUnder: "thread-bot",
        threadOf: "thread-bot",
      },
      chat("thread-bot", "bot", null),
    ]);
    render(<View pairs={pairs} nowSlot={null} />);
    expect(screen.getByText("A thread of thread-bot now")).toBeTruthy();
  });

  it("pressing a worker under Before opens its bot under Now and lights both rows", () => {
    render(<View pairs={EXAMPLE_PAIRS} nowSlot="An example task" />);
    const testsBefore = within(
      screen.getAllByRole("group", { name: "Before" })[0],
    ).getByRole("button", { name: "Webhook tests" });
    const otherBot = within(
      screen.getAllByRole("group", { name: "Now" })[1],
    ).getByRole("button", { name: "Checkout page redesign" });
    fireEvent.click(testsBefore);
    const handlerNow = within(
      screen.getAllByRole("group", { name: "Now" })[0],
    ).getByRole("button", { name: "Webhook tests" });
    const descriptionId = handlerNow.getAttribute("aria-describedby");
    expect(descriptionId).not.toBeNull();
    expect(document.getElementById(descriptionId ?? "")?.textContent).toBe(
      "a worker for Plan the Stripe move",
    );
    expect(testsBefore.getAttribute("aria-pressed")).toBe("true");
    expect(handlerNow.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("status").textContent).toBe(
      "Webhook tests is now a worker for Plan the Stripe move.",
    );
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
    fireEvent.click(testsBefore);
    expect(screen.getByRole("status").textContent).toBe("");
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
    expect(screen.getByRole("status").textContent).toBe("");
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

  it("tabs through every row and fold, and real keys open folds and light both rows", async () => {
    const user = userEvent.setup();
    render(<View pairs={EXAMPLE_PAIRS} nowSlot="An example task" />);
    const tabOrder = [
      "Plan the Stripe move",
      "Webhook handler",
      "Webhook tests",
      "Cart totals service",
      "BTW - what is an idempotency key",
      "Plan the Stripe move",
      "3 workers",
      "Webhook handler",
      "Webhook tests",
      "Cart totals service",
      "BTW - what is an idempotency key",
      "Checkout page redesign",
      "Review the payment form",
      "Checkout page redesign",
      "1 worker",
      "Review the payment form",
      "Load test",
      "Load test",
      "Refund edge cases",
      "Refund edge cases",
    ];
    expect(tabOrder).toHaveLength(20);
    const occurrences = new Map<string, number>();
    let tabs = 0;
    for (const label of tabOrder) {
      await user.tab();
      tabs += 1;
      const matches = screen.getAllByRole("button", { name: label });
      const occurrence = occurrences.get(label) ?? 0;
      expect(document.activeElement).toBe(matches[occurrence]);
      occurrences.set(label, occurrence + 1);
      if (label === "3 workers") {
        const fold = screen.getByRole("button", { name: "3 workers" });
        await user.keyboard("{Enter}");
        expect(fold.getAttribute("aria-expanded")).toBe("true");
        expect(document.activeElement).toBe(fold);
        await user.keyboard("{Enter}");
        expect(fold.getAttribute("aria-expanded")).toBe("false");
        expect(document.activeElement).toBe(fold);
        await user.keyboard("{Enter}");
        expect(fold.getAttribute("aria-expanded")).toBe("true");
        expect(document.activeElement).toBe(fold);
      }
      if (label === "1 worker") {
        const fold = screen.getByRole("button", { name: "1 worker" });
        await user.keyboard("{Enter}");
        expect(fold.getAttribute("aria-expanded")).toBe("true");
        expect(document.activeElement).toBe(fold);
      }
    }
    expect(tabs).toBe(20);
    await user.keyboard(" ");
    expect(
      within(screen.getAllByRole("group", { name: "Before" })[3])
        .getByRole("button", { name: "Refund edge cases" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      within(screen.getAllByRole("group", { name: "Now" })[3])
        .getByRole("button", { name: "Refund edge cases" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });
});
