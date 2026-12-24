import { useEffect, useReducer, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RevertOnEditDialog } from "@/components/chat/segments/revert-on-edit-dialog";
import {
  expectFocusRingInset,
  expectScrollableDialogLayout,
} from "@/components/ui/__tests__/dialog-scroll-layout-assertions";
import {
  chatTileUiReducer,
  createInitialChatTileUiState,
  type ChatTileUiAction,
} from "@/components/epic-canvas/renderers/chat-tile-session-state";

const onOpenChange = vi.fn();
const onRevert = vi.fn();
const onDontRevert = vi.fn();

function renderDialog(open: boolean) {
  return (
    <RevertOnEditDialog
      open={open}
      onOpenChange={onOpenChange}
      revertArtifacts
      onRevertArtifactsChange={() => undefined}
      onRevert={onRevert}
      onDontRevert={onDontRevert}
      artifactCount={2}
      queuedCount={0}
    />
  );
}

/** Dispatches to the mounted tile state, as the tile's own actions do. */
let dispatchToTile: (action: ChatTileUiAction) => void = () => undefined;

/**
 * The question as the chat tile holds it: its open state and its choice in
 * the tile's own UI state.
 */
function TileQuestion(): ReactNode {
  const [state, dispatch] = useReducer(
    chatTileUiReducer,
    undefined,
    createInitialChatTileUiState,
  );
  useEffect(() => {
    dispatchToTile = dispatch;
  }, []);
  return (
    <RevertOnEditDialog
      open={state.revertOnEditOpen}
      onOpenChange={(open) => {
        dispatch({ type: "setRevertOnEditOpen", open });
      }}
      revertArtifacts={state.revertOnEditRevertArtifacts}
      onRevertArtifactsChange={(revertArtifacts) => {
        dispatch({ type: "setRevertOnEditRevertArtifacts", revertArtifacts });
      }}
      onRevert={onRevert}
      onDontRevert={onDontRevert}
      artifactCount={2}
      queuedCount={0}
    />
  );
}

function openQuestion(): void {
  act(() => {
    dispatchToTile({ type: "setRevertOnEditOpen", open: true });
  });
}

const checkbox = (): HTMLElement =>
  screen.getByRole("checkbox", { name: /also undo/i });

