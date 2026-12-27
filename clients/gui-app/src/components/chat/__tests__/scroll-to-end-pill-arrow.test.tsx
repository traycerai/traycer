import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ScrollToEndPillState } from "@/components/chat/chat-scroll-to-end-pill-state";
import { ScrollToEndPill } from "@/components/chat/scroll-to-end-pill";

afterEach(cleanup);

function renderArrow(state: ScrollToEndPillState) {
  const onClick = vi.fn();
  const result = render(
    <ScrollToEndPill
      state={state}
      onClick={onClick}
      bottomOffsetPx={84}
      variant="arrow"
    />,
  );
  return { ...result, onClick };
}

describe("ScrollToEndPill arrow variant", () => {
  it.each([
    [{ kind: "plain" }, "Jump to latest"],
    [{ kind: "streaming", workingVerb: "Noodling" }, "Jump to latest"],
    [{ kind: "new-reply" }, "New reply, jump to latest"],
    [{ kind: "new-activity" }, "New activity, jump to latest"],
  ] as const)("renders only the named arrow for %s", (state, name) => {
    renderArrow(state);
    const button = screen.getByRole("button", { name });
    expect(button.textContent).toBe("");
    expect(screen.getByTestId("scroll-to-end-pill-arrow")).toBeTruthy();
    expect(screen.queryByTestId("scroll-to-end-pill-spinner")).toBeNull();
    expect(screen.queryByTestId("scroll-to-end-pill-chevron")).toBeNull();
    expect(button.getAttribute("data-chat-scroll-pill-state")).toBe(state.kind);
    expect(
      Boolean(screen.queryByTestId("scroll-to-end-pill-new-reply-dot")),
    ).toBe(state.kind === "new-reply" || state.kind === "new-activity");
    expect(button.classList.contains("size-8")).toBe(true);
    expect(button.classList.contains("pointer-coarse:size-[44px]")).toBe(true);
    expect(
      Array.from(button.classList).some((className) =>
        className.startsWith("before:"),
      ),
    ).toBe(false);
  });

  it("keeps the hidden arrow out of interaction and omits its tooltip", () => {
    const { onClick } = renderArrow({ kind: "hidden" });
    const button = screen.getByRole<HTMLButtonElement>("button", {
      hidden: true,
    });
    expect(button.getAttribute("aria-label")).toBe("Jump to latest");
    expect(button.getAttribute("data-chat-scroll-pill-state")).toBe("hidden");
    expect(button.getAttribute("aria-hidden")).toBe("true");
    expect(button.tabIndex).toBe(-1);
    expect(button.classList.contains("opacity-0")).toBe(true);
    expect(button.classList.contains("pointer-events-none")).toBe(true);
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
    expect(screen.queryByText("Jump to latest")).toBeNull();
  });

  it("blurs before calling onClick once", () => {
    const { onClick } = renderArrow({ kind: "plain" });
    const button = screen.getByRole("button", { name: "Jump to latest" });
    button.focus();
    fireEvent.click(button);
    expect(document.activeElement).not.toBe(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("does not show its tooltip after programmatic non-visible focus", () => {
    renderArrow({ kind: "plain" });
    const button = screen.getByRole("button", { name: "Jump to latest" });
    button.focus();

    expect(button.matches(":focus-visible")).toBe(false);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it.each([
    [{ kind: "plain" }, "Jump to latest"],
    [{ kind: "new-reply" }, "New reply, jump to latest"],
    [{ kind: "new-activity" }, "New activity, jump to latest"],
  ] as const)("shows its tooltip on focus for %s", async (state, label) => {
    renderArrow(state);
    fireEvent.focus(screen.getByRole("button", { name: label }));
    expect((await screen.findByRole("tooltip")).textContent).toBe(label);
  });

  it("keeps the tooltip closed when the arrow hides and returns", async () => {
    const { onClick, rerender } = renderArrow({ kind: "plain" });
    const renderState = (state: ScrollToEndPillState): void => {
      rerender(
        <ScrollToEndPill
          state={state}
          onClick={onClick}
          bottomOffsetPx={84}
          variant="arrow"
        />,
      );
    };

    fireEvent.focus(screen.getByRole("button", { name: "Jump to latest" }));
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      "Jump to latest",
    );

    renderState({ kind: "hidden" });
    expect(screen.queryByRole("tooltip")).toBeNull();

    renderState({ kind: "new-reply" });
    await act(async () => {});
    expect(
      screen.queryByRole("tooltip", {
        name: "New reply, jump to latest",
      }),
    ).toBeNull();
  });
});
