/**
 * Presses in a chat that is drawn while its host still asks whether the reader
 * may open it, on real menus and popovers.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { CHECKING_ACCESS_COPY } from "@/stores/chats/chat-access-wait";
import { HeldPresses } from "../held-presses";

const did = vi.fn<(what: string) => void>();

const refusedListeners = new Set<() => void>();
function onRefused(listener: () => void): () => void {
  refusedListeners.add(listener);
  return () => refusedListeners.delete(listener);
}
/** The host was refused the chat. The tile is drawn with that later. */
function refuse(): void {
  act(() => refusedListeners.forEach((listener) => listener()));
}

function chat(access: "asks" | "questioned" | "opened" | "refused") {
  return (
    <HeldPresses
      asksAccess={access === "asks" || access === "questioned"}
      isRefused={access === "questioned"}
      onRefused={onRefused}
      opened={access === "opened"}
    >
      <button type="button" onClick={() => did("fork")}>
        Fork
      </button>
      <button type="button" onClick={() => did("edit")}>
        Edit
      </button>
      <button type="button" data-before-access="" onClick={() => did("copy")}>
        Copy
      </button>
      <button type="button" aria-expanded={false} onClick={() => did("unfold")}>
        Show more
      </button>
      <button type="button" aria-disabled onClick={() => did("ask why")}>
        Send
      </button>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger>Permissions</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onSelect={() => did("full access")}>
            Full access
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Popover>
        <PopoverTrigger>Model</PopoverTrigger>
        <PopoverContent>Models</PopoverContent>
      </Popover>
      <div data-composer-editor="">
        <textarea aria-label="Message" />
      </div>
    </HeldPresses>
  );
}

/** A whole press, as a browser sends it. */
function press(name: string, pointerType: "mouse" | "touch"): void {
  const control = screen.getByRole("button", { name });
  fireEvent.pointerDown(control, { button: 0, pointerType });
  const takesFocus = fireEvent.mouseDown(control);
  if (takesFocus) act(() => control.focus());
  fireEvent.pointerUp(control, { button: 0, pointerType });
  fireEvent.mouseUp(control);
  fireEvent.click(control, { detail: 1 });
}

function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

const isHeld = (name: string): boolean =>
  screen.getByRole("button", { name }).hasAttribute("data-press-held");

beforeEach(() => {
  vi.useFakeTimers();
  did.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a press before the host has answered", () => {
  it("is carried out once, as the host says yes, and looks pressed until then", () => {
    const { rerender } = render(chat("asks"));
    press("Fork", "mouse");
    expect(did).not.toHaveBeenCalled();
    expect(isHeld("Fork")).toBe(true);

    rerender(chat("opened"));
    expect(did.mock.calls).toEqual([["fork"]]);
    expect(isHeld("Fork")).toBe(false);

    press("Edit", "mouse");
    expect(did.mock.calls).toEqual([["fork"], ["edit"]]);
  });

  it.each(["mouse", "touch"] as const)(
    "opens a menu and a popover then: %s",
    (pointerType) => {
      const { rerender } = render(chat("asks"));
      press("Permissions", pointerType);
      expect(screen.queryByRole("menu")).toBeNull();
      rerender(chat("opened"));
      fireEvent.click(screen.getByRole("menuitem", { name: "Full access" }));
      expect(did.mock.calls).toEqual([["full access"]]);
      cleanup();

      const again = render(chat("asks"));
      press("Model", pointerType);
      expect(screen.queryByText("Models")).toBeNull();
      again.rerender(chat("opened"));
      expect(screen.getByText("Models")).not.toBeNull();
    },
  );

  it.each([
    { key: "Enter", name: "Fork", gives: "fork" },
    { key: " ", name: "Fork", gives: "fork" },
  ])("is held as well when a key makes it: $key", ({ key, name, gives }) => {
    const { rerender } = render(chat("asks"));
    // The browser clicks a button whose key press nothing refused.
    expect(
      fireEvent.keyDown(screen.getByRole("button", { name }), { key }),
    ).toBe(false);
    expect(isHeld(name)).toBe(true);
    rerender(chat("opened"));
    expect(did.mock.calls).toEqual([[gives]]);
  });

  it("opens a menu by its arrow key", () => {
    const { rerender } = render(chat("asks"));
    fireEvent.keyDown(screen.getByRole("button", { name: "Permissions" }), {
      key: "ArrowDown",
    });
    expect(screen.queryByRole("menu")).toBeNull();
    rerender(chat("opened"));
    expect(screen.getByRole("menu")).not.toBeNull();
  });

  it("gives way to a later one", () => {
    const { rerender } = render(chat("asks"));
    press("Fork", "mouse");
    press("Edit", "mouse");
    expect([isHeld("Fork"), isHeld("Edit")]).toEqual([false, true]);
    rerender(chat("opened"));
    expect(did.mock.calls).toEqual([["edit"]]);
  });

  it("is dropped at a refusal, and does not come back with the chat", () => {
    const { rerender } = render(chat("asks"));
    press("Fork", "mouse");
    rerender(chat("refused"));
    rerender(chat("asks"));
    expect(isHeld("Fork")).toBe(false);
    rerender(chat("opened"));
    expect(did).not.toHaveBeenCalled();
  });

  it("is dropped once the host was refused the chat, and none is held while it asks why", () => {
    const { rerender } = render(chat("asks"));
    press("Fork", "mouse");
    refuse();
    expect(isHeld("Fork")).toBe(false);
    rerender(chat("questioned"));
    press("Edit", "mouse");
    fireEvent.keyDown(screen.getByRole("button", { name: "Edit" }), {
      key: "Enter",
    });
    expect(isHeld("Edit")).toBe(false);
    advance(2_000);
    expect(screen.queryByRole("status")).toBeNull();

    rerender(chat("opened"));
    expect(did).not.toHaveBeenCalled();
  });

  it("is dropped when the person goes on writing, and leaves them the focus", () => {
    const { rerender } = render(chat("asks"));
    const message = screen.getByRole("textbox", { name: "Message" });
    act(() => message.focus());
    press("Fork", "mouse");
    expect(document.activeElement).toBe(message);
    fireEvent.keyDown(message, { key: "Shift" });
    expect(isHeld("Fork")).toBe(true);
    fireEvent.keyDown(message, { key: "a" });
    expect(isHeld("Fork")).toBe(false);
    rerender(chat("opened"));
    expect(did).not.toHaveBeenCalled();
  });

  it("says what it waits for once the wait is long, and only on the pressed control", () => {
    const { rerender } = render(chat("asks"));
    press("Fork", "mouse");
    advance(900);
    expect(screen.queryByRole("status")).toBeNull();
    advance(200);
    expect(screen.getByRole("status").textContent).toBe(CHECKING_ACCESS_COPY);

    rerender(chat("opened"));
    expect(screen.queryByRole("status")).toBeNull();
    expect(did.mock.calls).toEqual([["fork"]]);
  });

  it("says nothing while nothing is pressed", () => {
    render(chat("asks"));
    advance(5_000);
    expect(screen.queryByRole("status")).toBeNull();
  });
});

it("leaves at once to work what only reads the chat, or says why it is off", () => {
  render(chat("asks"));
  for (const name of ["Copy", "Show more", "Send"]) press(name, "mouse");
  expect(did.mock.calls).toEqual([["copy"], ["unfold"], ["ask why"]]);
});
