import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { TourScene } from "@/components/whats-new/building/scene";
import type { TourSetup } from "@/components/whats-new/tour-setup";
import { WhatsNewNotice } from "@/components/whats-new/whats-new-notice";
import { WhatsNewPage } from "@/components/whats-new/whats-new-page";
import {
  giveWhatsNewBotToTask,
  takeWhatsNewBotTask,
  recordWhatsNewOpening,
  useWhatsNewProgressStore,
} from "@/stores/onboarding/whats-new-progress-store";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { createEmptyCanvas } from "@/stores/epics/canvas/canvas-state";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useTabsStore } from "@/stores/tabs/store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";

const navigate = vi.hoisted(() => vi.fn());
const router = vi.hoisted(() => ({
  state: { location: { pathname: "/" } },
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
  useRouter: () => router,
}));
const activateTabIntent = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  activateTabIntent,
}));
const toast = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast }));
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

const NO_ANSWER = vi.hoisted(() => ({ data: undefined, isSuccess: false }));
const catalogue = vi.hoisted(
  (): {
    current: {
      readonly data: SandboxCatalogue | undefined;
      readonly isSuccess: boolean;
    };
  } => ({ current: NO_ANSWER }),
);
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => catalogue.current,
}));

// So do its rooms on the menu.
vi.mock("@/components/whats-new/building/room-picture", () => {
  const picture = document.createElement("canvas");
  return { drawRoomPictures: () => Array.from({ length: 6 }, () => picture) };
});

const press = (name: string): void => {
  fireEvent.click(screen.getByRole("button", { name }));
};
const heading = (): string =>
  screen.getByRole("heading", { level: 1 }).textContent;

function openTour(opening: "from-v1" | "new"): void {
  recordWhatsNewOpening("user-1", opening);
  useWhatsNewStore.setState({ phase: "launch" });
  render(<WhatsNewPage setup={null} rides />);
}

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  navigate.mockClear();
  router.state.location.pathname = "/";
  startNewTask.mockClear();
  toast.mockClear();
  scenes.length = 0;
  catalogue.current = NO_ANSWER;
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState());
  useOnboardingStore.getState().reset();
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
        name: /^(Turn on the light|Next)$/,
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
  press("Send it to the cloud");
  press("Finish");
  toTheEnd();
};
const lampSwitch = (): HTMLElement | null => screen.queryByRole("switch");

