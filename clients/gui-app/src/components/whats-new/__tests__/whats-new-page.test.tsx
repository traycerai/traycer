import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TourScene } from "@/components/whats-new/building/scene";
import { WhatsNewNotice } from "@/components/whats-new/whats-new-notice";
import { WhatsNewPage } from "@/components/whats-new/whats-new-page";
import {
  recordWhatsNewOpening,
  useWhatsNewProgressStore,
} from "@/stores/onboarding/whats-new-progress-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { createEmptyCanvas } from "@/stores/epics/canvas/canvas-state";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsStore } from "@/stores/settings/settings-store";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}));
const activateTabIntent = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  activateTabIntent,
}));
const startNewTask = vi.hoisted(() => vi.fn());
vi.mock("@/components/task-bots/new-conversation-actions", () => ({
  startNewTask,
}));
// The building needs a real canvas; `whats-new-tour.spec.ts` draws it.
const scenes = vi.hoisted((): TourScene[] => []);
vi.mock("@/components/whats-new/whats-new-stage", () => ({
  WhatsNewStage: (props: { readonly scene: TourScene }) => {
    scenes.push(props.scene);
    return null;
  },
}));

const press = (name: string): void => {
  fireEvent.click(screen.getByRole("button", { name }));
};
const heading = (): string =>
  screen.getByRole("heading", { level: 1 }).textContent;

function openTour(opening: "from-v1" | "new"): void {
  recordWhatsNewOpening("user-1", opening);
  useWhatsNewStore.setState({ phase: "launch" });
  render(<WhatsNewPage />);
}

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  navigate.mockClear();
  startNewTask.mockClear();
  scenes.length = 0;
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState());
  useWhatsNewStore.setState(useWhatsNewStore.getInitialState());
  useWhatsNewProgressStore.setState(useWhatsNewProgressStore.getInitialState());
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "User One", email: "user@example.com" },
      { userId: "user-1", username: "User One" },
      [],
    );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useAuthStore.getState().setSignedOut();
});

/** Rides to the floor under the heading `to`, by the yellow button. */
function rideTo(to: string): void {
  while (heading() !== to) {
    fireEvent.click(
      screen.getByRole("button", {
        name: /^(Turn on the light|Next floor|Up to the roof)$/,
      }),
    );
  }
}
const wait = (ms: number): void => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};
const lightUp = (): void => wait(4_000);
/** Past the whole building in its lights, which leads to the last screen. */
const toTheEnd = (): void => wait(3_500);
/** From any floor of somebody upgrading. */
const toTheLastScreen = (): void => {
  fireEvent.click(screen.getByRole("button", { name: /Floor 6/ }));
  press("Turn on the light");
  press("Light it all up");
  toTheEnd();
};
const lampSwitch = (): HTMLElement | null => screen.queryByRole("switch");

