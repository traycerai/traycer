import { useEffect, useReducer, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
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
  screen.getByRole("checkbox", { name: /also revert/i });

describe("<RevertOnEditDialog /> as the chat tile holds it", () => {
  afterEach(() => {
    cleanup();
    onRevert.mockClear();
    onOpenChange.mockClear();
  });

  it("checks 'Also revert artifacts' again each time the question opens", () => {
    render(<TileQuestion />);
    openQuestion();
    expect(checkbox().getAttribute("aria-checked")).toBe("true");

    fireEvent.click(checkbox());
    expect(checkbox().getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
    expect(screen.queryByRole("dialog")).toBeNull();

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

  it("keeps only the visible warning through the exit animation", async () => {
    const pending = Promise.withResolvers<{ changes: [] }>();
    const read = vi
      .fn()
      .mockResolvedValueOnce({
        changes: [{ filePath: "notes/draft.md", artifact: null }],
      })
      .mockReturnValue(pending.promise);
    const question = (open: boolean, artifacts: boolean) => (
      <RevertOnEditDialog
        open={open}
        onOpenChange={onOpenChange}
        revertArtifacts={artifacts}
        onRevertArtifactsChange={vi.fn()}
        onRevert={onRevert}
        onDontRevert={onDontRevert}
        artifactCount={1}
        queuedCount={0}
        targetMessageId="earlier"
        previewUndo={read}
      />
    );
    const view = render(question(true, true));
    await screen.findByText("notes/draft.md");
    animation = "exit";
    view.rerender(question(false, true));
    expect(screen.getByText("notes/draft.md")).toBeDefined();
    endExit();

    animation = "enter";
    view.rerender(question(true, false));
    expect(screen.queryByText("notes/draft.md")).toBeNull();
    animation = "exit";
    view.rerender(question(false, false));
    expect(screen.getByTestId("revert-on-edit-dialog")).toBeDefined();
    expect(screen.queryByText("notes/draft.md")).toBeNull();
    endExit();
  });

  it("still confirms with Enter while it is open", () => {
    render(<TileQuestion />);
    openQuestion();
    fireEvent.keyDown(screen.getByTestId("revert-on-edit-dialog"), {
      key: "Enter",
    });
    expect(onRevert).toHaveBeenCalledWith(true);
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
    const checkbox = screen.getByRole("checkbox", { name: /also revert/i });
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
    expect(label).toMatch(/also revert artifacts changed since this message/i);
    // A digit here would be a measurement the client is not in a position to
    // make - the failure this whole three-state exists to prevent.
    expect(label).not.toMatch(/also revert \d+ artifact/i);
  });
});

afterEach(cleanup);
it("checks the edited message again on Enter and cancels without sending", async () => {
  vi.clearAllMocks();
  const read = vi
    .fn()
    .mockResolvedValueOnce({ changes: [] })
    .mockResolvedValue({
      changes: [{ filePath: "notes/draft.md", artifact: null }],
    });
  await act(async () => {
    render(
      <RevertOnEditDialog
        open
        onOpenChange={onOpenChange}
        revertArtifacts
        onRevertArtifactsChange={vi.fn()}
        onRevert={onRevert}
        onDontRevert={onDontRevert}
        artifactCount={0}
        queuedCount={0}
        targetMessageId="earlier"
        previewUndo={read}
      />,
    );
    await Promise.resolve();
  });
  expect(read).toHaveBeenCalledWith({
    fromMessageId: "earlier",
    checkpointId: null,
    filePaths: null,
    revertArtifacts: true,
  });
  await act(async () => {
    fireEvent.keyDown(screen.getByTestId("revert-on-edit-dialog"), {
      key: "Enter",
    });
    await Promise.resolve();
  });
  expect(screen.getByText("notes/draft.md")).toBeDefined();
  expect(onRevert).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Cancel"));
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(onDontRevert).not.toHaveBeenCalled();
});

it.each([true, false])(
  "remembers early Enter unless a warning appears (%s)",
  async (changed) => {
    vi.clearAllMocks();
    const check = Promise.withResolvers<{
      changes: { filePath: string; artifact: null }[];
    }>();
    const opening = Promise.withResolvers<{ changes: [] }>();
    const read = vi
      .fn()
      .mockReturnValueOnce(opening.promise)
      .mockReturnValue(check.promise);
    render(
      <RevertOnEditDialog
        open
        onOpenChange={onOpenChange}
        revertArtifacts
        onRevertArtifactsChange={vi.fn()}
        onRevert={onRevert}
        onDontRevert={onDontRevert}
        artifactCount={0}
        queuedCount={0}
        targetMessageId="earlier"
        previewUndo={read}
      />,
    );
    const press = () =>
      fireEvent.keyDown(screen.getByTestId("revert-on-edit-dialog"), {
        key: "Enter",
      });
    press();
    expect(onRevert).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => {
      check.resolve({
        changes: changed
          ? [{ filePath: "notes/draft.md", artifact: null }]
          : [],
      });
      await check.promise;
    });
    // The opening answer was already on its way when Enter was pressed.
    await act(async () => {
      opening.resolve({ changes: [] });
      await opening.promise;
    });
    if (changed) {
      expect(screen.getByText("notes/draft.md")).toBeDefined();
      expect(onRevert).not.toHaveBeenCalled();
      await act(async () => {
        await Promise.resolve();
        press();
      });
    }
    expect(onRevert).toHaveBeenCalledExactlyOnceWith(true);
  },
);
