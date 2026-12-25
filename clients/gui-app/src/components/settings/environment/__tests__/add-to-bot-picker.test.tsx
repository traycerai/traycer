import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usageBotKey } from "@traycer/protocol/environment/connector-usage";
import { Button } from "@/components/ui/button";
import {
  AddToBotPicker,
  type PickableBot,
  type PickableBots,
} from "../add-to-bot-picker";

const viewport = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => viewport.phone,
  isMobileViewport: () => viewport.phone,
}));

function pickable(key: string, title: string, taskTitle: string): PickableBot {
  return {
    taskId: `task-${key}`,
    botOwnerKey: `owner-${key}`,
    botChatId: `chat-${key}`,
    title,
    taskTitle,
  };
}

const FIRST = pickable("a", "Build bot", "Ship the release");
const SECOND = pickable("b", "Build bot", "Fix the nightly run");

function ready(bots: readonly PickableBot[]): PickableBots {
  return { kind: "ready", bots };
}

const LOADING: PickableBots = { kind: "loading" };

interface Shape {
  readonly surface: string;
  readonly phone: boolean;
  readonly role: "menu" | "dialog";
  readonly row: "menuitem" | "button";
}

/** The two shapes of the picker, and what it and a row are in each. */
const SURFACES: readonly Shape[] = [
  { surface: "menu", phone: false, role: "menu", row: "menuitem" },
  { surface: "sheet", phone: true, role: "dialog", row: "button" },
];

interface Given {
  readonly bots: PickableBots;
  readonly newBot: boolean;
  /** The bots that have the connector; null for a picker without a search. */
  readonly taken?: readonly PickableBot[] | null;
  /** Whether the picker is open from the start, with no press. */
  readonly startOpen: boolean;
}

/** The caller's side of the picker: it keeps whether it is open. */
function Owner(props: {
  readonly startOpen: boolean;
  readonly bots: PickableBots;
  readonly taken: readonly PickableBot[] | null;
  readonly onPick: (bot: PickableBot, button: HTMLElement | null) => void;
  readonly onNewBot: ((button: HTMLElement | null) => void) | null;
}) {
  const [open, setOpen] = useState(props.startOpen);
  return (
    <AddToBotPicker
      title="Add a bot to GitLab"
      open={open}
      onOpenChange={setOpen}
      bots={props.bots}
      taken={
        props.taken === null ? null : new Set(props.taken.map(usageBotKey))
      }
      onPick={props.onPick}
      onNewBot={props.onNewBot}
    >
      <Button type="button">Add to a bot</Button>
    </AddToBotPicker>
  );
}

function mount(given: Given) {
  const onPick =
    vi.fn<(bot: PickableBot, button: HTMLElement | null) => void>();
  const onNewBot = vi.fn<(button: HTMLElement | null) => void>();
  const picker = (bots: PickableBots) => (
    <Owner
      startOpen={given.startOpen}
      bots={bots}
      taken={given.taken ?? null}
      onPick={onPick}
      onNewBot={given.newBot ? onNewBot : null}
    />
  );
  const view = render(picker(given.bots));
  return {
    onPick,
    onNewBot,
    // An open picker hides the rest of the page from the accessibility tree.
    button: screen.getByRole("button", { name: "Add to a bot", hidden: true }),
    becomes: (bots: PickableBots) => view.rerender(picker(bots)),
  };
}

/**
 * jsdom runs no animations, so a closed surface is gone at once. Naming an
 * animation on it keeps it drawn, as it is while it closes in a browser.
 */
function keepClosingSurfacesDrawn(): void {
  const computed = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
    const style = computed(element, pseudo);
    // Read late: the style taken on mounting is asked again on closing.
    Object.defineProperty(style, "animationName", {
      configurable: true,
      get: () =>
        element.getAttribute("data-state") === "closed" ? "closing" : "none",
    });
    return style;
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  viewport.phone = false;
});

