import "../../../../../../__tests__/test-browser-apis";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { RefObject } from "react";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { setNativeClipboardTextRead } from "@/lib/native-clipboard";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { TerminalTouchMenu } from "../terminal-touch-menu";
import type { TerminalTouchTarget } from "../terminal-touch-selection";

vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast: vi.fn(),
}));

interface FakeTerm {
  readonly termRef: RefObject<TerminalTouchTarget | null>;
  readonly paste: Mock<TerminalTouchTarget["paste"]>;
}

function fakeTerm(): FakeTerm {
  const paste = vi.fn<TerminalTouchTarget["paste"]>();
  const target: TerminalTouchTarget = {
    element: undefined,
    cols: 80,
    rows: 24,
    options: { wordSeparator: " " },
    buffer: { active: { viewportY: 0, getLine: () => undefined } },
    select: () => undefined,
    selectAll: () => undefined,
    paste,
    focus: () => undefined,
  };
  return { termRef: { current: target }, paste };
}

/** The menu as a long press opens it, over a blank cell with nothing selected. */
function openMenu(term: FakeTerm): void {
  render(
    <TerminalTouchMenu
      state={{
        left: 10,
        top: 10,
        word: null,
        selectionText: null,
        restoreFocus: false,
      }}
      termRef={term.termRef}
      onClose={() => undefined}
    />,
  );
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "clipboard");
  vi.restoreAllMocks();
  vi.mocked(reportableErrorToast).mockClear();
});

// The native read, once installed, stays for the file's tests: the row that
// installs one is last.
describe("TerminalTouchMenu Paste", () => {
  it("tells the person the clipboard could not be read when the web read refuses and no native read is installed", async () => {
    const term = fakeTerm();
    const readText = vi.fn(() => Promise.reject(new Error("refused")));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText },
    });
    let signalTold: () => void = () => {};
    const told = new Promise<void>((resolve) => {
      signalTold = resolve;
    });
    vi.mocked(reportableErrorToast).mockImplementation(() => {
      signalTold();
      return 1;
    });
    openMenu(term);

    fireEvent.click(screen.getByTestId("terminal-touch-menu-paste"));
    await told;

    expect(reportableErrorToast).toHaveBeenCalledWith(
      "Couldn't read the clipboard.",
      undefined,
      expect.objectContaining({ title: "Could not paste" }),
    );
    expect(term.paste).not.toHaveBeenCalled();
  });

  it("pastes the text the native read returns into the terminal and never reads the web clipboard", async () => {
    const term = fakeTerm();
    const nativeRead = vi.fn(() => Promise.resolve("from the app"));
    setNativeClipboardTextRead(nativeRead);
    const webRead = vi.fn(() => Promise.resolve("from the web"));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText: webRead },
    });
    let signalPasted: () => void = () => {};
    const pasted = new Promise<void>((resolve) => {
      signalPasted = resolve;
    });
    term.paste.mockImplementation(() => signalPasted());
    openMenu(term);

    fireEvent.click(screen.getByTestId("terminal-touch-menu-paste"));
    await pasted;

    expect(term.paste).toHaveBeenCalledExactlyOnceWith("from the app");
    expect(nativeRead).toHaveBeenCalledTimes(1);
    expect(webRead).not.toHaveBeenCalled();
  });
});
