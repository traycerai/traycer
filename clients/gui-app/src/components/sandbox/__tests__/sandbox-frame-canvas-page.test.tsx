import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { CanvasMovingLayer } from "@/components/canvas-artifact/canvas-moving-layer";
import { CanvasPageMenu } from "@/components/canvas-artifact/canvas-pages";
import { SandboxFrame } from "@/components/sandbox/sandbox-frame";
import { setCanvasPageOpener, type CanvasPage } from "@/lib/canvas-page";
import type { SandboxAppRequestHandler } from "@/lib/sandbox/bridge-host";

vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));

const PROXY_READY = {
  jsonrpc: "2.0",
  method: "ui/notifications/sandbox-proxy-ready",
  params: {},
};

const RESOURCE_READY = z.object({
  method: z.literal("ui/notifications/sandbox-resource-ready"),
  params: z.object({
    bootstrap: z.object({
      forwardedShortcuts: z.array(
        z.object({
          code: z.string(),
          ctrl: z.boolean(),
          meta: z.boolean(),
          alt: z.boolean(),
          shift: z.boolean(),
        }),
      ),
    }),
  }),
});

function sandboxFrame(appRequests: SandboxAppRequestHandler | null) {
  return (
    <SandboxFrame
      source={{ kind: "html", html: "<p>page</p>" }}
      kind={appRequests === null ? "page" : "app"}
      title="Page"
      appName={null}
      networkPolicy="open"
      appCsp={null}
      permissions={[]}
      appRequests={appRequests}
      className=""
      height={null}
      onSize={() => undefined}
      onStatus={() => undefined}
      onRequestTeardown={() => undefined}
      displayMode="inline"
      pageNavigation={null}
      onBridge={null}
      ref={null}
    />
  );
}

/**
 * A `SandboxFrame` drawn in a canvas page: a window of its own, with its own
 * objects, outside the app's body.
 */
function renderInPage(appRequests: SandboxAppRequestHandler | null) {
  const host = document.createElement("iframe");
  document.documentElement.append(host);
  const view = host.contentDocument?.defaultView;
  if (view === null || view === undefined) throw new Error("no page window");
  const postThroughPage = vi.fn<CanvasPage["postToFrame"]>();
  setCanvasPageOpener(() => ({
    document: view.document,
    postToFrame: postThroughPage,
    setTouchAreas: () => undefined,
    setSharpness: () => undefined,
    close: () => undefined,
  }));

  const { container } = render(
    <CanvasMovingLayer
      className=""
      style={{}}
      zoom={1}
      onDrawnInCanvasPage={() => undefined}
    >
      {sandboxFrame(appRequests)}
    </CanvasMovingLayer>,
  );
  const hole = container.firstElementChild;
  const element = view.document.querySelector("iframe");
  const frame = element?.contentWindow;
  if (hole === null || element === null || !frame)
    throw new Error("no frame in the page");

  /** The same data made of the page's own objects, as it arrives there. */
  const inPage = (value: object): object => {
    const copy: unknown = view.JSON.parse(JSON.stringify(value));
    if (typeof copy !== "object" || copy === null) throw new Error("no copy");
    return copy;
  };
  const fromFrame = (data: object): void => {
    act(() => {
      view.dispatchEvent(
        new view.MessageEvent("message", { data, source: frame }),
      );
    });
  };
  return { view, hole, element, frame, postThroughPage, inPage, fromFrame };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.runAllTimers();
  setCanvasPageOpener(null);
  document.body.replaceChildren();
  document.documentElement.querySelector(":scope > iframe")?.remove();
  vi.useRealTimers();
});

