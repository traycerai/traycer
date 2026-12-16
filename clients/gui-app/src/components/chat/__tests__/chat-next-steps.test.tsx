import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { ChatDockLineSegment } from "@/components/chat/chat-dock-compact-strip";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DEFAULT_THEME_PRESET } from "@/lib/theme-presets";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import { useChatDockOpenStore } from "@/stores/chats/chat-dock-open-store";
import {
  openRequestSession,
  type RequestSession,
} from "@/stores/chats/__tests__/request-test-support";

let session: RequestSession;
vi.mock("@/components/chat/use-open-chat-requests", () => ({
  useScopedChatSession: () => session.handle.store,
}));

import { NextStepRecord, NextStepsList } from "../chat-next-steps";
import { useNextStepsDock } from "../use-next-steps-dock";

const OFFER = {
  id: "offer-1",
  steps: ["Go ahead", "Show the longer alternative before making a decision"],
};
const INPUT = {
  kind: "fields",
  entries: OFFER.steps.map((value, index) => ({
    key: `step${index + 1}`,
    label: `Step ${index + 1}`,
    value,
  })),
} as const;

beforeEach(() => {
  session = openRequestSession(true);
  session.handle.store.setState({ liveNextSteps: OFFER, nextStepOutcomes: {} });
  useChatDockOpenStore.setState({
    openByChat: new Map(),
    queueCollapsedByHostChat: new Map(),
  });
});

afterEach(() => {
  cleanup();
  session.handle.dispose();
  useChatDockOpenStore.setState({
    openByChat: new Map(),
    queueCollapsedByHostChat: new Map(),
  });
});

function wrap(node: ReactNode): ReactNode {
  return (
    <ResolvedThemeContext.Provider
      value={{ resolvedTheme: "light", themePreset: DEFAULT_THEME_PRESET }}
    >
      <TooltipProvider>{node}</TooltipProvider>
    </ResolvedThemeContext.Provider>
  );
}

describe("next steps dock", () => {
  it("starts closed, opens the list, sends the chosen step, and dismisses by set id", () => {
    const onSend = vi.fn();
    const onDismiss = vi.fn();
    function Dock(): ReactNode {
      const { line } = useNextStepsDock("epic", "chat", {
        canSend: true,
        onSend,
        onDismiss,
      });
      if (line === null) return null;
      return (
        <>
          <ChatDockLineSegment section={line.section} wordsShown />
          {line.list}
        </>
      );
    }
    render(wrap(<Dock />));
    expect(screen.queryByTestId("chat-next-steps-list")).toBeNull();
    fireEvent.click(screen.getByTestId("chat-dock-next-steps-chip"));
    expect(screen.getByTestId("chat-next-steps-list")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: OFFER.steps[1] }));
    expect(onSend).toHaveBeenCalledExactlyOnceWith(OFFER.id, 1, OFFER.steps[1]);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalledExactlyOnceWith(OFFER.id);
    act(() => session.handle.store.setState({ liveNextSteps: null }));
    expect(screen.queryByTestId("chat-dock-next-steps-chip")).toBeNull();
  });

  it("disables sending and dismissing when the chat cannot send", () => {
    function Dock(): ReactNode {
      const { line } = useNextStepsDock("epic", "chat", {
        canSend: false,
        onSend: () => {},
        onDismiss: () => {},
      });
      if (line === null) return null;
      return (
        <>
          <ChatDockLineSegment section={line.section} wordsShown />
          {line.list}
        </>
      );
    }
    render(wrap(<Dock />));
    fireEvent.click(screen.getByTestId("chat-dock-next-steps-chip"));
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Go ahead" })
        .disabled,
    ).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Dismiss" })
        .disabled,
    ).toBe(true);
  });

  it("copies a step without sending or dismissing it", async () => {
    const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const write = Promise.resolve();
    const writeText = vi.fn((_value: string) => write);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    onTestFinished(() => {
      if (previous === undefined)
        Reflect.deleteProperty(navigator, "clipboard");
      else Object.defineProperty(navigator, "clipboard", previous);
    });
    const onSend = vi.fn();
    const onDismiss = vi.fn();
    render(
      wrap(
        <NextStepsList
          offer={OFFER}
          listId="copy-list"
          actions={{ canSend: true, onSend, onDismiss }}
        />,
      ),
    );
    await act(() => {
      fireEvent.click(
        screen.getByRole("button", { name: "Copy next step: Go ahead" }),
      );
      return write;
    });
    expect(writeText).toHaveBeenCalledExactlyOnceWith("Go ahead");
    expect(onSend).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("opens the phone sheet and lets the person choose a step", () => {
    const onSend = vi.fn();
    function PhoneDock(): ReactNode {
      const { sheet } = useNextStepsDock("epic", "chat", {
        canSend: true,
        onSend,
        onDismiss: () => {},
      });
      return sheet;
    }
    render(wrap(<PhoneDock />));
    expect(screen.queryByTestId("chat-next-steps-list")).toBeNull();
    fireEvent.click(screen.getByTestId("chat-next-steps-sheet-chip"));
    expect(screen.getByTestId("chat-next-steps-list")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Go ahead" }));
    expect(onSend).toHaveBeenCalledExactlyOnceWith(OFFER.id, 0, "Go ahead");
  });
});

describe("the detailed next-steps record", () => {
  it.each([
    ["replaced", "Replaced"],
    ["takenBack", "Taken back"],
    ["dismissed", "Dismissed"],
    ["used", "You chose"],
  ] as const)("shows the %s outcome with read-only steps", (outcome, label) => {
    session.handle.store.setState({
      liveNextSteps: null,
      nextStepOutcomes: {
        [OFFER.id]:
          outcome === "used"
            ? { id: OFFER.id, at: 10, outcome, stepIndex: 1 }
            : { id: OFFER.id, at: 10, outcome },
      },
    });
    render(wrap(<NextStepRecord id={OFFER.id} input={INPUT} />));
    expect(screen.getByText(label)).toBeTruthy();
    fireEvent.click(screen.getByText(label));
    expect(screen.getByText("Go ahead")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Go ahead" })).toBeNull();
    if (outcome === "used") expect(screen.getByText("Chosen")).toBeTruthy();
  });

  it("marks the live offer as on offer", () => {
    render(wrap(<NextStepRecord id={OFFER.id} input={INPUT} />));
    expect(screen.getByText("On offer")).toBeTruthy();
  });
});
