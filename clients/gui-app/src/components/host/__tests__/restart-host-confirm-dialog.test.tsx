import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RestartHostConfirmDialog,
  type RestartHostAnswer,
} from "@/components/host/restart-host-confirm-dialog";
import { PaneSurfaceActivityContext } from "@/components/epic-tabs/pane-visibility-context";

/**
 * `HostRestartSessions` pulls in `useFocusModel`, the terminal registry and
 * the epic canvas store - none of which this suite is about. Its stand-in
 * draws nothing, as the real list does with no session known, so where the
 * focus starts is the dialog's own doing. The navigation cases ask it for a
 * link wired to `onNavigate`, the path a real session link's navigation takes.
 */
const sessionList = vi.hoisted(() => ({ link: false }));
vi.mock("@/components/host/host-restart-sessions", () => ({
  HostRestartSessions: (props: { readonly onNavigate: () => void }) =>
    sessionList.link ? (
      <button type="button" onClick={props.onNavigate}>
        Fake session link
      </button>
    ) : null,
}));

afterEach(() => {
  cleanup();
  sessionList.link = false;
});

/**
 * Mirrors the harness in `confirm-destructive-dialog.test.tsx`: a plain
 * button outside the dialog's root owns `open`, since no real caller renders
 * a `DialogTrigger`.
 */
function Harness(): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <RestartHostConfirmDialog
        hostId="host-a"
        open={open}
        answer={null}
        isPending={false}
        onOpenChange={setOpen}
        onConfirm={() => {
          setOpen(false);
        }}
      />
    </div>
  );
}

/**
 * Opens the dialog from `opener` and closes it via the fake session link's
 * navigation, then flushes Radix's deferred `onCloseAutoFocus` macrotask for
 * real (`setTimeout(..., 0)`) before returning.
 *
 * The flush is not optional here: the assertion this sets up for
 * (`document.activeElement === document.body`) is also the state BEFORE the
 * macrotask ever runs, so a `waitFor` wrapped around it would resolve on its
 * first synchronous check and could pass even if the deferred handler later
 * (wrongly) refocused the opener. Flushing first, then asserting
 * synchronously, is the only way to observe the settled state.
 */
async function closeViaNavigationAndFlush(opener: HTMLElement): Promise<void> {
  sessionList.link = true;
  opener.focus();
  fireEvent.click(opener);
  fireEvent.click(screen.getByRole("button", { name: "Fake session link" }));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("RestartHostConfirmDialog - navigation-close focus suppression", () => {
  it("a session link's navigation close does not restore focus to the opener", async () => {
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "Open" });
    await closeViaNavigationAndFlush(opener);

    expect(screen.queryByRole("dialog")).toBeNull();
    // Falsification: drop `navigationCloseRef` (or its `event.preventDefault()`
    // call) in `restart-host-confirm-dialog.tsx` - `ConfirmDestructiveDialog`'s
    // own `onCloseAutoFocus` would then run its default branch and refocus the
    // still-connected opener.
    expect(document.activeElement).toBe(document.body);
  });

  it("a Cancel close on the open immediately following a navigation close still restores focus to the opener", async () => {
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "Open" });
    // Flushed BEFORE reopening, not only before asserting: reopening while the
    // first close's macrotask is still pending would let it fire against the
    // freshly-reopened dialog's state instead of the one it belongs to.
    await closeViaNavigationAndFlush(opener);
    expect(document.activeElement).toBe(document.body);

    // Falsification: fail to reset `navigationCloseRef.current` to `false`
    // after consuming it - this reopen's Cancel would then also skip
    // restoring focus, showing the suppression was not actually one-shot.
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(screen.getByTestId("confirm-cancel"));
    // `waitFor` here (rather than an explicit flush) is fine: the assertion
    // is a state distinct from the pre-flush default (`opener`, not `body`),
    // so a passing `waitFor` genuinely observed the deferred handler run -
    // matches `confirm-destructive-dialog.test.tsx`'s convention for the same
    // positive assertion.
    await waitFor(() => {
      expect(document.activeElement).toBe(opener);
    });
  });

  it("an Escape close on the open immediately following a navigation close still restores focus to the opener", async () => {
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "Open" });
    await closeViaNavigationAndFlush(opener);
    expect(document.activeElement).toBe(document.body);

    opener.focus();
    fireEvent.click(opener);
    const dialog = screen.getByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => {
      expect(document.activeElement).toBe(opener);
    });
  });
});