describe("<SandboxFrame /> in a canvas page", () => {
  it("hears its frame in that page's window and answers it through the page", () => {
    const page = renderInPage(null);
    const data = page.inPage(PROXY_READY);
    expect(Object.getPrototypeOf(data)).not.toBe(Object.prototype);

    page.fromFrame(data);

    expect(page.postThroughPage).toHaveBeenCalledWith(
      page.frame,
      expect.objectContaining({
        method: "ui/notifications/sandbox-resource-ready",
      }),
    );
  });

  it("hands the app's handler a request made of the app's own objects", () => {
    const appRequests = vi.fn<SandboxAppRequestHandler>(() =>
      Promise.resolve({}),
    );
    const page = renderInPage(appRequests);
    page.fromFrame(page.inPage(PROXY_READY));

    page.fromFrame(
      page.inPage({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "read", arguments: { paths: ["a"] } },
      }),
    );

    expect(appRequests).toHaveBeenCalledWith("tools/call", {
      name: "read",
      arguments: { paths: ["a"] },
    });
    expect(Object.getPrototypeOf(appRequests.mock.calls[0][1])).toBe(
      Object.prototype,
    );
  });

  it.each([
    { what: "an ArrayBuffer", make: () => new ArrayBuffer(8) },
    { what: "a Map", make: () => new Map() },
    { what: "a port", make: () => new MessageChannel().port1 },
  ])("refuses a request carrying $what as not JSON", ({ make }) => {
    const appRequests = vi.fn<SandboxAppRequestHandler>(() =>
      Promise.resolve({}),
    );
    const page = renderInPage(appRequests);
    page.fromFrame(page.inPage(PROXY_READY));

    page.fromFrame(
      Object.assign(
        page.inPage({ jsonrpc: "2.0", id: 7, method: "tools/call" }),
        { params: make() },
      ),
    );

    expect(page.postThroughPage.mock.lastCall?.[1]).toMatchObject({
      id: 7,
      error: { message: "Message is not JSON" },
    });
    expect(appRequests).not.toHaveBeenCalled();
  });

  it.each([
    { focus: "has the focus", focused: true, replays: 1 },
    { focus: "has lost the focus", focused: false, replays: 0 },
  ])(
    "presses a board's forwarded shortcut only while its page $focus",
    ({ focused, replays }) => {
      const page = renderInPage(null);
      page.fromFrame(page.inPage(PROXY_READY));
      const [chord] = RESOURCE_READY.parse(
        page.postThroughPage.mock.calls[0][1],
      ).params.bootstrap.forwardedShortcuts;
      const heard = vi.fn<(event: KeyboardEvent) => void>();
      window.addEventListener("keydown", heard, true);
      // The frame stays its page's active element either way.
      page.element.focus();
      page.view.document.hasFocus = () => focused;

      page.fromFrame(
        page.inPage({
          jsonrpc: "2.0",
          method: "traycer/notifications/shortcut",
          params: { key: "x", ...chord },
        }),
      );
      window.removeEventListener("keydown", heard, true);

      expect(page.view.document.activeElement).toBe(page.element);
      expect(heard).toHaveBeenCalledTimes(replays);
      for (const [event] of heard.mock.calls) {
        expect(event.code).toBe(chord.code);
        expect(event.target).toBe(page.hole);
      }
    },
  );

  it("closes the Pages list on a press into a board, and again on the next", async () => {
    const page = renderInPage(null);
    render(
      <CanvasPageMenu
        pages={[{ id: "page-1", name: "Flow", pos: "a0" }]}
        viewOnly
        page="page-1"
        boards={[]}
        onSelect={() => undefined}
        onRename={() => undefined}
        onAdd={() => undefined}
        onRemove={() => undefined}
        onCenterBoard={() => undefined}
        onMoveBoard={() => undefined}
      />,
    );
    // A browser announces a press into a frame only when it moves the focus
    // there; jsdom moves it without the event.
    const pressBoard = (): void => {
      if (page.view.document.activeElement === page.element) return;
      act(() => {
        page.element.focus();
        page.element.dispatchEvent(new page.view.FocusEvent("focus"));
      });
    };

    for (let press = 0; press < 2; press += 1) {
      fireEvent.click(screen.getByRole("button", { name: "Pages" }));
      await act(() => vi.advanceTimersByTimeAsync(20));
      expect(screen.queryByRole("list", { name: "Canvas pages" })).not.toBe(
        null,
      );

      pressBoard();
      await act(() => vi.advanceTimersByTimeAsync(20));
      expect(screen.queryByRole("list", { name: "Canvas pages" })).toBe(null);

      // What the shell does when the app's page takes the focus back: the
      // canvas page lets go of the board.
      page.element.blur();
    }
  });

  it("counts focus moving into its frame as a press at the hole", () => {
    const page = renderInPage(null);
    const heard: string[] = [];
    for (const type of ["pointerdown", "pointerup", "click"])
      page.hole.addEventListener(type, (event) => heard.push(event.type));

    // jsdom moves focus into a frame without sending the event a browser does.
    act(() => {
      page.element.dispatchEvent(new page.view.FocusEvent("focus"));
    });

    expect(heard).toEqual(["pointerdown", "pointerup", "click"]);
  });
});

describe("<SandboxFrame /> in the app's own page", () => {
  it("replays a shortcut that arrives after the window lost the focus", () => {
    render(sandboxFrame(null));
    const element = document.querySelector("iframe");
    const frame = element?.contentWindow;
    if (!element || !frame) throw new Error("no frame");
    const posted = vi.spyOn(frame, "postMessage");
    const fromFrame = (data: object): void => {
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", { data, source: frame }),
        );
      });
    };
    fromFrame(PROXY_READY);
    const [chord] = RESOURCE_READY.parse(posted.mock.calls[0][0]).params
      .bootstrap.forwardedShortcuts;
    const heard = vi.fn<(event: KeyboardEvent) => void>();
    window.addEventListener("keydown", heard, true);
    element.focus();
    // The page pressed it while focused; the window has lost it since.
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);

    fromFrame({
      jsonrpc: "2.0",
      method: "traycer/notifications/shortcut",
      params: { key: "x", ...chord },
    });
    window.removeEventListener("keydown", heard, true);
    focus.mockRestore();

    expect(document.activeElement).toBe(element);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard.mock.calls[0][0].code).toBe(chord.code);
    expect(heard.mock.calls[0][0].target).toBe(element);
  });
});
