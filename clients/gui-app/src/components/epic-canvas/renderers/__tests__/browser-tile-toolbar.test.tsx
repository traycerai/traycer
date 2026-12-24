import "../../../../../__tests__/test-browser-apis";
import type { SyntheticEvent } from "react";
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BrowserTileToolbar,
  BrowserTileToolbarCompact,
} from "@/components/epic-canvas/renderers/browser-tile-toolbar";
import {
  PRIMARY_TILE_CHROME_CAPABILITIES,
  type TileChromeCapabilities,
  type TileController,
} from "@/components/epic-canvas/renderers/tile-controller";
import type { BrowserAnnotationSessionController } from "@/hooks/browser/use-browser-annotation-session";
import { TooltipProvider } from "@/components/ui/tooltip";
import { makeController as makeViewportController } from "@/components/browser-tile/__tests__/browser-viewport-fixture";
import { TapToDismissKeyboard } from "@/components/browser-tile/__tests__/tap-to-dismiss-keyboard";
import {
  boxAround,
  touchEndOn,
  touchStartOn,
} from "@/components/browser-tile/__tests__/touch-press";
import { setMobileApp } from "@/lib/mobile-app";

const openLink = vi.hoisted(() => vi.fn());

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => openLink,
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => ({}),
}));

const ANNOTATION: BrowserAnnotationSessionController = {
  isActive: false,
  canStart: true,
  zoomLocked: false,
  toggle: () => undefined,
};

const DISABLED_CAPABILITIES: TileChromeCapabilities = {
  navigate: false,
  back: false,
  forward: false,
  reload: false,
  stop: false,
  zoom: false,
  devtools: false,
  find: false,
  siteInfo: false,
  annotate: false,
};

function preventNavigate(
  event: SyntheticEvent<HTMLFormElement, SubmitEvent>,
): void {
  event.preventDefault();
}

function makeController(
  capabilities: TileChromeCapabilities,
  annotation: BrowserAnnotationSessionController | null,
): TileController {
  return {
    viewport: null,
    capabilities,
    profile: "primary",
    computerName: null,
    url: "https://example.com",
    addressValue: "https://example.com",
    selectAddressOnFocus: false,
    setAddressInput: () => undefined,
    focusAddress: () => undefined,
    canGoBack: true,
    canGoForward: true,
    zoomPercent: 100,
    disabled: false,
    zoomLocked: annotation?.zoomLocked === true,
    annotation,
    onNavigate: preventNavigate,
    onAddressChange: () => undefined,
    onAddressFocusChange: () => undefined,
    onAddressRevert: null,
    onBack: () => undefined,
    onForward: () => undefined,
    onReload: () => undefined,
    onStop: () => undefined,
    onZoomOut: () => undefined,
    onZoomIn: () => undefined,
    onResetZoom: () => undefined,
    onOpenDevTools: () => undefined,
    onClearSite: () => undefined,
  };
}

function renderToolbar(
  capabilities: TileChromeCapabilities,
  annotation: BrowserAnnotationSessionController | null,
): void {
  render(
    <TooltipProvider>
      <BrowserTileToolbar
        controller={makeController(capabilities, annotation)}
        pictureInPicture={null}
        loading={false}
      />
    </TooltipProvider>,
  );
}

const CHROME_QUERIES: ReadonlyArray<{
  readonly name: string;
  readonly role: "button" | "textbox";
}> = [
  { name: "Back", role: "button" },
  { name: "Forward", role: "button" },
  { name: "Reload", role: "button" },
  { name: "Browser address", role: "textbox" },
  { name: "Open in default browser", role: "button" },
  { name: "Annotate page", role: "button" },
];

const ADVANCED_MENU_ITEMS = [
  /^Site information/,
  /^Zoom out/,
  /^Reset zoom/,
  /^Zoom in/,
  "Open browser DevTools",
] as const;

function openMoreMenu(): void {
  fireEvent.pointerDown(
    screen.getByRole("button", { name: "More browser controls" }),
    { button: 0 },
  );
}

function queryChrome(query: {
  readonly name: string;
  readonly role: "button" | "textbox";
}): HTMLElement | null {
  return screen.queryByRole(query.role, { name: query.name });
}

