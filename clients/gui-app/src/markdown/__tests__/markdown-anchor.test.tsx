import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  cleanup,
  fireEvent,
  render as renderUi,
  type RenderResult,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import type { ExternalToast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { TraycerMarkdown } from "@/markdown";
import { classifyHref } from "@/markdown/links/classify-href";
import { markdownUrlTransform } from "@/markdown/links/markdown-url-transform";
import {
  MarkdownLinkContext,
  type MarkdownLinkPolicy,
} from "@/markdown/links/markdown-link-context";
import { LinkTargetProvider } from "@/lib/links/link-target-provider";
import { setMobileApp } from "@/lib/mobile-app";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import { BrowserSessionsSnapshotProvider } from "@/components/epic-canvas/renderers/browser-sessions-provider";
import { createSingleTileCanvas } from "@/stores/epics/canvas/actions";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  isBrowserSessionTileRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";
import {
  epicScope,
  fakePrepareOpenTab,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";

/**
 * Every link surface below reaches the external-link bridge mutation, which
 * needs a `QueryClientProvider` above it.
 */
function render(ui: ReactNode): RenderResult {
  return renderUi(ui, { wrapper: WithTestQueryClient });
}

const VIEW_TAB_ID = "markdown-view-tab";
const SOURCE_TILE: EpicCanvasTileRef = {
  id: "ticket-markdown",
  instanceId: "ticket-markdown-instance",
  type: "ticket",
  name: "Ticket",
  hostId: "host-markdown",
};

const neutralToast = vi.hoisted(() =>
  vi.fn<(message: ReactNode, options: ExternalToast | undefined) => string>(
    () => "toast-id",
  ),
);
const toastSuccess = vi.hoisted(() => vi.fn<(message: ReactNode) => string>());
/** This machine's own host; null where there is none. */
const thisMachine = vi.hoisted(() => ({ hostId: null as string | null }));
const openTab = vi.fn<BrowserSessionsState["openTab"]>(() =>
  Promise.resolve({
    sessionId: "session-markdown",
    tabId: "tab-markdown",
    handoffToken: null,
  }),
);

vi.mock("sonner", () => ({
  toast: Object.assign(neutralToast, { success: toastSuccess }),
}));
vi.mock("@/lib/host/local-host-id-snapshot", () => ({
  readLocalHostIdSnapshot: () => thisMachine.hostId,
}));

afterEach(() => {
  cleanup();
  neutralToast.mockClear();
  toastSuccess.mockClear();
  openTab.mockClear();
  thisMachine.hostId = null;
  setMobileApp(false);
  useEpicCanvasStore.setState({ canvasByTabId: {}, tabsById: {} });
  useSettingsStore.setState({
    linkOpen: {
      default: "in-app",
      markdown: "in-app",
      terminal: "in-app",
      github: "in-app",
      image: "in-app",
    },
    browserDevOrigins: [],
  });
  useDesktopDialogStore.setState({
    activeDialog: null,
    reportIssueAvailable: false,
    reportIssueContext: null,
  });
});

function createRunnerHost(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://auth.example/sign-in",
    authnBaseUrl: "https://auth.example",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

function renderMarkdown(markdown: string, host: MockRunnerHost) {
  return render(
    <RunnerHostContext.Provider value={host}>
      <TraycerMarkdown
        className={null}
        proseSize="normal"
        components={null}
        remarkPlugins={null}
        rehypePlugins={null}
        quotable={false}
        isStreaming={false}
      >
        {markdown}
      </TraycerMarkdown>
    </RunnerHostContext.Provider>,
  );
}

function renderMarkdownWithBrowserRouting(
  markdown: string,
  host: MockRunnerHost,
) {
  return renderMarkdownWithBrowserRoutingAndLinkPolicy(markdown, host, null);
}

function renderMarkdownWithBrowserRoutingAndLinkPolicy(
  markdown: string,
  host: MockRunnerHost,
  linkPolicy: MarkdownLinkPolicy | null,
) {
  const canvas = createSingleTileCanvas(SOURCE_TILE);
  useEpicCanvasStore.setState({
    tabsById: {
      [VIEW_TAB_ID]: {
        tabId: VIEW_TAB_ID,
        epicId: "epic-markdown",
        name: "Markdown",
      },
    },
    canvasByTabId: {
      [VIEW_TAB_ID]: canvas,
    },
  });
  const sessions: BrowserSessionsState = {
    hostId: SOURCE_TILE.hostId,
    lifecycle: "live",
    inventoryReady: true,
    canMaterializeElectron: false,
    remoteDesktopAcceptance: null,
    remoteDesktopPlacementPending: false,
    reopenTabHere: null,
    openTabOnWindow: () => Promise.reject(new Error("not used")),
    prepareOpenTabOnWindow: () => {
      throw new Error("not used");
    },
    connectionGeneration: 0,
    items: [],
    viewports: {},
    setViewport: () => Promise.reject(new Error("not used")),
    reportViewport: () => undefined,
    errorMessage: null,
    retry: () => undefined,
    openTab,
    prepareOpenTab: fakePrepareOpenTab({
      hostId: () => SOURCE_TILE.hostId,
      scope: epicScope("epic-markdown"),
      openTab: openTab,
    }),
    closeTab: () => Promise.resolve(),
    attachTab: () => Promise.reject(new Error("not used")),
    moveTab: () => Promise.reject(new Error("not used")),
  };
  return render(
    <RunnerHostContext.Provider value={host}>
      <BrowserSessionsContext.Provider value={sessions}>
        {/* The click-time reader lives on the snapshot context. */}
        <BrowserSessionsSnapshotProvider value={sessions}>
          <LinkTargetProvider epicId="epic-markdown" viewTabId={VIEW_TAB_ID}>
            <MarkdownLinkContext.Provider value={linkPolicy}>
              <TraycerMarkdown
                className={null}
                proseSize="normal"
                components={null}
                remarkPlugins={null}
                rehypePlugins={null}
                quotable={false}
                isStreaming={false}
              >
                {markdown}
              </TraycerMarkdown>
            </MarkdownLinkContext.Provider>
          </LinkTargetProvider>
        </BrowserSessionsSnapshotProvider>
      </BrowserSessionsContext.Provider>
    </RunnerHostContext.Provider>,
  );
}

function renderFileLink(href: string) {
  const openFileLink = vi.fn(() => true);
  render(
    <RunnerHostContext.Provider value={createRunnerHost()}>
      <MarkdownLinkContext.Provider
        value={{ openFileLink, supersedePendingFileLink: () => undefined }}
      >
        <TraycerMarkdown
          className={null}
          proseSize="normal"
          components={null}
          remarkPlugins={null}
          rehypePlugins={null}
          quotable={false}
          isStreaming={false}
        >
          {`[App](${href})`}
        </TraycerMarkdown>
      </MarkdownLinkContext.Provider>
    </RunnerHostContext.Provider>,
  );
  return openFileLink;
}

describe("MarkdownAnchor", () => {
  it("routes web-safe links through the runner host", async () => {
    const host = createRunnerHost();
    renderMarkdown("[Docs](https://example.com/docs)", host);

    fireEvent.click(screen.getByRole("link", { name: "Docs" }));

    // The bridge is a mutation now, so the handoff lands a microtask later.
    await waitFor(() => {
      expect(host.openedExternalLinks).toEqual(["https://example.com/docs"]);
    });
  });

  it("opens markdown http links through the host and places its session pointer", async () => {
    const host = createRunnerHost();
    renderMarkdownWithBrowserRouting("[Docs](https://example.com/docs)", host);

    fireEvent.click(screen.getByRole("link", { name: "Docs" }));

    expect(openTab).toHaveBeenCalledWith(null, "https://example.com/docs");
    expect(host.openedExternalLinks).toEqual([]);
    await waitFor(() => {
      const canvas = useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID];
      expect(
        Object.values(canvas?.tilesByInstanceId ?? {}).filter(
          (tile) => tile !== undefined && isBrowserSessionTileRef(tile),
        ),
      ).toMatchObject([
        {
          type: "browser-session",
          hostId: SOURCE_TILE.hostId,
          sessionId: "session-markdown",
          tabId: "tab-markdown",
        },
      ]);
    });
  });

  it("routes a middle-click through the seam, which only auxclick carries", () => {
    const host = createRunnerHost();
    renderMarkdownWithBrowserRouting("[Docs](https://example.com/docs)", host);
    const link = screen.getByRole("link", { name: "Docs" });

    // A browser dispatches `auxclick` for the middle button and no `click` at
    // all, so an onClick-only anchor would skip the seam AND keep its default.
    const defaultAllowed = fireEvent(
      link,
      new MouseEvent("auxclick", {
        bubbles: true,
        cancelable: true,
        button: 1,
      }),
    );

    expect(defaultAllowed).toBe(false);
    expect(openTab).toHaveBeenCalledWith(null, "https://example.com/docs");
    expect(host.openedExternalLinks).toEqual([]);
  });

  it("leaves a right-click to the browser's context menu", () => {
    const host = createRunnerHost();
    renderMarkdownWithBrowserRouting("[Docs](https://example.com/docs)", host);

    fireEvent(
      screen.getByRole("link", { name: "Docs" }),
      new MouseEvent("auxclick", {
        bubbles: true,
        cancelable: true,
        button: 2,
      }),
    );

    expect(openTab).not.toHaveBeenCalled();
    expect(host.openedExternalLinks).toEqual([]);
  });

  it("lets in-page anchors keep browser default navigation", () => {
    const host = createRunnerHost();
    renderMarkdown("[Usage](#usage)", host);

    expect(fireEvent.click(screen.getByRole("link", { name: "Usage" }))).toBe(
      true,
    );

    expect(host.openedExternalLinks).toEqual([]);
  });

  it("does not send local file links through the web-only external opener", () => {
    const host = createRunnerHost();
    renderMarkdown("[App](src/app.ts)", host);

    fireEvent.click(screen.getByRole("link", { name: "App" }));

    expect(host.openedExternalLinks).toEqual([]);
  });

  it("routes local file links through the surface policy when present", () => {
    const host = createRunnerHost();
    const openFileLink = vi.fn(() => true);
    render(
      <RunnerHostContext.Provider value={host}>
        <MarkdownLinkContext.Provider
          value={{ openFileLink, supersedePendingFileLink: () => undefined }}
        >
          <TraycerMarkdown
            className={null}
            proseSize="normal"
            components={null}
            remarkPlugins={null}
            rehypePlugins={null}
            quotable={false}
            isStreaming={false}
          >
            {"[App](src/app.ts)"}
          </TraycerMarkdown>
        </MarkdownLinkContext.Provider>
      </RunnerHostContext.Provider>,
    );

    fireEvent.click(screen.getByRole("link", { name: "App" }));

    expect(openFileLink).toHaveBeenCalledWith({
      path: "src/app.ts",
      line: null,
      col: null,
      isDirectory: false,
      mustExist: false,
    });
    expect(host.openedExternalLinks).toEqual([]);
  });

  it("keeps an unresolved-link toast neutral and reports only fixed context", () => {
    const host = createRunnerHost();
    const openFileLink = vi.fn(() => false);
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    render(
      <RunnerHostContext.Provider value={host}>
        <MarkdownLinkContext.Provider
          value={{ openFileLink, supersedePendingFileLink: () => undefined }}
        >
          <TraycerMarkdown
            className={null}
            proseSize="normal"
            components={null}
            remarkPlugins={null}
            rehypePlugins={null}
            quotable={false}
            isStreaming={false}
          >
            {"[Private file](/Users/me/private/api-key.txt)"}
          </TraycerMarkdown>
        </MarkdownLinkContext.Provider>
      </RunnerHostContext.Provider>,
    );

    fireEvent.click(screen.getByRole("link", { name: "Private file" }));

    const options = readNeutralToastOptions();
    const cancel = options.cancel;
    if (
      typeof cancel !== "object" ||
      cancel === null ||
      !("onClick" in cancel)
    ) {
      throw new Error("Expected a report issue action.");
    }
    const action = render(
      <button type="button" onClick={cancel.onClick}>
        Trigger report issue
      </button>,
    );

    useDesktopDialogStore.setState({ reportIssueAvailable: false });
    fireEvent.click(
      action.getByRole("button", { name: "Trigger report issue" }),
    );
    expect(useDesktopDialogStore.getState().reportIssueContext).toBeNull();

    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    fireEvent.click(
      action.getByRole("button", { name: "Trigger report issue" }),
    );
    action.unmount();

    expect(neutralToast).toHaveBeenCalledTimes(1);
    expect(neutralToast.mock.lastCall?.[0]).toBe("Couldn't open link");
    expect(cancel.label).toBe("Report issue");
    expect(useDesktopDialogStore.getState().reportIssueContext).toEqual({
      title: "Markdown link could not be opened",
      message: "The requested markdown link could not be opened.",
      code: null,
      source: "Markdown link",
    });
    expect(JSON.stringify(neutralToast.mock.lastCall)).not.toContain(
      "/Users/me/private/api-key.txt",
    );
  });

  it("decodes file URLs before routing them through the surface policy", () => {
    const host = createRunnerHost();
    const openFileLink = vi.fn(() => true);
    render(
      <RunnerHostContext.Provider value={host}>
        <MarkdownLinkContext.Provider
          value={{ openFileLink, supersedePendingFileLink: () => undefined }}
        >
          <TraycerMarkdown
            className={null}
            proseSize="normal"
            components={null}
            remarkPlugins={null}
            rehypePlugins={null}
            quotable={false}
            isStreaming={false}
          >
            {"[App](file:///Users/me/My%20Project/src/app.ts)"}
          </TraycerMarkdown>
        </MarkdownLinkContext.Provider>
      </RunnerHostContext.Provider>,
    );

    fireEvent.click(screen.getByRole("link", { name: "App" }));

    expect(openFileLink).toHaveBeenCalledWith({
      path: "/Users/me/My Project/src/app.ts",
      line: null,
      col: null,
      isDirectory: false,
      mustExist: false,
    });
  });

  it.each(["/a/b.ts:1177", "/a/b.ts#L1177", "/a/b.ts:1177-1180"])(
    "opens the file at the line the link %s names",
    (href) => {
      const openFileLink = renderFileLink(href);

      fireEvent.click(screen.getByRole("link", { name: "App" }));

      expect(openFileLink).toHaveBeenCalledWith({
        path: "/a/b.ts",
        line: 1177,
        col: null,
        isDirectory: false,
        mustExist: false,
      });
    },
  );

  it.each([
    ["README.md:42", "./README.md", 42],
    ["README.md:42-60", "./README.md", 42],
    ["release%20notes.md:7", "./release notes.md", 7],
    [".env:3", "./.env", 3],
  ])("opens a file in the top folder from the link %s", (href, path, line) => {
    const openFileLink = renderFileLink(href);

    fireEvent.click(screen.getByRole("link", { name: "App" }));

    expect(openFileLink).toHaveBeenCalledWith({
      path,
      line,
      col: null,
      isDirectory: false,
      mustExist: false,
    });
  });

  it.each([
    "javascript:1",
    "tel:112",
    "localhost:3000",
    "127.0.0.1:3000",
    "vbscript.x:alert(1)",
    "README.md:42-",
    "README.md:42:",
  ])("leaves %s without a target", (href) => {
    renderFileLink(href);

    expect(screen.getByText("App").closest("a")?.hasAttribute("href")).toBe(
      false,
    );
  });

  it("routes a Windows drive link through the surface policy end to end", () => {
    // Render through sanitization. An empty href would silently disable
    // the click, which must preserve the drive path and line number.
    const host = createRunnerHost();
    const openFileLink = vi.fn(() => true);
    render(
      <RunnerHostContext.Provider value={host}>
        <MarkdownLinkContext.Provider
          value={{ openFileLink, supersedePendingFileLink: () => undefined }}
        >
          <TraycerMarkdown
            className={null}
            proseSize="normal"
            components={null}
            remarkPlugins={null}
            rehypePlugins={null}
            quotable={false}
            isStreaming={false}
          >
            {"[App](C:/Users/x/app.ts:1177)"}
          </TraycerMarkdown>
        </MarkdownLinkContext.Provider>
      </RunnerHostContext.Provider>,
    );

    const link = screen.getByRole("link", { name: "App" });
    expect(link.getAttribute("href")).toBe("C:/Users/x/app.ts:1177");

    fireEvent.click(link);

    expect(openFileLink).toHaveBeenCalledWith({
      path: "C:/Users/x/app.ts",
      line: 1177,
      col: null,
      isDirectory: false,
      mustExist: false,
    });
    expect(host.openedExternalLinks).toEqual([]);
  });

  it("routes a NATIVE backslash Windows link through the surface policy end to end", () => {
    // The shape a Windows agent actually writes: backslash separators, and the
    // destination wrapped in `<>` because the home directory has a space in it.
    // This must go through the real markdown parser, not `markdownUrlTransform`
    // alone - remark percent-encodes the destination (`\` -> `%5C`, ` ` ->
    // `%20`) BEFORE the transform runs, so the drive-letter bypass has to match
    // the encoded separator and the anchor has to decode it back to a native
    // path. Feeding a raw backslash href straight to the transform (see
    // `classifyRenderedHref` below) skips that encoding entirely and hides this.
    const host = createRunnerHost();
    const openFileLink = vi.fn(() => true);
    const { container } = render(
      <RunnerHostContext.Provider value={host}>
        <MarkdownLinkContext.Provider
          value={{ openFileLink, supersedePendingFileLink: () => undefined }}
        >
          <TraycerMarkdown
            className={null}
            proseSize="normal"
            components={null}
            remarkPlugins={null}
            rehypePlugins={null}
            quotable={false}
            isStreaming={false}
          >
            {String.raw`[App](<C:\Users\Traycer Dev\repo\app.ts>)`}
          </TraycerMarkdown>
        </MarkdownLinkContext.Provider>
      </RunnerHostContext.Provider>,
    );

    // Queried as an element, not by role: a dropped href strips the anchor of
    // its `link` role, and this assertion is about the href itself.
    const link = requireAnchor(container);
    // A blank href is the crash: it resolves to the current document, so the
    // click performs a real navigation and unloads the SPA. Asserted against
    // the drive prefix - "not empty" alone would pass on the dropped-attribute
    // form the anchor falls back to when the transform empties an href.
    expect(link.getAttribute("href")).toMatch(/^C:(%5C|\\)Users/i);

    // `fireEvent.click` returns false when the handler called `preventDefault`.
    // A true here means the browser owns the click - the renderer reload.
    expect(fireEvent.click(link)).toBe(false);

    expect(openFileLink).toHaveBeenCalledWith({
      path: String.raw`C:\Users\Traycer Dev\repo\app.ts`,
      line: null,
      col: null,
      isDirectory: false,
      mustExist: false,
    });
    expect(host.openedExternalLinks).toEqual([]);
  });

  it("never renders an emptied href the browser could navigate", () => {
    // `defaultUrlTransform` empties any href it deems unsafe, and an empty href
    // is not inert: it points at the current document, so a click navigates for
    // real and the whole renderer reloads. The anchor must drop the attribute
    // rather than render a navigable blank. This is the general guard behind
    // the Windows-path case above.
    //
    // `z:notapath` is emptied because the two layers disagree: the sanitize
    // schema allows every single-letter scheme (drive letters), but the drive
    // bypass in `markdownUrlTransform` only applies to an actual path, so this
    // falls through to `defaultUrlTransform` and is emptied there.
    const host = createRunnerHost();
    const openFileLink = vi.fn(() => true);
    const { container } = render(
      <RunnerHostContext.Provider value={host}>
        <MarkdownLinkContext.Provider
          value={{ openFileLink, supersedePendingFileLink: () => undefined }}
        >
          <TraycerMarkdown
            className={null}
            proseSize="normal"
            components={null}
            remarkPlugins={null}
            rehypePlugins={null}
            quotable={false}
            isStreaming={false}
          >
            {"[Blocked](z:notapath)"}
          </TraycerMarkdown>
        </MarkdownLinkContext.Provider>
      </RunnerHostContext.Provider>,
    );

    const link = requireAnchor(container);
    expect(link.getAttribute("href")).toBeNull();
    fireEvent.click(link);
    expect(openFileLink).not.toHaveBeenCalled();
    expect(host.openedExternalLinks).toEqual([]);
  });
});

describe("MarkdownAnchor right-click menu", () => {
  const DOCS_HREF = "https://example.com/docs";

  function openLinkMenu(name: string): void {
    fireEvent.contextMenu(screen.getByRole("link", { name }));
  }

  function stubClipboard() {
    const writeText = vi.fn<(text: string) => Promise<void>>(() =>
      Promise.resolve(),
    );
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    return writeText;
  }

  // The global test shim answers every media query with `matches: false`, so
  // the other tests here already run on a fine pointer. This flips the coarse
  // query alone; `unstubAllGlobals` below restores the shim.
  function stubCoarsePointer(): void {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(pointer: coarse)",
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }));
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("offers the browser choices and Copy Link on a web link", () => {
    renderMarkdownWithBrowserRouting(
      `[Docs](${DOCS_HREF})`,
      createRunnerHost(),
    );

    openLinkMenu("Docs");

    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Open in Browser", "Open in External Browser", "Copy Link"]);
  });

  // It would open in the app on that computer anyway: this machine's browser
  // would load its own port.
  it("leaves out Open in External Browser on a loopback link from another computer", () => {
    renderMarkdownWithBrowserRouting(
      "[Preview](http://localhost:8428/)",
      createRunnerHost(),
    );

    openLinkMenu("Preview");

    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Open in Browser", "Copy Link"]);
  });

  it("keeps Open in External Browser on a loopback link from this computer", () => {
    thisMachine.hostId = SOURCE_TILE.hostId;
    renderMarkdownWithBrowserRouting(
      "[Preview](http://localhost:8428/)",
      createRunnerHost(),
    );

    openLinkMenu("Preview");

    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Open in Browser", "Open in External Browser", "Copy Link"]);
  });

  // The mobile app has no in-app tab for other links, but a fine pointer
  // there (an iPad with a trackpad) mounts this menu, and a loopback page on
  // another computer opens in the app.
  it("offers Open in Browser in the mobile app on a loopback link from another computer", async () => {
    setMobileApp(true);
    renderMarkdownWithBrowserRouting(
      "[Preview](http://localhost:8428/)",
      createRunnerHost(),
    );
    openLinkMenu("Preview");

    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Open in Browser", "Copy Link"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Open in Browser" }));

    await waitFor(() => {
      expect(openTab).toHaveBeenCalledWith(null, "http://localhost:8428/");
    });
  });

  it("leaves out Open in Browser where no canvas is behind the link", () => {
    renderMarkdown(`[Docs](${DOCS_HREF})`, createRunnerHost());

    openLinkMenu("Docs");

    expect(
      screen.queryByRole("menuitem", { name: "Open in Browser" }),
    ).toBeNull();
    expect(
      screen.getByRole("menuitem", { name: "Open in External Browser" }),
    ).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Copy Link" })).toBeTruthy();
  });

  it("opens the link in the OS browser from Open in External Browser", async () => {
    const host = createRunnerHost();
    renderMarkdownWithBrowserRouting(`[Docs](${DOCS_HREF})`, host);
    openLinkMenu("Docs");

    fireEvent.click(
      screen.getByRole("menuitem", { name: "Open in External Browser" }),
    );

    await waitFor(() => {
      expect(host.openedExternalLinks).toEqual([DOCS_HREF]);
    });
    expect(openTab).not.toHaveBeenCalled();
  });

  it("opens the link in-app from Open in Browser, even when the setting says external", async () => {
    useSettingsStore.setState({
      linkOpen: {
        default: "external",
        markdown: "external",
        terminal: "external",
        github: "external",
        image: "external",
      },
    });
    const host = createRunnerHost();
    renderMarkdownWithBrowserRouting(`[Docs](${DOCS_HREF})`, host);
    openLinkMenu("Docs");

    fireEvent.click(screen.getByRole("menuitem", { name: "Open in Browser" }));

    await waitFor(() => {
      expect(openTab).toHaveBeenCalledWith(null, DOCS_HREF);
    });
    expect(host.openedExternalLinks).toEqual([]);
  });

  // A slow file-link lookup must not land over the page the user just chose
  // to open, so the menu's open items supersede it exactly as a plain click
  // does. Copy Link opens nothing, so it must leave a pending lookup alone.
  function renderLinkMenuWithSupersedeSpy() {
    const supersedePendingFileLink = vi.fn<() => void>();
    renderMarkdownWithBrowserRoutingAndLinkPolicy(
      `[Docs](${DOCS_HREF})`,
      createRunnerHost(),
      { openFileLink: vi.fn(() => true), supersedePendingFileLink },
    );
    openLinkMenu("Docs");
    return supersedePendingFileLink;
  }

  it.each(["Open in Browser", "Open in External Browser"])(
    "%s supersedes a pending file link",
    (itemName) => {
      const supersedePendingFileLink = renderLinkMenuWithSupersedeSpy();

      fireEvent.click(screen.getByRole("menuitem", { name: itemName }));

      expect(supersedePendingFileLink).toHaveBeenCalledTimes(1);
    },
  );

  it("Copy Link leaves a pending file link alone", async () => {
    const writeText = stubClipboard();
    const supersedePendingFileLink = renderLinkMenuWithSupersedeSpy();

    fireEvent.click(screen.getByRole("menuitem", { name: "Copy Link" }));

    // Wait for the copy to land so the spy is read after the item has run.
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(DOCS_HREF);
    });
    expect(supersedePendingFileLink).not.toHaveBeenCalled();
  });

  it("copies the link from Copy Link without a success toast", async () => {
    const writeText = stubClipboard();
    renderMarkdown(`[Docs](${DOCS_HREF})`, createRunnerHost());
    openLinkMenu("Docs");

    fireEvent.click(screen.getByRole("menuitem", { name: "Copy Link" }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(DOCS_HREF);
    });
    // The menu closing is the feedback; a toast on top would be noise.
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  describe("with a text selection", () => {
    afterEach(() => {
      window.getSelection()?.removeAllRanges();
    });

    function requireTextNode(node: Node | null): Text {
      if (!(node instanceof Text)) throw new Error("Expected a text node.");
      return node;
    }

    function selectRange(range: Range): void {
      const selection = window.getSelection();
      if (selection === null) throw new Error("Expected a document selection.");
      selection.removeAllRanges();
      selection.addRange(range);
    }

    function renderLinkInParagraph(): HTMLAnchorElement {
      renderMarkdown(
        `Read the [Docs](${DOCS_HREF}) before you start.`,
        createRunnerHost(),
      );
      const link = screen.getByRole("link", { name: "Docs" });
      if (!(link instanceof HTMLAnchorElement)) {
        throw new Error("Expected an anchor.");
      }
      return link;
    }

    it("leaves the OS menu when the selection runs past the link", () => {
      const link = renderLinkInParagraph();
      const range = document.createRange();
      range.setStart(requireTextNode(link.firstChild), 0);
      range.setEnd(requireTextNode(link.nextSibling), " before".length);
      selectRange(range);

      // The app menu would default-prevent the event and hide the OS menu,
      // which is the one that offers Copy for the wider selection.
      const osMenuAllowed = fireEvent.contextMenu(link);

      expect(osMenuAllowed).toBe(true);
      expect(screen.queryAllByRole("menuitem")).toEqual([]);
    });

    it("still opens the menu when the selection is inside the link", () => {
      const link = renderLinkInParagraph();
      const range = document.createRange();
      range.setStart(requireTextNode(link.firstChild), 1);
      range.setEnd(requireTextNode(link.firstChild), "Docs".length);
      selectRange(range);

      fireEvent.contextMenu(link);

      expect(
        screen.getAllByRole("menuitem").map((item) => item.textContent),
      ).toContain("Copy Link");
    });
  });

  it("leaves the OS menu on a touch device, where long-press already offers one", () => {
    // The app menu's Radix trigger disables the native long-press callout, so a
    // coarse pointer must get the plain anchor and keep the OS menu.
    stubCoarsePointer();
    renderMarkdownWithBrowserRouting(
      `[Docs](${DOCS_HREF})`,
      createRunnerHost(),
    );

    const osMenuAllowed = fireEvent.contextMenu(
      screen.getByRole("link", { name: "Docs" }),
    );

    expect(osMenuAllowed).toBe(true);
    expect(screen.queryAllByRole("menuitem")).toEqual([]);
  });

  it.each([
    ["a local file link", "[App](src/app.ts)", "App"],
    ["a mailto link", "[Mail](mailto:someone@example.com)", "Mail"],
  ])("keeps the OS menu for %s", (_name, markdown, linkName) => {
    renderMarkdownWithBrowserRouting(markdown, createRunnerHost());
    const link = screen.getByRole("link", { name: linkName });

    // Radix prevents the event once its menu opens, which is what would keep
    // the OS menu from showing; a link with no app menu leaves it alone.
    const osMenuAllowed = fireEvent.contextMenu(link);

    expect(osMenuAllowed).toBe(true);
    expect(screen.queryAllByRole("menuitem")).toEqual([]);
  });
});