interface Handlers {
  readonly onConfirm: () => void;
  readonly onForce: () => void;
  readonly onDontAsk: () => void;
  readonly onOpenChange: (open: boolean) => void;
}

function handlers(): Handlers {
  return {
    onConfirm: vi.fn(),
    onForce: vi.fn(),
    onDontAsk: vi.fn(),
    onOpenChange: vi.fn(),
  };
}

function busyAnswer(on: Handlers, isForcing: boolean): RestartHostAnswer {
  return {
    kind: "busy",
    message: "1 session is busy.",
    force: { isForcing, onForce: on.onForce },
  };
}

function dialogWith(on: Handlers, answer: RestartHostAnswer | null): ReactNode {
  return (
    <RestartHostConfirmDialog
      hostId="host-a"
      open
      answer={answer}
      isPending={false}
      onOpenChange={on.onOpenChange}
      onConfirm={on.onConfirm}
    />
  );
}

async function expectFocusOnCancel(): Promise<void> {
  await waitFor(() => {
    expect(document.activeElement).toBe(screen.getByTestId("confirm-cancel"));
  });
}

describe("RestartHostConfirmDialog - the answers", () => {
  it("draws no Force restart while idle, and one press confirms", () => {
    const on = handlers();
    render(dialogWith(on, null));

    expect(screen.queryByTestId("host-busy-force")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Restart host" }));

    expect(on.onConfirm).toHaveBeenCalledTimes(1);
  });

  it("keeps the window and the focus when the host answers busy, so Enter only asks again", async () => {
    const user = userEvent.setup();
    const on = handlers();
    const view = render(dialogWith(on, null));
    const dialog = screen.getByRole("dialog");
    const action = screen.getByTestId("confirm-action");
    action.focus();

    view.rerender(dialogWith(on, busyAnswer(on, false)));

    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(document.activeElement).toBe(action);
    expect(action.textContent).toBe("Try again");
    await user.keyboard("{Enter}");
    expect(on.onConfirm).toHaveBeenCalledTimes(1);
    expect(on.onForce).not.toHaveBeenCalled();
  });

  it("starts on Cancel when it opens busy, so one Enter only cancels", async () => {
    const user = userEvent.setup();
    const on = handlers();
    render(dialogWith(on, busyAnswer(on, false)));
    await expectFocusOnCancel();

    await user.keyboard("{Enter}");

    expect(on.onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
    expect(on.onForce).not.toHaveBeenCalled();
    expect(on.onConfirm).not.toHaveBeenCalled();
  });

  it("starts on Cancel again when a busy window is drawn a second time", async () => {
    const on = handlers();
    let paneFocused = true;
    const tree = (): ReactNode => (
      <PaneSurfaceActivityContext.Provider
        value={{ visible: true, focused: paneFocused }}
      >
        {dialogWith(on, busyAnswer(on, false))}
      </PaneSurfaceActivityContext.Provider>
    );
    const view = render(tree());
    await expectFocusOnCancel();

    paneFocused = false;
    view.rerender(tree());
    expect(screen.queryByRole("dialog")).toBeNull();
    paneFocused = true;
    view.rerender(tree());

    await expectFocusOnCancel();
  });

  it("forces on one pointer press", async () => {
    const user = userEvent.setup();
    const on = handlers();
    render(dialogWith(on, busyAnswer(on, false)));

    await user.click(screen.getByTestId("host-busy-force"));

    expect(on.onForce).toHaveBeenCalledTimes(1);
  });

  /** A busy window with the focus moved onto Force restart. */
  async function focusForce(on: Handlers): Promise<HTMLElement> {
    render(dialogWith(on, busyAnswer(on, false)));
    const force = screen.getByTestId("host-busy-force");
    await expectFocusOnCancel();
    act(() => force.focus());
    return force;
  }

  it("never forces and never arms on Enter, however many times", async () => {
    const user = userEvent.setup();
    const on = handlers();
    const force = await focusForce(on);

    await user.keyboard("{Enter}{Enter}{Enter}");

    expect(force.textContent).toBe("Force restart");
    expect(on.onForce).not.toHaveBeenCalled();
  });

  it("only arms on one Space, and forces once on the next", async () => {
    const user = userEvent.setup();
    const on = handlers();
    const force = await focusForce(on);

    await user.keyboard(" ");
    expect(force.textContent).toBe("Press again to force restart");
    expect(on.onForce).not.toHaveBeenCalled();

    await user.keyboard(" ");
    expect(on.onForce).toHaveBeenCalledTimes(1);
  });

  it("forces nothing on Enter after a Space armed it", async () => {
    const user = userEvent.setup();
    const on = handlers();
    const force = await focusForce(on);

    await user.keyboard(" {Enter}");

    expect(force.textContent).toBe("Press again to force restart");
    expect(on.onForce).not.toHaveBeenCalled();
  });

  it("disarms on blur, and ignores a held key", async () => {
    const user = userEvent.setup();
    const on = handlers();
    render(dialogWith(on, busyAnswer(on, false)));
    const force = screen.getByTestId("host-busy-force");
    await expectFocusOnCancel();
    act(() => force.focus());
    await user.keyboard(" ");

    // A prevented keydown is what stops the button's native click.
    expect(fireEvent.keyDown(force, { key: " ", repeat: true })).toBe(false);
    act(() => screen.getByTestId("confirm-cancel").focus());

    expect(force.textContent).toBe("Force restart");
    expect(on.onForce).not.toHaveBeenCalled();
  });

  it("draws Force restart as destructive and apart from the footer", () => {
    const on = handlers();
    render(dialogWith(on, busyAnswer(on, false)));
    const force = screen.getByTestId("host-busy-force");

    expect(force.getAttribute("data-variant")).toBe("destructive");
    const footer = screen.getByTestId("confirm-cancel").parentElement;
    expect(footer?.contains(screen.getByTestId("confirm-action"))).toBe(true);
    expect(footer?.contains(force)).toBe(false);
  });

  it("draws no Force restart where nothing here can force the busy host", () => {
    const on = handlers();
    render(
      dialogWith(on, {
        kind: "busy",
        message: "1 session is busy.",
        force: null,
      }),
    );

    expect(screen.queryByTestId("host-busy-force")).toBeNull();
    expect(screen.getByRole("dialog").textContent).toContain("Host is busy");
    expect(screen.getByRole("button", { name: "Try again" })).not.toBeNull();
  });

  it("offers no Force for a host that didn't answer, and goes back to the question with the focus on Cancel", async () => {
    const user = userEvent.setup();
    const on = handlers();
    const view = render(dialogWith(on, null));
    view.rerender(
      dialogWith(on, {
        kind: "unanswered",
        message: "No answer.",
        onDontAsk: on.onDontAsk,
      }),
    );
    expect(screen.getByRole("dialog").textContent).toContain(
      "Host didn't answer",
    );
    expect(screen.queryByTestId("host-busy-force")).toBeNull();

    await user.click(screen.getByTestId("host-restart-dont-ask"));
    expect(on.onDontAsk).toHaveBeenCalledTimes(1);
    view.rerender(dialogWith(on, null));

    expect(screen.getByRole("dialog").textContent).toContain("Restart host?");
    await expectFocusOnCancel();
  });

  it("while forcing, ignores Force and Try again and offers Close", () => {
    const on = handlers();
    render(dialogWith(on, busyAnswer(on, true)));

    fireEvent.click(screen.getByTestId("host-busy-force"), { detail: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(on.onForce).not.toHaveBeenCalled();
    expect(on.onConfirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(on.onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("asks nothing more on a late press once it was cancelled", () => {
    const computed = window.getComputedStyle.bind(window);
    let animation = "enter";
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (element, pseudo) => {
        const real = computed(element, pseudo);
        if (element.getAttribute("data-slot") !== "dialog-content") return real;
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
    const onConfirm = vi.fn();
    function Closing(): ReactNode {
      const [open, setOpen] = useState(true);
      return (
        <RestartHostConfirmDialog
          hostId="host-a"
          open={open}
          answer={null}
          isPending={false}
          onOpenChange={(next) => {
            animation = "exit";
            setOpen(next);
          }}
          onConfirm={onConfirm}
        />
      );
    }
    render(<Closing />);

    fireEvent.click(screen.getByTestId("confirm-cancel"));
    // Still in the document while its exit plays out.
    fireEvent.click(screen.getByRole("button", { name: "Restart host" }));

    expect(onConfirm).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