describe.each(SURFACES)("the bot picker as a $surface", (shape) => {
  /** Opens the picker and returns it. */
  async function open(given: Given) {
    viewport.phone = shape.phone;
    const picker = mount(given);
    await userEvent.click(picker.button);
    return { ...picker, opened: screen.getByRole(shape.role) };
  }

  const rows = (opened: HTMLElement): HTMLElement[] =>
    within(opened).queryAllByRole(shape.row, { name: /bot/iu });

  it("is named by the title its caller gives", async () => {
    await open({ bots: ready([FIRST]), newBot: true, startOpen: false });

    expect(
      screen.getByRole(shape.role, { name: "Add a bot to GitLab" }),
    ).toBeTruthy();
  });

  it("calls onNewBot once from New bot, and closes", async () => {
    const { opened, button, onNewBot, onPick } = await open({
      bots: ready([FIRST]),
      newBot: true,
      startOpen: false,
    });

    await userEvent.click(
      within(opened).getByRole(shape.row, { name: "New bot" }),
    );

    expect(onNewBot).toHaveBeenCalledOnce();
    expect(onNewBot.mock.calls[0][0]).toBe(button);
    expect(onPick).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole(shape.role)).toBeNull());
  });

  it("offers no New bot where one can't be made", async () => {
    const { opened } = await open({
      bots: ready([FIRST]),
      newBot: false,
      startOpen: false,
    });

    expect(rows(opened)).toHaveLength(1);
    expect(within(opened).queryByText("New bot")).toBeNull();
  });

  it("calls onNewBot at once, opening nothing, when there is no bot to choose", async () => {
    viewport.phone = shape.phone;
    const { button, onNewBot } = mount({
      bots: ready([]),
      newBot: true,
      startOpen: false,
    });

    await userEvent.click(button);

    expect(onNewBot).toHaveBeenCalledOnce();
    expect(onNewBot.mock.calls[0][0]).toBe(button);
    expect(screen.queryByRole(shape.role)).toBeNull();
  });

  it("says so when there is none to choose or make", async () => {
    const { opened } = await open({
      bots: ready([]),
      newBot: false,
      startOpen: false,
    });

    expect(within(opened).getByText("No bots you can edit.")).toBeTruthy();
  });

  it("shows a spinner and New bot while loading, then goes to the new bot for an empty list", async () => {
    const { opened, button, becomes, onNewBot } = await open({
      bots: LOADING,
      newBot: true,
      startOpen: false,
    });
    expect(within(opened).getByTestId("bots-to-pick-loading")).toBeTruthy();
    expect(
      within(opened).getByRole(shape.row, { name: "New bot" }),
    ).toBeTruthy();
    expect(onNewBot).not.toHaveBeenCalled();

    becomes(ready([]));

    await waitFor(() => expect(screen.queryByRole(shape.role)).toBeNull());
    expect(onNewBot).toHaveBeenCalledOnce();
    expect(onNewBot.mock.calls[0][0]).toBe(button);
  });

  it("says the bots couldn't be loaded, and Retry asks again without closing", async () => {
    const retry = vi.fn<() => void>();
    const { opened } = await open({
      bots: { kind: "failed", retry },
      newBot: true,
      startOpen: false,
    });
    expect(within(opened).getByText("Couldn't load bots.")).toBeTruthy();

    await userEvent.click(
      within(opened).getByRole(shape.row, { name: "Retry" }),
    );

    expect(retry).toHaveBeenCalledOnce();
    expect(screen.getByRole(shape.role)).toBe(opened);
  });
});