describe("<BrowserTileToolbar /> capability gating", () => {
  afterEach(() => {
    cleanup();
    openLink.mockClear();
  });

  it("renders every chrome control when all capabilities are true", () => {
    renderToolbar(PRIMARY_TILE_CHROME_CAPABILITIES, ANNOTATION);

    for (const query of CHROME_QUERIES) {
      expect(queryChrome(query)).not.toBeNull();
    }
    expect(
      screen.queryByRole("button", { name: "More browser controls" }),
    ).not.toBeNull();
    for (const name of ADVANCED_MENU_ITEMS) {
      expect(screen.queryByRole("menuitem", { name })).toBeNull();
    }

    openMoreMenu();
    expect(
      screen.getByRole("group", {
        name: "Zoom controls, current zoom 100%",
      }),
    ).not.toBeNull();
    for (const name of ADVANCED_MENU_ITEMS) {
      expect(screen.queryByRole("menuitem", { name })).not.toBeNull();
    }
    expect(screen.getByRole("menuitem", { name: "Zoom out" })).not.toBeNull();
    expect(screen.getByRole("menuitem", { name: "Reset zoom" })).not.toBeNull();
    expect(screen.getByRole("menuitem", { name: "Zoom in" })).not.toBeNull();
  });

  it("shows a private-session shield with no action for an isolated session", () => {
    const controller: TileController = {
      ...makeController(PRIMARY_TILE_CHROME_CAPABILITIES, ANNOTATION),
      profile: "isolated",
    };
    render(
      <TooltipProvider>
        <BrowserTileToolbar
          controller={controller}
          pictureInPicture={null}
          loading={false}
        />
      </TooltipProvider>,
    );

    const shield = screen.getByRole("button", {
      name: "Saved logins: Private session",
    });
    // The persistence shield must not also be there: an isolated tile has no
    // saved-login state to report.
    expect(
      screen.queryByRole("button", {
        name: "Saved logins: Logins saved securely",
      }),
    ).toBeNull();

    fireEvent.click(shield);

    expect(screen.getByText("Private session")).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Enable saved logins" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Restart Traycer" }),
    ).toBeNull();
    expect(screen.queryByRole("link", { name: /Settings/ })).toBeNull();
  });

  it("renders no chrome when every capability is false", () => {
    renderToolbar(DISABLED_CAPABILITIES, ANNOTATION);

    for (const query of CHROME_QUERIES) {
      expect(queryChrome(query)).toBeNull();
    }
    expect(
      screen.queryByRole("button", { name: "More browser controls" }),
    ).toBeNull();
  });

  it("updates the folded external action as the page enters and leaves a web URL with More open", () => {
    const controller = makeController(
      PRIMARY_TILE_CHROME_CAPABILITIES,
      ANNOTATION,
    );
    const toolbar = (url: string) => (
      <TooltipProvider>
        <style>{'[data-slot="input-group-addon"] { display: none; }'}</style>
        <BrowserTileToolbar
          controller={{ ...controller, url }}
          pictureInPicture={null}
          loading={false}
        />
      </TooltipProvider>
    );
    const { rerender } = render(toolbar("about:blank"));
    openMoreMenu();
    const item = { name: "Open in default browser" };
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(screen.queryByRole("menuitem", item)).toBeNull();
    rerender(toolbar(controller.url));
    expect(screen.getByRole("menuitem", item)).toBeTruthy();
    rerender(toolbar("about:blank"));
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(screen.queryByRole("menuitem", item)).toBeNull();
  });

  it("lists Open in default browser first in the More menu, with its button in view", () => {
    renderToolbar(PRIMARY_TILE_CHROME_CAPABILITIES, ANNOTATION);
    openMoreMenu();

    const first = screen.getAllByRole("menuitem")[0];
    expect(first.textContent).toBe("Open in default browser");
    fireEvent.click(first);
    expect(openLink).toHaveBeenCalledExactlyOnceWith(
      "https://example.com",
      "app",
      null,
    );
  });

  it("opens the current page in the default browser", () => {
    renderToolbar(PRIMARY_TILE_CHROME_CAPABILITIES, ANNOTATION);

    fireEvent.click(
      screen.getByRole("button", { name: "Open in default browser" }),
    );

    expect(openLink).toHaveBeenCalledExactlyOnceWith(
      "https://example.com",
      "app",
      null,
    );
  });

  it("renders the explicit picture-in-picture conversion action", () => {
    const convert = vi.fn();
    render(
      <TooltipProvider>
        <BrowserTileToolbar
          controller={makeController(DISABLED_CAPABILITIES, null)}
          pictureInPicture={{ disabled: false, convert }}
          loading={false}
        />
      </TooltipProvider>,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Convert to picture-in-picture" }),
    );
    expect(convert).toHaveBeenCalledOnce();
  });

  it("progressively discloses site information from the More menu", () => {
    renderToolbar({ ...DISABLED_CAPABILITIES, siteInfo: true }, null);

    expect(screen.queryByText("Web page")).toBeNull();
    openMoreMenu();
    expect(
      screen.getByRole("menuitem", {
        name: /Served over the network from this page's origin/,
      }),
    ).not.toBeNull();
    fireEvent.click(
      screen.getByRole("menuitem", { name: /^Site information/ }),
    );

    expect(
      screen.getByText("Served over the network from this page's origin."),
    ).not.toBeNull();
  });

  it.each([
    { flag: "back" as const, name: "Back", role: "button" as const },
    { flag: "forward" as const, name: "Forward", role: "button" as const },
    { flag: "reload" as const, name: "Reload", role: "button" as const },
    {
      flag: "navigate" as const,
      name: "Browser address",
      role: "textbox" as const,
    },
    {
      flag: "annotate" as const,
      name: "Annotate page",
      role: "button" as const,
    },
  ])("omits $name when $flag is false", ({ flag, name, role }) => {
    renderToolbar(
      { ...PRIMARY_TILE_CHROME_CAPABILITIES, [flag]: false },
      ANNOTATION,
    );

    expect(screen.queryByRole(role, { name })).toBeNull();
  });

  it.each([
    { flag: "zoom" as const, names: [/^Zoom/] },
    { flag: "devtools" as const, names: ["Open browser DevTools"] },
    { flag: "siteInfo" as const, names: [/^Site information/] },
  ])("hides advanced controls when $flag is false", ({ flag, names }) => {
    renderToolbar(
      { ...PRIMARY_TILE_CHROME_CAPABILITIES, [flag]: false },
      ANNOTATION,
    );

    openMoreMenu();
    for (const name of names) {
      expect(screen.queryByRole("menuitem", { name })).toBeNull();
    }
  });
});

