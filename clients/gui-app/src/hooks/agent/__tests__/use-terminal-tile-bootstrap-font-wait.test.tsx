import { Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

vi.mock("@/components/epic-canvas/renderers/terminal-tile-xterm", () => ({
  default: () => <div data-testid="xterm-host" />,
}));

interface FontLoad {
  readonly load: (font: string, text: string) => Promise<FontFace[]>;
  readonly resolve: () => void;
  readonly reject: () => void;
}

function stubFontLoad(): FontLoad {
  let resolve = (): void => undefined;
  let reject = (): void => undefined;
  const settled = new Promise<FontFace[]>((onResolve, onReject) => {
    resolve = () => onResolve([]);
    reject = () => onReject(new Error("font failed"));
  });
  const load = vi.fn((_font: string, _text: string) => settled);
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { load },
  });
  return { load, resolve, reject };
}

async function renderHost(): Promise<void> {
  // A fresh `lazy` per case: it remembers the module it resolved.
  vi.resetModules();
  const { TerminalXtermHost } =
    await import("@/hooks/agent/use-terminal-tile-bootstrap");
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <TerminalXtermHost
          sessionId="session-1"
          hostId={null}
          tileKind="terminal"
          instanceId="instance-1"
          effectiveCols={80}
          effectiveRows={24}
          onUserInput={() => undefined}
          onContainerResize={() => undefined}
          onWriterReady={() => undefined}
          shouldFocusOnActivePane={false}
          registerImperativeFocus={false}
          keepAlive={false}
          findTargetId={null}
          chrome="padded"
          onTerminalReady={null}
        />
      </Suspense>,
    );
    await vi.dynamicImportSettled();
  });
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, "fonts");
});

describe("TerminalXtermHost and the bundled code font", () => {
  it("mounts no terminal until the font load settles", async () => {
    const fonts = stubFontLoad();
    await renderHost();

    expect(fonts.load).toHaveBeenCalledWith(
      expect.stringContaining("Geist Mono"),
      expect.any(String),
    );
    expect(screen.queryByTestId("xterm-host")).toBeNull();

    act(() => fonts.resolve());
    expect(await screen.findByTestId("xterm-host")).not.toBeNull();
  });

  it("still mounts the terminal when the font fails to load", async () => {
    const fonts = stubFontLoad();
    await renderHost();

    act(() => fonts.reject());

    expect(await screen.findByTestId("xterm-host")).not.toBeNull();
  });
});