describe.each(SURFACES)(
  "the bot picker's $surface, opened by its owner",
  (shape) => {
    function openedByOwner(bots: PickableBots, newBot: boolean) {
      viewport.phone = shape.phone;
      return mount({ bots, newBot, startOpen: true });
    }

    it("shows the bots, and a pick hands over the button", async () => {
      const { button, onPick } = openedByOwner(ready([FIRST]), true);

      await userEvent.click(
        screen.getByRole(shape.row, { name: /Ship the release/u }),
      );

      expect(onPick).toHaveBeenCalledOnce();
      expect(onPick.mock.calls[0][0]).toBe(FIRST);
      expect(onPick.mock.calls[0][1]).toBe(button);
      await waitFor(() => expect(screen.queryByRole(shape.role)).toBeNull());
    });

    it("shows the bots once they are loaded, and calls nothing", () => {
      const { becomes, onPick, onNewBot } = openedByOwner(LOADING, true);

      becomes(ready([FIRST]));

      expect(
        screen.getByRole(shape.row, { name: /Ship the release/u }),
      ).toBeTruthy();
      expect(onPick).not.toHaveBeenCalled();
      expect(onNewBot).not.toHaveBeenCalled();
    });

    it("goes straight to the new bot with none to choose, drawing nothing", () => {
      const { button, onNewBot } = openedByOwner(ready([]), true);

      expect(onNewBot).toHaveBeenCalledOnce();
      expect(onNewBot.mock.calls[0][0]).toBe(button);
      expect(screen.queryByRole(shape.role)).toBeNull();
    });

    it("says so with none to choose or make", () => {
      openedByOwner(ready([]), false);

      expect(
        within(screen.getByRole(shape.role)).getByText("No bots you can edit."),
      ).toBeTruthy();
    });

    it.each([
      { then: "the same bot", second: /Ship the release/u },
      { then: "New bot", second: /New bot/u },
    ])(
      "does nothing for a press on $then while it closes after a pick",
      ({ second }) => {
        keepClosingSurfacesDrawn();
        const { onPick, onNewBot } = openedByOwner(ready([FIRST]), true);
        const surface = screen.getByRole(shape.role);
        const bot = within(surface).getByRole(shape.row, {
          name: /Ship the release/u,
        });
        const next = within(surface).getByRole(shape.row, { name: second });

        fireEvent.click(bot);
        expect(surface.getAttribute("data-state")).toBe("closed");
        expect(next.isConnected).toBe(true);
        fireEvent.click(next);

        expect(onPick).toHaveBeenCalledOnce();
        expect(onNewBot).not.toHaveBeenCalled();
      },
    );
  },
);