describe("<BrowserTileToolbar /> clear cookies for this site", () => {
  afterEach(cleanup);

  function renderWith(controller: TileController): void {
    render(
      <TooltipProvider>
        <BrowserTileToolbar
          controller={controller}
          pictureInPicture={null}
          loading={false}
        />
      </TooltipProvider>,
    );
  }

  const MENU_CAPABILITIES: TileChromeCapabilities = {
    ...DISABLED_CAPABILITIES,
    siteInfo: true,
  };

  it("names the tile's registrable domain, not its host", () => {
    renderWith({
      ...makeController(MENU_CAPABILITIES, null),
      url: "https://app.example.com/inbox",
    });

    openMoreMenu();
    const item = screen.getByRole("menuitem", {
      name: "Clear cookies for example.com",
    });
    expect(item.getAttribute("aria-disabled")).not.toBe("true");
  });

  it("hides the action on a private session - its jar dies with the session", () => {
    renderWith({
      ...makeController(MENU_CAPABILITIES, null),
      profile: "isolated",
    });

    openMoreMenu();
    expect(
      screen.queryByRole("menuitem", { name: /^Clear cookies/ }),
    ).toBeNull();
  });

  it("hides the action where there is no local jar to clear", () => {
    renderWith({
      ...makeController(MENU_CAPABILITIES, null),
      onClearSite: null,
    });

    openMoreMenu();
    expect(
      screen.queryByRole("menuitem", { name: /^Clear cookies/ }),
    ).toBeNull();
  });

  it("disables the action on a non-http(s) tile, which names no site", () => {
    renderWith({
      ...makeController(MENU_CAPABILITIES, null),
      url: "about:blank",
    });

    openMoreMenu();
    const item = screen.getByRole("menuitem", {
      name: "Clear cookies for this site",
    });
    expect(item.getAttribute("aria-disabled")).toBe("true");
  });

  it("confirms before clearing, and only then runs it", () => {
    const onClearSite = vi.fn();
    renderWith({
      ...makeController(MENU_CAPABILITIES, null),
      url: "https://app.example.com/inbox",
      onClearSite,
    });

    openMoreMenu();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Clear cookies for example.com" }),
    );
    expect(onClearSite).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(onClearSite).toHaveBeenCalledOnce();
  });

  it("does not clear when the confirm is cancelled", () => {
    const onClearSite = vi.fn();
    renderWith({
      ...makeController(MENU_CAPABILITIES, null),
      url: "https://app.example.com/inbox",
      onClearSite,
    });

    openMoreMenu();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Clear cookies for example.com" }),
    );
    fireEvent.click(screen.getByTestId("confirm-cancel"));

    expect(onClearSite).not.toHaveBeenCalled();
  });
});

