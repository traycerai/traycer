import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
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
}

function mount(given: Given) {
  const onPick =
    vi.fn<(bot: PickableBot, button: HTMLElement | null) => void>();
  const onNewBot = vi.fn<(button: HTMLElement | null) => void>();
  const picker = (bots: PickableBots) => (
    <AddToBotPicker
      title="Add a bot to GitLab"
      bots={bots}
      onPick={onPick}
      onNewBot={given.newBot ? onNewBot : null}
    >
      <Button type="button">Add to a bot</Button>
    </AddToBotPicker>
  );
  const view = render(picker(given.bots));
  return {
    onPick,
    onNewBot,
    button: screen.getByRole("button", { name: "Add to a bot" }),
    becomes: (bots: PickableBots) => view.rerender(picker(bots)),
  };
}

afterEach(() => {
  cleanup();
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
    await open({ bots: ready([FIRST]), newBot: true });

    expect(
      screen.getByRole(shape.role, { name: "Add a bot to GitLab" }),
    ).toBeTruthy();
  });

  it("calls onNewBot once from New bot, and closes", async () => {
    const { opened, button, onNewBot, onPick } = await open({
      bots: ready([FIRST]),
      newBot: true,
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
    const { opened } = await open({ bots: ready([FIRST]), newBot: false });

    expect(rows(opened)).toHaveLength(1);
    expect(within(opened).queryByText("New bot")).toBeNull();
  });

  it("calls onNewBot at once, opening nothing, when there is no bot to choose", async () => {
    viewport.phone = shape.phone;
    const { button, onNewBot } = mount({ bots: ready([]), newBot: true });

    await userEvent.click(button);

    expect(onNewBot).toHaveBeenCalledOnce();
    expect(onNewBot.mock.calls[0][0]).toBe(button);
    expect(screen.queryByRole(shape.role)).toBeNull();
  });

  it("says No bots when there is none to choose or make", async () => {
    const { opened } = await open({ bots: ready([]), newBot: false });

    expect(within(opened).getByText("No bots")).toBeTruthy();
  });

  it("shows a spinner and New bot while loading, then New bot alone for an empty list", async () => {
    const { opened, becomes, onNewBot } = await open({
      bots: LOADING,
      newBot: true,
    });
    expect(within(opened).getByTestId("bots-to-pick-loading")).toBeTruthy();
    expect(
      within(opened).getByRole(shape.row, { name: "New bot" }),
    ).toBeTruthy();

    becomes(ready([]));

    expect(opened.textContent).toBe(
      shape.phone ? "Add a bot to GitLabNew botClose" : "New bot",
    );
    expect(within(opened).queryByRole("separator")).toBeNull();
    expect(onNewBot).not.toHaveBeenCalled();
  });

  it("says the bots couldn't be loaded, and Retry asks again without closing", async () => {
    const retry = vi.fn<() => void>();
    const { opened } = await open({
      bots: { kind: "failed", retry },
      newBot: true,
    });
    expect(within(opened).getByText("Couldn't load bots.")).toBeTruthy();

    await userEvent.click(
      within(opened).getByRole(shape.row, { name: "Retry" }),
    );

    expect(retry).toHaveBeenCalledOnce();
    expect(screen.getByRole(shape.role)).toBe(opened);
  });
});

describe("the bot picker's rows", () => {
  it("picks exactly the bot arrowed to in the menu, by keyboard, and closes", async () => {
    const { button, onPick } = mount({
      bots: ready([FIRST, SECOND]),
      newBot: false,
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
    });
    await userEvent.click(button);
    const second = screen.getByRole("menuitem", {
      name: /Fix the nightly run/u,
    });

    becomes(ready([SECOND]));

    expect(screen.getByRole("menuitem")).toBe(second);
  });

  it("draws the name alone for a bot with no task title", async () => {
    const { button } = mount({
      bots: ready([pickable("c", "Triage bot", "")]),
      newBot: false,
    });

    await userEvent.click(button);

    const item = screen.getByRole("menuitem");
    expect(item.textContent).toBe("Triage bot");
    expect(
      within(item).getByText("Triage bot").parentElement?.children,
    ).toHaveLength(1);
  });
});