describe("WhatsNewPage", () => {
  it("never tells somebody new about version 1, on a shorter way up", () => {
    openTour("new");
    press("Show me around");
    expect(screen.getAllByRole("button", { name: /^Floor / })).toHaveLength(4);
    let said = document.body.textContent;
    for (let floor = 0; floor < 4; floor++) {
      lightUp();
      expect(lampSwitch()).toBeNull();
      fireEvent.keyDown(window, { key: "ArrowRight" });
      said += document.body.textContent;
    }
    expect(scenes.at(-1)).toMatchObject({ step: "lighting" });
    toTheEnd();
    expect(heading()).toBe("Now make one yours.");
    expect(said).not.toMatch(/version 1|Where things moved|are bots now/i);
    expect(scenes.every(({ opening }) => opening === "new")).toBe(true);
  });

  it("keeps the opening it has when the answer comes late", () => {
    useWhatsNewStore.setState({ phase: "launch" });
    render(<WhatsNewPage />);
    const start = heading();
    act(() => recordWhatsNewOpening("user-1", "from-v1"));
    expect(heading()).toBe(start);
    expect(scenes.at(-1)).toMatchObject({ opening: "new" });
  });

  it("keeps a floor in version 1 until its light is turned on, there and back", () => {
    openTour("from-v1");
    press("Show me around");
    wait(60_000);
    expect(lampSwitch()?.getAttribute("aria-checked")).toBe("false");
    expect(scenes.at(-1)).toMatchObject({ step: 0, lamp: false });
    expect(document.body.textContent).toContain(
      "Agents could start agents, but each was just a line in a list.",
    );
    press("Turn on the light");
    expect(lampSwitch()?.getAttribute("aria-checked")).toBe("true");
    expect(scenes.at(-1)).toMatchObject({ step: 0, lamp: true });
    fireEvent.click(screen.getByRole("switch"));
    expect(scenes.at(-1)).toMatchObject({ step: 0, lamp: false });
    press("Turn on the light");
    press("Next floor");
    expect(scenes.at(-1)).toMatchObject({ step: 1, lamp: false });
  });

  it("lights later floors by itself once the first light was turned on", () => {
    openTour("from-v1");
    press("Show me around");
    press("Turn on the light");
    press("Next floor");
    expect(scenes.at(-1)).toMatchObject({ step: 1, lamp: false });
    wait(4_300);
    expect(scenes.at(-1)).toMatchObject({ step: 1, lamp: true });
    wait(2_000);
    // Back in version 1 by hand, it stays there.
    press("Next floor");
    press("Turn on the light");
    fireEvent.click(screen.getByRole("switch"));
    wait(60_000);
    expect(scenes.at(-1)).toMatchObject({ step: 2, lamp: false });
  });

  it("does not ride on when the light came on under the press", () => {
    openTour("from-v1");
    press("Show me around");
    press("Turn on the light");
    press("Next floor");
    while (scenes.at(-1)?.lamp !== true) wait(50);
    press("Next floor");
    expect(scenes.at(-1)).toMatchObject({ step: 1, lamp: true });
    wait(2_000);
    press("Next floor");
    expect(scenes.at(-1)).toMatchObject({ step: 2, lamp: false });
  });

  it("shows somebody new the two floors they passed, and their bot again", () => {
    openTour("new");
    press("Show me around");
    rideTo("Close the laptop.");
    press("Light it all up");
    toTheEnd();
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "Biscuit" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Skills/ }));
    expect(heading()).toBe("Teach every bot at once.");
    press("Back to Biscuit");
    expect(heading()).toBe("Now make one yours.");
    fireEvent.click(screen.getByRole("button", { name: /^Environments/ }));
    expect(document.body.textContent).not.toMatch(/version 1/i);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    // Dressed, the bot is kept for the next task by whoever looks around first.
    press("Look around first");
    expect(useWhatsNewProgressStore.getState().progress).toMatchObject({
      botWaits: true,
      bot: { name: "Biscuit" },
    });
  });

  it("shows the chats somebody upgrading had open, named ones only, up to the end", () => {
    const chat = (id: string, name: string): EpicArtifactRef => ({
      id,
      instanceId: id,
      type: "chat",
      name,
      hostId: "host-1",
    });
    const tiles = [chat("a", "New chat"), chat("b", "Speed up search")];
    useEpicCanvasStore.setState({
      openTabOrder: ["tab-1"],
      tabsById: { "tab-1": { tabId: "tab-1", epicId: "task-1", name: "Shop" } },
      canvasByTabId: {
        "tab-1": {
          ...createEmptyCanvas(),
          tilesByInstanceId: Object.fromEntries(
            tiles.map((tile) => [tile.instanceId, tile]),
          ),
        },
      },
    });
    openTour("from-v1");
    press("Show me around");
    expect(screen.queryByText("Speed up search")).not.toBeNull();
    expect(screen.queryByText("New chat")).toBeNull();
    expect(screen.queryByText("An example")).not.toBeNull();
    toTheLastScreen();
    expect(heading()).toBe("Your bots are waiting.");
    expect(screen.queryByText("Speed up search")).not.toBeNull();
    expect(scenes.at(-1)?.friends).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Speed up search" }));
    expect(useWhatsNewStore.getState().phase).toBe("closed");
    expect(activateTabIntent.mock.calls.at(-1)?.[1]).toMatchObject({
      kind: "open-epic",
      epicId: "task-1",
      tabId: "tab-1",
      focus: { focusArtifactId: "b" },
    });
    press("Make a new bot");
    expect(heading()).toBe("Now make one yours.");
    expect(scenes.at(-1)?.friends).toHaveLength(0);
    cleanup();
    useWhatsNewProgressStore.setState(
      useWhatsNewProgressStore.getInitialState(),
    );
    openTour("new");
    press("Show me around");
    expect(heading()).toBe("Give a bot a task.");
    expect(screen.queryByText("Speed up search")).toBeNull();
  });

  it("tells somebody upgrading what moved, with a removed mode only if it was theirs", () => {
    openTour("from-v1");
    press("Show me around");
    toTheLastScreen();
    const subjects = (): string =>
      screen
        .getAllByRole("listitem")
        .map((item) => item.textContent)
        .join();
    expect(subjects()).toContain(
      "Agents and terminal agents Now bots, history kept",
    );
    expect(subjects()).not.toContain("Supervised");
    act(() => {
      useSettingsStore.setState({ defaultPermissionWasRemoved: true });
    });
    expect(subjects()).toContain("Supervised and Auto-accept edits");
    act(() => {
      useSettingsStore.setState({ defaultPermissionWasRemoved: false });
    });
  });

  it("goes from the first screen straight to what moved, only when upgrading", () => {
    openTour("from-v1");
    press("See what moved");
    expect(heading()).toBe("Your bots are waiting.");
    expect(screen.getAllByText("Where things moved")).not.toHaveLength(0);
    cleanup();
    useWhatsNewProgressStore.setState(
      useWhatsNewProgressStore.getInitialState(),
    );
    openTour("new");
    expect(screen.queryByRole("button", { name: "See what moved" })).toBeNull();
  });

  it("is left from the first screen, from a floor, with Escape and from the end", () => {
    const leaveWith = (leave: () => void): void => {
      openTour("from-v1");
      expect(useWhatsNewStore.getState().drawn).toBe(true);
      leave();
      expect(useWhatsNewStore.getState().phase).toBe("closed");
      cleanup();
      expect(useWhatsNewStore.getState().drawn).toBe(false);
    };
    leaveWith(() => press("Start working esc"));
    leaveWith(() => {
      press("Show me around");
      press("Start working esc");
    });
    leaveWith(() => fireEvent.keyDown(window, { key: "Escape" }));
    leaveWith(() => {
      toTheLastScreen();
      press("Go to my tasks");
    });
    expect(navigate).not.toHaveBeenCalled();
    expect(startNewTask).not.toHaveBeenCalled();
  });

  it("comes back to the floor it was left on, from the start page", () => {
    openTour("from-v1");
    press("Show me around");
    rideTo("Now tasks start themselves.");
    press("Start working esc");
    cleanup();

    render(<WhatsNewNotice shown />);
    expect(screen.getByRole("status").textContent).toContain(
      "See what's new in 2.0.",
    );
    press("Back to the tour");
    expect(useWhatsNewStore.getState().phase).toBe("over-app");
    cleanup();
    render(<WhatsNewPage />);
    expect(heading()).toBe("Now tasks start themselves.");
  });

  it("starts the next task with the bot that was made", () => {
    openTour("new");
    press("Show me around");
    rideTo("Close the laptop.");
    press("Light it all up");
    toTheEnd();
    const name = screen.getByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "  " } });
    expect(screen.queryByText("New task with Pixel")).not.toBeNull();
    fireEvent.change(name, { target: { value: "Biscuit" } });
    press("Cat");
    press("Red");
    press("Change glasses");
    press("New task with Biscuit");

    // It opens a task even where tabs are open already.
    expect(startNewTask.mock.calls).toEqual([[{ replace: false }]]);
    expect(useWhatsNewStore.getState().phase).toBe("closed");
    expect(useWhatsNewProgressStore.getState().progress).toMatchObject({
      finished: true,
      botWaits: true,
      onStartPage: true,
      bot: {
        name: "Biscuit",
        look: {
          mark: { kind: "mascot", shape: "cat" },
          color: "#f08a7a",
          eyewear: "glasses",
        },
      },
    });
    cleanup();
    render(<WhatsNewNotice shown />);
    expect(screen.getByRole("status").textContent).toContain(
      "Biscuit is ready. Your next task starts with it.",
    );
  });

  it("keeps the arrow keys for the text while a name is typed", () => {
    openTour("new");
    press("Show me around");
    rideTo("Close the laptop.");
    press("Light it all up");
    toTheEnd();
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Name" }), {
      key: "ArrowLeft",
    });
    expect(heading()).toBe("Now make one yours.");
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(heading()).toBe("Close the laptop.");
  });
});