describe("<BrowserTileToolbar /> address first-focus", () => {
  afterEach(cleanup);

  it("prevents the first mousedown default so a full-URL selection survives mouseup", () => {
    const controller: TileController = {
      ...makeController(PRIMARY_TILE_CHROME_CAPABILITIES, ANNOTATION),
      selectAddressOnFocus: true,
    };
    render(
      <TooltipProvider>
        <BrowserTileToolbar
          controller={controller}
          pictureInPicture={null}
          loading={false}
        />
      </TooltipProvider>,
    );

    const input = screen.getByRole("textbox", { name: "Browser address" });
    expect(document.activeElement).not.toBe(input);

    const first = createEvent.mouseDown(input, { button: 0 });
    fireEvent(input, first);
    expect(first.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);

    const second = createEvent.mouseDown(input, { button: 0 });
    fireEvent(input, second);
    expect(second.defaultPrevented).toBe(false);
  });

  it("does not prevent the first mousedown when selectAddressOnFocus is false", () => {
    renderToolbar(PRIMARY_TILE_CHROME_CAPABILITIES, ANNOTATION);

    const input = screen.getByRole("textbox", { name: "Browser address" });
    expect(document.activeElement).not.toBe(input);

    const first = createEvent.mouseDown(input, { button: 0 });
    fireEvent(input, first);
    expect(first.defaultPrevented).toBe(false);
  });
});

