import { useEffect, useReducer, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
      shown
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
 * the tile's own UI state, shown only while `shown` (the Detailed view).
 */
function TileQuestion(props: { readonly shown: boolean }): ReactNode {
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
      shown={props.shown}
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
    render(<TileQuestion shown />);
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

  it("is not in the document while not shown, so no key confirms or dismisses it, and comes back with the person's choice", () => {
    const { rerender } = render(<TileQuestion shown />);
    openQuestion();
    fireEvent.click(checkbox());

    rerender(<TileQuestion shown={false} />);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector('[data-slot="dialog-overlay"]')).toBeNull();
    expect(
      document.querySelector('[data-testid="revert-on-edit-dialog"]'),
    ).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Enter",
    });
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    expect(onRevert).not.toHaveBeenCalled();

    rerender(<TileQuestion shown />);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(checkbox().getAttribute("aria-checked")).toBe("false");
    fireEvent.keyDown(screen.getByTestId("revert-on-edit-dialog"), {
      key: "Enter",
    });
    expect(onRevert).toHaveBeenCalledWith(false);
  });
});

describe("<RevertOnEditDialog /> queued-messages note", () => {
  afterEach(() => {
    cleanup();
  });

  it("names parked queue items so the edit doesn't silently carry them", () => {
    render(
      <RevertOnEditDialog
        shown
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
        shown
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
        shown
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
        shown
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