describe("the bot picker's rows", () => {
  it("picks exactly the bot arrowed to in the menu, by keyboard, and closes", async () => {
    const { button, onPick } = mount({
      bots: ready([FIRST, SECOND]),
      newBot: false,
      startOpen: false,
    });
    button.focus();

    await userEvent.keyboard("{Enter}");
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Build botShip the release", "Build botFix the nightly run"]);
    await userEvent.keyboard("{ArrowDown}{Enter}");

    expect(onPick).toHaveBeenCalledOnce();
    expect(onPick.mock.calls[0][0]).toBe(SECOND);
    expect(onPick.mock.calls[0][1]).toBe(button);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("picks exactly the bot pressed in the sheet, and closes", async () => {
    viewport.phone = true;
    const { button, onPick } = mount({
      bots: ready([FIRST, SECOND]),
      newBot: false,
      startOpen: false,
    });
    await userEvent.click(button);

    await userEvent.click(
      screen.getByRole("button", { name: /Fix the nightly run/u }),
    );

    expect(onPick).toHaveBeenCalledOnce();
    expect(onPick.mock.calls[0][0]).toBe(SECOND);
    expect(onPick.mock.calls[0][1]).toBe(button);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps each of two bots with one title on its own row, by its key", async () => {
    const { button, becomes } = mount({
      bots: ready([FIRST, SECOND]),
      newBot: false,
      startOpen: false,
    });
    await userEvent.click(button);
    const second = screen.getByRole("menuitem", {
      name: /Fix the nightly run/u,
    });

    becomes(ready([SECOND]));

    expect(screen.getByRole("menuitem")).toBe(second);
  });

  it("names a task without a title as every list does", async () => {
    const { button } = mount({
      bots: ready([pickable("c", "Triage bot", "")]),
      newBot: false,
      startOpen: false,
    });

    await userEvent.click(button);

    expect(screen.getByRole("menuitem").textContent).toBe(
      "Triage botUntitled task",
    );
  });
});

it("puts Enter on the first bot to pick, once the bots are read", async () => {
  const other = pickable("c", "Triage bot", "Sort the inbox");
  const { becomes, button, onNewBot, onPick } = mount({
    bots: LOADING,
    newBot: true,
    taken: [FIRST],
    startOpen: false,
  });
  await userEvent.click(button);

  becomes(ready([FIRST, other]));
  await userEvent.keyboard("{Enter}");

  expect(onPick.mock.calls.map(([bot]) => bot)).toEqual([other]);
  expect(onNewBot).not.toHaveBeenCalled();
});

describe.each([
  { surface: "popover", phone: false, search: "combobox", row: "option" },
  { surface: "sheet", phone: true, search: "searchbox", row: "button" },
])("the bot picker with a search, as a $surface", ({ phone, search, row }) => {
  const OTHER = pickable("c", "Triage bot", "Sort the inbox");

  async function open(taken: readonly PickableBot[], newBot: boolean) {
    viewport.phone = phone;
    const picker = mount({
      bots: ready([FIRST, OTHER]),
      newBot,
      taken,
      startOpen: false,
    });
    await userEvent.click(picker.button);
    const opened = within(
      screen.getByRole("dialog", { name: "Add a bot to GitLab" }),
    );
    return { ...picker, opened, field: opened.getByRole(search) };
  }

  it("finds a bot by its name or its task, and picks it", async () => {
    const { button, field, onPick, opened } = await open([], true);

    await userEvent.type(field, "INBOX");
    expect(opened.queryByRole(row, { name: /Build bot/u })).toBeNull();
    await userEvent.clear(field);
    await userEvent.type(field, "triage");
    await userEvent.click(opened.getByRole(row, { name: /Triage bot/u }));

    expect(onPick).toHaveBeenCalledOnce();
    expect(onPick.mock.calls[0][0]).toBe(OTHER);
    expect(onPick.mock.calls[0][1]).toBe(button);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("ticks a bot that has the connector, and picks only the others", async () => {
    const { onPick, opened } = await open([FIRST], true);
    const has = opened.getByRole(row, { name: /Build bot.*Added/u });

    fireEvent.click(has);
    expect(onPick).not.toHaveBeenCalled();
    expect(opened.queryByRole(row, { name: /Triage bot.*Added/u })).toBeNull();

    await userEvent.click(opened.getByRole(row, { name: /Triage bot/u }));
    expect(onPick.mock.calls.map(([bot]) => bot)).toEqual([OTHER]);
  });

  it("goes on to a new bot when every bot has the connector", async () => {
    const { button, onNewBot, onPick, opened } = await open(
      [FIRST, OTHER],
      true,
    );
    expect(opened.getAllByRole(row, { name: /Added/u })).toHaveLength(2);
    expect(onNewBot).not.toHaveBeenCalled();

    await userEvent.click(opened.getByRole(row, { name: "New bot" }));

    expect(onNewBot.mock.calls).toEqual([[button]]);
    expect(onPick).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it.each([true, false])(
    "says that no bot matches, with New bot still there: %s",
    async (newBot) => {
      const { field, opened } = await open([], newBot);

      await userEvent.type(field, "zebra");

      expect(opened.getByText("No bots match “zebra”")).toBeTruthy();
      expect(opened.queryByText("No bots you can edit.")).toBeNull();
      expect(opened.queryAllByRole(row, { name: "New bot" })).toHaveLength(
        newBot ? 1 : 0,
      );
    },
  );
});
