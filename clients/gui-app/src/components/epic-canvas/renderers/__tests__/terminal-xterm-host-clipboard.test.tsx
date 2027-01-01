import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { TerminalXtermHost } from "@/components/epic-canvas/renderers/terminal-tile-xterm";
import {
  __disposeAllXtermHostsForTests,
  __getXtermHostEntryForTests,
} from "@/components/epic-canvas/renderers/xterm-host-registry";
import type { Terminal } from "@xterm/xterm";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";

const INSTANCE_ID = "clipboard-instance";

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    openExternalLink: vi.fn(() => Promise.resolve()),
  }),
}));

vi.mock("@/lib/terminal-theme", () => ({
  useTerminalTheme: () => ({}),
}));

// The only part of a 2D context xterm's DOM-renderer WidthCache touches.
type MeasuringContext = {
  font: string;
  measureText: (text: string) => { readonly width: number };
};

// The shared setup stubs `getContext` to null, which is enough for components
// that skip drawing when there is no context - but the WidthCache is built
// during `open()` and throws on a null context. This suite needs a REAL
// `Terminal`, opened, so it measures real cell widths; monospace-ish text
// measurement is all the cache asks for.
beforeAll(() => {
  const measuringContext: MeasuringContext = {
    font: "",
    measureText: (text: string) => ({ width: text.length * 8 }),
  };
  const getContext = (contextId: string): MeasuringContext | null =>
    contextId === "2d" ? measuringContext : null;
  // `defineProperty` rather than assignment: the real `getContext` is a set of
  // overloads returning full context types, so no narrower function is
  // assignable to it without an assertion the type rules here rightly forbid.
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: getContext,
  });
});

function renderHost(onUserInput: (data: string) => void): void {
  render(
    <TerminalXtermHost
      sessionId="clipboard-session"
      hostId="host-1"
      tileKind="terminal"
      instanceId={INSTANCE_ID}
      effectiveCols={40}
      effectiveRows={4}
      onUserInput={onUserInput}
      onContainerResize={vi.fn()}
      onWriterReady={vi.fn()}
      shouldFocusOnActivePane={false}
      registerImperativeFocus
      findTargetId={null}
      keepAlive={false}
      chrome="padded"
      onTerminalReady={null}
    />,
    { wrapper: WithTestQueryClient },
  );
}

async function mountedTerminal(
  onUserInput: (data: string) => void,
): Promise<Terminal> {
  renderHost(onUserInput);
  await waitFor(() => {
    expect(__getXtermHostEntryForTests(INSTANCE_ID)).not.toBeNull();
  });
  const entry = __getXtermHostEntryForTests(INSTANCE_ID);
  if (entry === null) throw new Error("xterm host engine was never created");
  return entry.term;
}

function write(term: Terminal, chunk: string): Promise<void> {
  return new Promise((resolve) => term.write(chunk, () => resolve()));
}

function lineText(term: Terminal, row: number): string {
  return term.buffer.active.getLine(row)?.translateToString(true) ?? "";
}

// OSC 52 is how a program copies to the clipboard, and also how it asks to read
// it. Real terminal and real add-on: a stand-in would pass either way.
describe("<TerminalXtermHost /> program clipboard access", () => {
  const readText = vi.fn(() => Promise.resolve("secret"));
  const writeText = vi.fn((_text: string) => Promise.resolve());

  beforeEach(() => {
    readText.mockClear();
    writeText.mockClear();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText, writeText },
    });
  });

  afterEach(() => {
    cleanup();
    __disposeAllXtermHostsForTests();
    Reflect.deleteProperty(navigator, "clipboard");
  });

  it("answers a read request with nothing and never reads the clipboard", async () => {
    const onUserInput = vi.fn();
    const term = await mountedTerminal(onUserInput);

    await write(term, "\x1b]52;c;?\x07");

    await waitFor(() => {
      expect(onUserInput.mock.calls).toEqual([["\x1b]52;c;\x07"]]);
    });
    expect(readText).not.toHaveBeenCalled();
  });

  it("copies what a program sends", async () => {
    const term = await mountedTerminal(vi.fn());

    await write(term, `\x1b]52;c;${btoa("hello")}\x07`);

    expect(writeText.mock.calls).toEqual([["hello"]]);
  });

  it("keeps printing after the clipboard refuses a copy", async () => {
    writeText.mockRejectedValueOnce(new Error("not allowed"));
    const term = await mountedTerminal(vi.fn());

    await write(term, `\x1b]52;c;${btoa("hello")}\x07after`);

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(lineText(term, 0)).toBe("after");
  });
});