describe("<BrowserTileToolbar /> reload loading", () => {
  afterEach(cleanup);

  it("turns Reload into Stop while loading and back again when idle", () => {
    const onReload = vi.fn();
    const onStop = vi.fn();
    const controller: TileController = {
      ...makeController(PRIMARY_TILE_CHROME_CAPABILITIES, ANNOTATION),
      onReload,
      onStop,
    };
    const { rerender } = render(
      <TooltipProvider>
        <BrowserTileToolbar
          controller={controller}
          pictureInPicture={null}
          loading={false}
        />
      </TooltipProvider>,
    );

    expect(screen.getByRole("button", { name: "Reload" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    expect(screen.queryByTestId("browser-reload-loading")).toBeNull();

    rerender(
      <TooltipProvider>
        <BrowserTileToolbar
          controller={controller}
          pictureInPicture={null}
          loading
        />
      </TooltipProvider>,
    );

    const stop = screen.getByRole("button", { name: "Stop" });
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
    const spinner = screen.getByTestId("browser-reload-loading");
    expect(stop.contains(spinner)).toBe(false);
    expect(screen.getByRole("status", { name: "Page loading" })).toBeTruthy();

    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledOnce();
    expect(onReload).not.toHaveBeenCalled();

    rerender(
      <TooltipProvider>
        <BrowserTileToolbar
          controller={controller}
          pictureInPicture={null}
          loading={false}
        />
      </TooltipProvider>,
    );

    expect(screen.getByRole("button", { name: "Reload" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    expect(screen.queryByTestId("browser-reload-loading")).toBeNull();
  });

  it("keeps the spinner inside Reload while loading when the runtime cannot stop", () => {
    const onReload = vi.fn();
    const controller: TileController = {
      ...makeController(
        { ...PRIMARY_TILE_CHROME_CAPABILITIES, stop: false },
        ANNOTATION,
      ),
      onReload,
    };
    render(
      <TooltipProvider>
        <BrowserTileToolbar
          controller={controller}
          pictureInPicture={null}
          loading
        />
      </TooltipProvider>,
    );

    const reload = screen.getByRole("button", { name: "Reload" });
    expect(reload.getAttribute("aria-busy")).toBe("true");
    const spinner = screen.getByTestId("browser-reload-loading");
    expect(reload.contains(spinner)).toBe(true);
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();

    fireEvent.click(reload);
    expect(onReload).toHaveBeenCalledOnce();
  });
});

describe("BrowserTileComputerName", () => {
  afterEach(cleanup);

  it("displays the computer name with tooltip when non-null and omits it when null", async () => {
    const { rerender } = render(
      <TooltipProvider delayDuration={0}>
        <BrowserTileToolbar
          controller={{
            ...makeController(PRIMARY_TILE_CHROME_CAPABILITIES, ANNOTATION),
            computerName: "Build VM",
          }}
          pictureInPicture={null}
          loading={false}
        />
      </TooltipProvider>,
    );

    const badge = screen.getByTestId("browser-tile-computer-name");
    expect(badge.textContent).toBe("Build VM");
    expect(badge.getAttribute("aria-label")).toBe("Build VM");
    // Real keyboard focus, which a span without a tab stop never takes.
    act(() => {
      badge.focus();
    });
    expect(document.activeElement).toBe(badge);
    expect((await screen.findByRole("tooltip")).textContent).toBe("Build VM");

    rerender(
      <TooltipProvider delayDuration={0}>
        <BrowserTileToolbar
          controller={makeController(
            PRIMARY_TILE_CHROME_CAPABILITIES,
            ANNOTATION,
          )}
          pictureInPicture={null}
          loading={false}
        />
      </TooltipProvider>,
    );
    expect(screen.queryByTestId("browser-tile-computer-name")).toBeNull();

    rerender(
      <TooltipProvider delayDuration={0}>
        <BrowserTileToolbarCompact
          controller={{
            ...makeController(PRIMARY_TILE_CHROME_CAPABILITIES, ANNOTATION),
            computerName: "Studio Mac",
          }}
          loading={false}
          openOnPhone={null}
        />
      </TooltipProvider>,
    );
    expect(screen.getByTestId("browser-tile-computer-name").textContent).toBe(
      "Studio Mac",
    );
  });
});

describe("BrowserTileToolbarCompact Responsive viewport while a text input has focus", () => {
  afterEach(() => {
    cleanup();
    setMobileApp(false);
    vi.restoreAllMocks();
  });

  function mountBesideTypingInput(
    open: (trigger: HTMLButtonElement | null) => void,
  ): {
    readonly typing: HTMLTextAreaElement;
    readonly toggle: HTMLElement;
  } {
    setMobileApp(true);
    render(
      <TooltipProvider delayDuration={0}>
        <TapToDismissKeyboard />
        <textarea aria-label="Typing input" />
        <BrowserTileToolbarCompact
          controller={{
            ...makeController(PRIMARY_TILE_CHROME_CAPABILITIES, ANNOTATION),
            viewport: makeViewportController({ open, expanded: false }),
          }}
          loading={false}
          openOnPhone={null}
        />
      </TooltipProvider>,
    );
    const typing = screen.getByLabelText<HTMLTextAreaElement>("Typing input");
    typing.focus();
    return {
      typing,
      toggle: screen.getByRole("button", { name: "Responsive viewport" }),
    };
  }

  it("opens the size controls from a finger's press once, and keeps focus on the input", () => {
    const open = vi.fn();
    const { typing, toggle } = mountBesideTypingInput(open);
    const point = boxAround(toggle);

    expect(touchStartOn(toggle, point)).toBe(false);
    touchEndOn(toggle, point);

    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(toggle);
    expect(document.activeElement).toBe(typing);
  });

  it("cancels the mouse-down so the press leaves focus on the input", () => {
    const { toggle } = mountBesideTypingInput(vi.fn());

    expect(fireEvent.mouseDown(toggle)).toBe(false);
  });
});