describe("<RevertOnEditDialog /> as the chat tile holds it", () => {
  afterEach(() => {
    cleanup();
    onRevert.mockClear();
    onOpenChange.mockClear();
  });

  it("checks 'Also undo artifacts' again each time the question opens", () => {
    render(<TileQuestion />);
    openQuestion();
    expect(checkbox().getAttribute("aria-checked")).toBe("true");

    // The person opts out for this edit, then cancels it.
    fireEvent.click(checkbox());
    expect(checkbox().getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
    expect(screen.queryByRole("dialog")).toBeNull();

    // The next edit's question starts checked.
    openQuestion();
    expect(checkbox().getAttribute("aria-checked")).toBe("true");
  });
});

describe("<RevertOnEditDialog /> while its exit plays out", () => {
  /**
   * jsdom computes no animation, so the dialog would leave the moment it
   * closes. Its content and overlay report an animation that changes on close
   * instead, which Radix plays out (keeping them mounted) until the content's
   * `animationend`: the window in which a closed question is still there.
   */
  let animation = "enter";
  beforeEach(() => {
    animation = "enter";
    const computed = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (element, pseudo) => {
        const real = computed(element, pseudo);
        const slot = element.getAttribute("data-slot");
        if (slot !== "dialog-content" && slot !== "dialog-overlay") return real;
        return new Proxy(real, {
          get: (target, property) => {
            if (property === "animationName") return animation;
            const value: unknown = Reflect.get(target, property);
            if (typeof value !== "function") return value;
            return (...args: ReadonlyArray<unknown>): unknown =>
              Reflect.apply(value, target, args);
          },
        });
      },
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    onRevert.mockClear();
    onDontRevert.mockClear();
  });

  function endExit(): void {
    const content = screen.queryByTestId("revert-on-edit-dialog");
    if (content === null) return;
    const done = new Event("animationend", { bubbles: true });
    Object.defineProperty(done, "animationName", { value: "exit" });
    act(() => {
      content.dispatchEvent(done);
    });
  }

  it.each([
    ["Cancel", "cancel"],
    ["Escape", "escape"],
  ] as const)(
    "does nothing on Enter, Shift+Enter or a press of its buttons once closed with %s",
    (_how, how) => {
      render(<TileQuestion />);
      openQuestion();
      animation = "exit";
      if (how === "cancel") {
        fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
      } else {
        fireEvent.keyDown(screen.getByTestId("revert-on-edit-dialog"), {
          key: "Escape",
        });
      }

      // Closed, and still in the document while its exit plays out.
      const content = screen.getByTestId("revert-on-edit-dialog");
      fireEvent.keyDown(content, { key: "Enter" });
      fireEvent.keyDown(content, { key: "Enter", shiftKey: true });
      fireEvent.click(screen.getByTestId("revert-on-edit-confirm"));
      fireEvent.click(screen.getByTestId("revert-on-edit-keep"));
      expect(onRevert).not.toHaveBeenCalled();
      expect(onDontRevert).not.toHaveBeenCalled();

      endExit();
      expect(screen.queryByTestId("revert-on-edit-dialog")).toBeNull();
    },
  );

  it("keeps files on Enter and undoes them on Shift+Enter, as its key hints say", async () => {
    const user = userEvent.setup();
    render(<TileQuestion />);
    openQuestion();
    expect(screen.getByTestId("revert-on-edit-confirm").textContent).toBe(
      "Send and undo filesShift+Enter",
    );
    expect(screen.getByTestId("revert-on-edit-keep").textContent).toBe(
      "Send and keep filesEnter",
    );
    expect(document.activeElement).toBe(
      screen.getByTestId("revert-on-edit-keep"),
    );
    await user.keyboard("{Enter}");
    expect(onDontRevert).toHaveBeenCalledOnce();
    expect(onRevert).not.toHaveBeenCalled();
    openQuestion();
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    expect(onRevert).toHaveBeenCalledExactlyOnceWith(true);
    expect(onDontRevert).toHaveBeenCalledOnce();
  });
});

describe("<RevertOnEditDialog /> keys, from every place the focus can be", () => {
  afterEach(() => {
    cleanup();
    onRevert.mockClear();
    onDontRevert.mockClear();
  });

  const PLACES = {
    "the dialog itself": () => screen.getByTestId("revert-on-edit-dialog"),
    "the artifacts tick": checkbox,
    Cancel: () => screen.getByRole("button", { name: /Cancel/ }),
    "Send and keep files": () => screen.getByTestId("revert-on-edit-keep"),
    "Send and undo files": () => screen.getByTestId("revert-on-edit-confirm"),
  } as const;
  type Place = keyof typeof PLACES;
  type Outcome = "keep" | "undo" | "cancel" | "nothing";

  /** What the question did: an answer, a cancel, or nothing at all. */
  function outcome(): Outcome {
    const answers = onRevert.mock.calls.length + onDontRevert.mock.calls.length;
    if (answers === 0) {
      return screen.queryByRole("dialog") === null ? "cancel" : "nothing";
    }
    expect(answers).toBe(1);
    return onRevert.mock.calls.length === 1 ? "undo" : "keep";
  }

  it.each<[string, Place, Outcome]>([
    ["{Enter}", "the dialog itself", "keep"],
    ["{Enter}", "the artifacts tick", "keep"],
    ["{Enter}", "Cancel", "cancel"],
    ["{Enter}", "Send and keep files", "keep"],
    ["{Enter}", "Send and undo files", "keep"],
    ["{Shift>}{Enter}{/Shift}", "the dialog itself", "undo"],
    ["{Shift>}{Enter}{/Shift}", "the artifacts tick", "undo"],
    ["{Shift>}{Enter}{/Shift}", "Cancel", "cancel"],
    ["{Shift>}{Enter}{/Shift}", "Send and keep files", "undo"],
    ["{Shift>}{Enter}{/Shift}", "Send and undo files", "undo"],
    [
      "{Control>}{Shift>}{Enter}{/Shift}{/Control}",
      "Send and undo files",
      "nothing",
    ],
    [" ", "the dialog itself", "nothing"],
    [" ", "the artifacts tick", "nothing"],
    [" ", "Cancel", "cancel"],
    [" ", "Send and keep files", "keep"],
    [" ", "Send and undo files", "undo"],
  ])("on '%s' with the focus on %s: %s", async (keys, place, expected) => {
    const user = userEvent.setup();
    render(<TileQuestion />);
    openQuestion();
    PLACES[place]().focus();
    expect(document.activeElement).toBe(PLACES[place]());
    await user.keyboard(keys);
    expect(outcome()).toBe(expected);
  });

  const keysThatAnswerNothing: ReadonlyArray<[string, object]> = [
    ["Enter while composing", { isComposing: true }],
    ["Shift+Enter while composing", { isComposing: true, shiftKey: true }],
    ["the Enter Safari ends a composition with", { keyCode: 229 }],
  ];
  it.each(
    keysThatAnswerNothing.flatMap(([name, init]) =>
      (Object.keys(PLACES) as Place[]).map((place): [string, Place, object] => [
        name,
        place,
        init,
      ]),
    ),
  )("does nothing on %s, on %s", (_name, place, init) => {
    render(<TileQuestion />);
    openQuestion();
    // Not left to the browser either, which would press the button.
    expect(fireEvent.keyDown(PLACES[place](), { key: "Enter", ...init })).toBe(
      false,
    );
    expect(outcome()).toBe("nothing");
  });

  it("does nothing on an Enter still held from before it opened", () => {
    render(<TileQuestion />);
    openQuestion();
    fireEvent.keyDown(checkbox(), { key: "Enter", repeat: true });
    expect(outcome()).toBe("nothing");
  });
});

describe("<RevertOnEditDialog /> queued-messages note", () => {
  afterEach(() => {
    cleanup();
  });

  it("names parked queue items so the edit doesn't silently carry them", () => {
    render(
      <RevertOnEditDialog
        revertArtifacts
        onRevertArtifactsChange={() => undefined}
        open
        onOpenChange={onOpenChange}
        onRevert={onRevert}
        onDontRevert={onDontRevert}
        artifactCount={0}
        queuedCount={2}
      />,
    );
    expect(screen.getByRole("dialog").textContent).toMatch(
      /2 queued messages stay queued and will send after the edited message when the queue next runs/i,
    );
  });

  it("uses singular wording for a single parked item", () => {
    render(
      <RevertOnEditDialog
        revertArtifacts
        onRevertArtifactsChange={() => undefined}
        open
        onOpenChange={onOpenChange}
        onRevert={onRevert}
        onDontRevert={onDontRevert}
        artifactCount={0}
        queuedCount={1}
      />,
    );
    expect(screen.getByRole("dialog").textContent).toMatch(
      /1 queued message stays queued and will send after the edited message when the queue next runs/i,
    );
  });

  it("omits the note when the queue is empty", () => {
    render(renderDialog(true));
    const body = expectScrollableDialogLayout(
      screen.getByTestId("revert-on-edit-dialog"),
    );
    expectFocusRingInset(body, ["-m-1", "px-6", "py-5"]);
    expect(screen.getByRole("dialog").textContent).not.toMatch(
      /queued message/i,
    );
  });
});

/**
 * A windowed transcript whose history below the edit point is not hydrated
 * cannot count the artifacts in scope. The opt-out still has to appear: it
 * defaults to CHECKED, so hiding it would revert artifacts with nothing on
 * screen saying so - and the host reverts the true scope regardless of what
 * this side could see.
 */
describe("<RevertOnEditDialog /> uncountable artifact scope", () => {
  afterEach(() => {
    cleanup();
  });

  it("still offers the opt-out when the count is unknown", () => {
    render(
      <RevertOnEditDialog
        revertArtifacts
        onRevertArtifactsChange={() => undefined}
        open
        onOpenChange={onOpenChange}
        onRevert={onRevert}
        onDontRevert={onDontRevert}
        artifactCount={null}
        queuedCount={0}
      />,
    );
    const checkbox = screen.getByRole("checkbox", { name: /also undo/i });
    expect(checkbox.getAttribute("aria-checked")).toBe("true");
  });

  it("states no number rather than an under-count", () => {
    render(
      <RevertOnEditDialog
        revertArtifacts
        onRevertArtifactsChange={() => undefined}
        open
        onOpenChange={onOpenChange}
        onRevert={onRevert}
        onDontRevert={onDontRevert}
        artifactCount={null}
        queuedCount={0}
      />,
    );
    const label = screen.getByRole("dialog").textContent;
    expect(label).toMatch(/also undo artifacts changed since this message/i);
    // A digit here would be a measurement the client is not in a position to
    // make - the failure this whole three-state exists to prevent.
    expect(label).not.toMatch(/also undo \d+ artifact/i);
  });
});