/**
 * The rendered anchor, addressed as an element. `getByRole("link")` is the
 * usual query, but an anchor whose href the transform emptied loses its `link`
 * role - and that anchor is exactly what the reload cases assert against.
 */
function requireAnchor(container: HTMLElement): HTMLAnchorElement {
  const anchor = container.querySelector("a");
  if (anchor === null) throw new Error("Expected a rendered anchor.");
  return anchor;
}

function readNeutralToastOptions(): ExternalToast {
  const call = neutralToast.mock.lastCall;
  if (call === undefined || call[1] === undefined) {
    throw new Error("Expected neutral toast options.");
  }
  return call[1];
}

// The real render order: react-markdown runs `markdownUrlTransform` on the
// href first, then the anchor classifies the result. Driving the drive-letter
// cases through this composition (not `classifyHref` alone) keeps the Windows
// branch honest: `defaultUrlTransform` would empty `C:` as an unsafe scheme, so
// a regression in the transform bypass surfaces here instead of passing green.
function classifyRenderedHref(rawHref: string) {
  return classifyHref(markdownUrlTransform(rawHref, "href"));
}

describe("classifyHref", () => {
  it("parses a trailing line off a file path", () => {
    expect(classifyHref("/a/b.ts:1177")).toEqual({
      kind: "file",
      path: "/a/b.ts",
      line: 1177,
      col: null,
    });
  });

  it("parses a trailing line and column off a file path", () => {
    expect(classifyHref("/a/b.ts:1177:5")).toEqual({
      kind: "file",
      path: "/a/b.ts",
      line: 1177,
      col: 5,
    });
  });

  it.each([
    ["src/auth.ts#L42", 42, null],
    ["src/auth.ts#L42C5", 42, 5],
    ["src/auth.ts#L42-L60", 42, null],
    ["src/auth.ts#L42C5-L60C8", 42, 5],
    ["src/auth.ts#L42-60", 42, null],
    ["src/auth.ts:42-60", 42, null],
    ["src/auth.ts:42:5-60:8", 42, 5],
    ["src/auth.ts:42#usage", 42, null],
    ["src/auth.ts#usage", null, null],
    ["src/auth.ts#L0", null, null],
    ["src/auth.ts#Lines", null, null],
  ])("reads the line %s names", (href, line, col) => {
    expect(classifyRenderedHref(href)).toEqual({
      kind: "file",
      path: "src/auth.ts",
      line,
      col,
    });
  });

  it("reads a GitHub line off a Windows drive path and a file URL", () => {
    const target = { kind: "file", path: "C:/x/f.ts", line: 42, col: null };
    expect(classifyRenderedHref("C:/x/f.ts#L42-L60")).toEqual(target);
    expect(classifyRenderedHref("file:///C:/x/f.ts#L42")).toEqual(target);
  });

  it("leaves a file path without a trailing location unchanged", () => {
    expect(classifyHref("/a/b.ts")).toEqual({
      kind: "file",
      path: "/a/b.ts",
      line: null,
      col: null,
    });
  });

  it("survives the url transform for a backslash Windows drive path", () => {
    // The transform passes the drive href through unchanged; `classifyHref`
    // routes the single-letter scheme as a native file path (backslashes kept).
    expect(classifyRenderedHref("C:\\Users\\x\\f.ts")).toEqual({
      kind: "file",
      path: "C:\\Users\\x\\f.ts",
      line: null,
      col: null,
    });
  });

  it("survives the url transform for a forward-slash Windows drive path", () => {
    expect(classifyRenderedHref("C:/Users/x/f.ts")).toEqual({
      kind: "file",
      path: "C:/Users/x/f.ts",
      line: null,
      col: null,
    });
  });

  it("preserves a trailing line:col on a Windows drive path through the transform", () => {
    expect(classifyRenderedHref("C:\\Users\\x\\f.ts:1177:5")).toEqual({
      kind: "file",
      path: "C:\\Users\\x\\f.ts",
      line: 1177,
      col: 5,
    });
  });

  it("still resolves a file:// drive URL through the transform unchanged", () => {
    expect(classifyRenderedHref("file:///C:/x/f.ts")).toEqual({
      kind: "file",
      path: "C:/x/f.ts",
      line: null,
      col: null,
    });
  });

  it("still parses a trailing line off a POSIX path through the transform", () => {
    expect(classifyRenderedHref("/abs/path/f.ts:1177")).toEqual({
      kind: "file",
      path: "/abs/path/f.ts",
      line: 1177,
      col: null,
    });
  });

  it("keeps an http host:port external and untouched", () => {
    expect(classifyHref("http://x:8080")).toEqual({
      kind: "external",
      url: "http://x:8080",
    });
  });

  it("only strips a trailing location, never a mid-path colon", () => {
    expect(classifyHref("/a/b:c/d.ts")).toEqual({
      kind: "file",
      path: "/a/b:c/d.ts",
      line: null,
      col: null,
    });
  });

  it("decodes percent-encoded separators and spaces out of a rendered path", () => {
    // remark percent-encodes the link destination before the anchor sees it, so
    // a native Windows path arrives as `C:%5C…%20…`. The surface policy resolves
    // against a real filesystem and needs the decoded form.
    expect(classifyRenderedHref("C:%5CUsers%5CTraycer%20Dev%5Capp.ts")).toEqual(
      {
        kind: "file",
        path: String.raw`C:\Users\Traycer Dev\app.ts`,
        line: null,
        col: null,
      },
    );
    expect(classifyRenderedHref("/Users/them%20dev/app.ts:12")).toEqual({
      kind: "file",
      path: "/Users/them dev/app.ts",
      line: 12,
      col: null,
    });
  });

  it("decodes reserved characters in a filename without reading them as syntax", () => {
    // `#` and `:` are reserved, so `decodeURI` would leave them encoded and hand
    // the surface policy a path no filesystem has. Splitting the fragment and
    // the `:line[:col]` suffix off the ENCODED href is what keeps the decoded
    // `%23` from being taken as a fragment and the decoded `%3A` as a location.
    expect(classifyHref("/notes/release%231%3A2.md")).toEqual({
      kind: "file",
      path: "/notes/release#1:2.md",
      line: null,
      col: null,
    });
    expect(classifyHref("/notes/release%231%3A2.md:12:3")).toEqual({
      kind: "file",
      path: "/notes/release#1:2.md",
      line: 12,
      col: 3,
    });
  });

  it("rejects a degenerate location-only href with no file path", () => {
    // `:99` has a trailing line but no file in front of it. Reject at the
    // source as `ignore` (the click is still `preventDefault`ed) rather than
    // emitting an empty-path file link.
    expect(classifyHref(":99")).toEqual({ kind: "ignore" });
  });

  it("rejects a degenerate zero-line location-only href", () => {
    expect(classifyHref(":0")).toEqual({ kind: "ignore" });
  });

  it("drops a non-positive line target but still opens the file", () => {
    // A `:0` suffix on a real path is not a valid 1-based location: open the
    // file without a target instead of passing line 0 to a downstream clamp.
    expect(classifyHref("/a/b.ts:0")).toEqual({
      kind: "file",
      path: "/a/b.ts",
      line: null,
      col: null,
    });
  });
});