describe("WhatsNewPage", () => {
  it("shows somebody new every floor, and never tells them about version 1", () => {
    openTour("new");
    press("Show me around");
    expect(screen.getAllByRole("button", { name: /^Floor / })).toHaveLength(6);
    let said = document.body.textContent;
    for (let floor = 0; floor < 6; floor++) {
      lightUp();
      expect(lampSwitch()).toBeNull();
      fireEvent.keyDown(window, { key: "ArrowRight" });
      said += document.body.textContent;
    }
    // On the last floor that sent the message.
    expect(scenes.at(-1)).toMatchObject({ step: 5, sent: true });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(scenes.at(-1)).toMatchObject({ step: "lighting" });
    toTheEnd();
    expect(heading()).toBe("Now make one yours.");
    expect(said).not.toMatch(/version 1|Where things moved|are bots now/i);
    expect(scenes.every(({ opening }) => opening === "new")).toBe(true);
  });

  const setUp = (setup: Partial<TourSetup>, rides: boolean) => {
    const done = { onStep: vi.fn(), onDone: vi.fn(), onSkip: vi.fn() };
    render(
      <WhatsNewPage
        rides={rides}
        setup={{
          steps: ["agents", "work"],
          crew: [],
          boxes: 0,
          nothingBrought: true,
          panels: { agents: "Every agent", work: "Every session" },
          ...done,
          ...setup,
        }}
      />,
    );
    return done;
  };

  it("sets up the ground floor first, and is done with that at the first floor", () => {
    recordWhatsNewOpening("user-1", "new");
    const { onStep, onDone, onSkip } = setUp({}, true);
    press("Come in");
    expect(document.body.textContent).toContain("Every agent");
    expect(
      within(screen.getByRole("navigation"))
        .getAllByRole("button")
        .map((way) => way.getAttribute("aria-label") ?? way.textContent),
    ).toEqual([
      "Your agents",
      "Your work",
      "Floor 1, Bots",
      "Floor 2, Calls",
      "Floor 3, Connectors",
      "Floor 4, Factories",
      "Floor 5, Environments",
      "Floor 6, Sandboxes",
    ]);
    press("Next");
    expect(document.body.textContent).toContain("Every session");
    expect(onStep.mock.calls).toEqual([["agents"], ["work"]]);
    expect(onDone).not.toHaveBeenCalled();
    press("Skip this");
    expect(heading()).toBe("Give a bot a task.");
    expect(onDone).toHaveBeenCalledOnce();
    press("Start working esc");
    expect(onSkip).not.toHaveBeenCalled();
  });

  it("lights the ground floor once an agent is on, and says who skipped where", () => {
    recordWhatsNewOpening("user-1", "new");
    const look = useWhatsNewProgressStore.getState().progress.bot.look;
    const { onSkip } = setUp({ crew: [look], boxes: 12 }, true);
    press("Come in");
    expect(scenes.at(-1)).toMatchObject({
      step: "agents",
      lamp: true,
      crew: [look],
      boxes: 12,
    });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onSkip.mock.calls).toEqual([["agents"]]);
    expect(useWhatsNewStore.getState().phase).toBe("closed");
  });

  it("ends with the setup for somebody who has been on the tour", () => {
    recordWhatsNewOpening("user-1", "new");
    const { onDone } = setUp({ steps: ["agents"] }, false);
    press("Come in");
    press("Start working");
    expect(onDone).toHaveBeenCalledOnce();
    // It wasn't on the tour now, which stays as it was left.
    expect(useWhatsNewProgressStore.getState().progress.onStartPage).toBe(
      false,
    );
  });

  it("keeps a floor lit when its own way there is pressed again", () => {
    openTour("new");
    press("Show me around");
    lightUp();
    fireEvent.click(screen.getByRole("button", { name: /^Floor 1/ }));
    expect(scenes.at(-1)).toMatchObject({ step: 0, lamp: true });
  });

  it("keeps the opening it has when the answer comes late", () => {
    useWhatsNewStore.setState({ phase: "launch" });
    render(<WhatsNewPage setup={null} rides />);
    const start = heading();
    act(() => recordWhatsNewOpening("user-1", "from-v1"));
    expect(heading()).toBe(start);
    expect(scenes.at(-1)).toMatchObject({ opening: "new" });
  });

  it("shows version 1 to somebody it set this device up for, before anybody has answered", () => {
    useOnboardingStore.setState({ completedAt: 1, completedInVersion2: false });
    useWhatsNewStore.setState({ phase: "over-app" });
    render(<WhatsNewPage setup={null} rides />);
    expect(scenes.at(-1)).toMatchObject({ opening: "from-v1" });
    // The servers are still to be asked.
    expect(useWhatsNewProgressStore.getState().progress.opening).toBeNull();
  });

  it("keeps every floor in version 1 until its light is turned on, there and back", () => {
    openTour("from-v1");
    press("Show me around");
    wait(60_000);
    expect(lampSwitch()?.getAttribute("aria-checked")).toBe("false");
    expect(scenes.at(-1)).toMatchObject({ step: 0, lamp: false });
    expect(document.body.textContent).toContain(
      "Agents could start agents, and you found them all in one list.",
    );
    const previous = document.querySelector<HTMLElement>(".whats-new-before");
    const heading = document.querySelector<HTMLElement>(".whats-new-now h1");
    expect(document.activeElement).toBe(previous);
    expect(previous?.hasAttribute("inert")).toBe(false);
    expect(heading?.closest("[inert]")).not.toBeNull();
    press("Turn on the light");
    expect(document.activeElement).toBe(heading);
    expect(previous?.hasAttribute("inert")).toBe(true);
    expect(heading?.closest("[inert]")).toBeNull();
    expect(lampSwitch()?.getAttribute("aria-checked")).toBe("true");
    expect(scenes.at(-1)).toMatchObject({ step: 0, lamp: true });
    fireEvent.click(screen.getByRole("switch"));
    expect(scenes.at(-1)).toMatchObject({ step: 0, lamp: false });
    press("Turn on the light");
    press("Next");
    wait(60_000);
    expect(scenes.at(-1)).toMatchObject({ step: 1, lamp: false });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(scenes.at(-1)).toMatchObject({ step: 1, lamp: true });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(scenes.at(-1)).toMatchObject({ step: 2, lamp: false });
  });

  it("keeps a floor lit for the way back, and plays its picture again", () => {
    openTour("new");
    press("Show me around");
    lightUp();
    press("Next");
    lightUp();
    press("Floor 1, Bots");
    expect(scenes.at(-1)).toMatchObject({ step: 0, lamp: true, round: 0 });
    press("Play again");
    expect(scenes.at(-1)).toMatchObject({ step: 0, lamp: true, round: 1 });
  });

  it("sends nothing to the sandbox until the person sends the message", () => {
    openTour("new");
    press("Show me around");
    press("Floor 6, Sandboxes");
    wait(60_000);
    expect(scenes.at(-1)).toMatchObject({ step: 5, lamp: true, sent: false });
    // Somebody who only looked at other floors has not sent it.
    press("Floor 1, Bots");
    press("Floor 6, Sandboxes");
    expect(scenes.at(-1)).toMatchObject({ step: 5, lamp: true, sent: false });
    fireEvent.click(screen.getByText(/Run every test before we ship/));
    expect(scenes.at(-1)).toMatchObject({ sent: true });
    press("Play again");
    expect(scenes.at(-1)).toMatchObject({ sent: false });
    // The yellow button sends it too, and only then leads on.
    expect(screen.getByRole("status").textContent).toBe("");
    press("Send it to the cloud");
    expect(scenes.at(-1)).toMatchObject({ step: 5, sent: true });
    expect(screen.getByRole("status").textContent).toBe(
      "You: Run every test before we ship. Your bot: All passed. Your laptop stayed free.",
    );
    expect(screen.getByRole("button", { name: "Finish" })).toBeTruthy();
    // Somebody who comes back finds it as they left it.
    press("Floor 1, Bots");
    press("Floor 6, Sandboxes");
    expect(scenes.at(-1)).toMatchObject({ step: 5, sent: true });
  });

  it("says that sandboxes are closed while the server offers none", () => {
    catalogue.current = { data: { providers: [] }, isSuccess: true };
    openTour("from-v1");
    press("Show me around");
    press("Floor 6, Sandboxes");
    press("Turn on the light");
    expect(heading()).toBe("Send the heavy work to the cloud.");
    expect(document.body.textContent).toContain(
      "New sandboxes aren’t available right now.",
    );
    expect(document.body.textContent).not.toContain(
      "or choose one as a new task’s computer",
    );
  });

  it("keeps the usual words when the answer that closed sandboxes fails to refresh", () => {
    catalogue.current = { data: { providers: [] }, isSuccess: false };
    openTour("from-v1");
    press("Show me around");
    press("Floor 6, Sandboxes");
    press("Turn on the light");
    expect(document.body.textContent).toContain(
      "or choose one as a new task’s computer",
    );
  });

  it("lights the Sandboxes floor when its message is sent in the dark", () => {
    openTour("new");
    press("Show me around");
    press("Floor 6, Sandboxes");
    expect(scenes.at(-1)).toMatchObject({ step: 5, lamp: false });
    press("Send it to the cloud");
    expect(scenes.at(-1)).toMatchObject({ step: 5, lamp: true, sent: true });
  });

  it("closes the building before it leaves the tour", () => {
    openTour("new");
    press("Show me around");
    press("All floors");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(
      screen
        .getByRole("button", { name: "All floors" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    expect(useWhatsNewStore.getState().phase).toBe("launch");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useWhatsNewStore.getState().phase).toBe("closed");
  });

  it("goes on by one screen at a double click", () => {
    openTour("new");
    const go = screen.getByRole("button", { name: "Show me around" });
    fireEvent.click(go, { detail: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Next" }), {
      detail: 2,
    });
    expect(heading()).toBe("Give a bot a task.");
  });

  it("leaves out the press of a double click that lands on another floor's button", () => {
    openTour("from-v1");
    fireEvent.click(screen.getByRole("button", { name: "Show me around" }), {
      detail: 1,
    });
    const first = heading();
    const factories = screen.getByRole("button", { name: /Floor 4/ });
    fireEvent.click(factories, { detail: 2 });
    expect(heading()).toBe(first);
    fireEvent.click(factories, { detail: 1 });
    expect(heading()).not.toBe(first);
  });

  it("takes two quick presses on one screen as two", () => {
    openTour("new");
    press("Show me around");
    lightUp();
    press("Next");
    press("Floor 1, Bots");
    for (const detail of [1, 2]) {
      fireEvent.click(screen.getByRole("button", { name: "Play again" }), {
        detail,
      });
    }
    expect(scenes.at(-1)).toMatchObject({ step: 0, round: 2 });
  });

  it.each(["Escape", "Look around first"])(
    "gives the dressed bot to the next task once after leaving with %s",
    (exit) => {
      openTour("new");
      press("Show me around");
      rideTo("Send the heavy work to the cloud.");
      press("Send it to the cloud");
      press("Finish");
      toTheEnd();
      press("Cat");
      expect(useWhatsNewProgressStore.getState().progress.botWaits).toBe(false);
      if (exit === "Escape") fireEvent.keyDown(window, { key: "Escape" });
      else press(exit);
      expect(useWhatsNewProgressStore.getState().progress).toMatchObject({
        botWaits: true,
        onStartPage: true,
      });
      giveWhatsNewBotToTask("user-1", {
        epicId: "epic-1",
        chatId: "chat-1",
        hostId: "host-1",
      });
      expect(takeWhatsNewBotTask("epic-1", "user-1")).toMatchObject({
        look: { mark: { kind: "mascot", shape: "cat" } },
      });
      expect(takeWhatsNewBotTask("epic-1", "user-1")).toBeNull();
    },
  );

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
    // Whoever left early is told the way back. The last screen says it itself.
    expect(toast.mock.calls).toEqual(
      Array.from({ length: 3 }, () => [
        "Open the tour again in Settings › Getting started.",
      ]),
    );
    toast.mockClear();
    leaveWith(() => {
      toTheLastScreen();
      press("Go to my tasks");
    });
    expect(toast).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(startNewTask).not.toHaveBeenCalled();
  });

  it("closes the Settings it was opened from when a button leads to the app", () => {
    const close = vi.fn();
    setSystemTabModalApi({
      active: { kind: "settings", section: "getting-started" },
      openSettings: vi.fn(),
      openHistory: vi.fn(),
      close,
      setSection: vi.fn(),
      isOverlayActive: (kind) => kind === "settings",
    });
    onTestFinished(() => setSystemTabModalApi(null));

    openTour("from-v1");
    press("Start working esc");
    expect(close).not.toHaveBeenCalled();
    cleanup();

    openTour("from-v1");
    press("See what moved");
    press("Go to my tasks");
    expect(close).toHaveBeenCalledOnce();
    cleanup();

    openTour("from-v1");
    press("Make a new bot");
    press("Give it a task");
    expect(close).toHaveBeenCalledTimes(2);
    expect(startNewTask).toHaveBeenCalledOnce();
  });

  it("leads away from a Settings page of its own", () => {
    onTestFinished(() => {
      useTabsStore.setState(useTabsStore.getInitialState(), true);
    });
    router.state.location.pathname = "/settings/getting-started";
    openTour("from-v1");
    press("Start working esc");
    cleanup();
    expect(navigate).not.toHaveBeenCalled();

    const goToMyTasks = (): void => {
      act(() => useWhatsNewStore.getState().openAgain("user-1"));
      render(<WhatsNewPage setup={null} rides />);
      press("See what moved");
      press("Go to my tasks");
      cleanup();
    };
    goToMyTasks();
    expect(navigate.mock.calls).toEqual([[{ to: "/" }]]);

    // As a tab, it gives way to the one that was in view before it.
    useTabsStore.getState().openSystemTab({
      kind: "settings",
      name: "Settings",
      lastPath: "/settings/getting-started",
    });
    goToMyTasks();
    expect(startNewTask).toHaveBeenCalledOnce();
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-a", "Alpha");
    useTabsStore.setState({
      stripOrder: [
        { kind: "epic", id: tabId },
        { kind: "settings", id: "settings" },
      ],
    });
    goToMyTasks();
    expect(activateTabIntent.mock.calls.at(-1)?.[1]).toMatchObject({
      kind: "epic",
      epicId: "epic-a",
      tabId,
    });
    expect(navigate).toHaveBeenCalledOnce();
    expect(startNewTask).toHaveBeenCalledOnce();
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
    render(<WhatsNewPage setup={null} rides />);
    expect(heading()).toBe("Now tasks start themselves.");
  });

  it("starts the next task with the bot that was made", () => {
    openTour("new");
    press("Show me around");
    rideTo("Send the heavy work to the cloud.");
    press("Send it to the cloud");
    press("Finish");
    toTheEnd();
    press("Cat");
    press("Red");
    press("Change glasses");
    press("Give it a task");

    // It opens a task even where tabs are open already.
    expect(startNewTask.mock.calls).toEqual([[{ replace: false }]]);
    expect(useWhatsNewStore.getState().phase).toBe("closed");
    expect(useWhatsNewProgressStore.getState().progress).toMatchObject({
      finished: true,
      botWaits: true,
      onStartPage: true,
      bot: {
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
      "Your bot is ready. Your next task starts with it.",
    );
  });
});
