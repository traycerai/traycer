import { useEffect, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  disposeBridges,
  realBridge,
} from "@/components/canvas-artifact/__tests__/canvas-edit-test-support";
import type { SandboxFrameProps } from "@/components/sandbox/sandbox-frame";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import type { ArtifactManifest } from "@/lib/sandbox/artifact-serving";
import type {
  SandboxArtifactLink,
  SandboxBridgeHost,
} from "@/lib/sandbox/bridge-host";
import { HtmlArtifactLinkContext } from "@/components/html-artifact/html-artifact-link-context";

/**
 * The page is a sandboxed iframe on a custom scheme, which jsdom will not
 * load, so this keeps the props the frame was last given and lets a test play
 * the part of the served document. Both halves of the contract are there: what
 * the document reports, and what the frame is asked for next — which is the
 * only way to see a retry, since the reader asks for the SAME page again and
 * the ask therefore shows up in `visit` rather than in `path`.
 */
const frames = vi.hoisted(() => ({
  latest: null as SandboxFrameProps | null,
  bridge: null as SandboxBridgeHost | null,
  toast: vi.fn(),
}));

vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: (props: SandboxFrameProps) => {
    frames.latest = props;
    const { onBridge } = props;
    // A test that wants the page told its mode installs a bridge first.
    useEffect(() => {
      if (frames.bridge !== null) onBridge?.(frames.bridge);
    }, [onBridge]);
    return (
      <div
        data-testid="page-frame"
        data-path={props.pageNavigation?.path}
        data-mode={props.displayMode}
      />
    );
  },
}));

vi.mock("sonner", () => ({ toast: frames.toast }));

import { ArtifactExpansion } from "@/components/artifacts/artifact-expansion";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { TileBarSlotContext } from "@/components/epic-canvas/mobile/tile-bar-slot-context";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  ArtifactPagesFrame,
  type ProvenPage,
} from "@/components/html-artifact/artifact-pages-frame";

function manifestOf(pages: readonly string[]): ArtifactManifest {
  const files: Record<string, ArtifactManifest["files"][string]> = {};
  for (const page of pages) {
    files[page] = {
      sha256: `sha-${page}`,
      byteLength: 10,
      mediaType: "text/html; charset=utf-8",
      status: "published",
    };
  }
  return { files };
}

interface PagesOptions {
  /** Every page of the artifact. */
  readonly pages: readonly string[];
  /** `null` takes the first of `pages`. */
  readonly entryPath: string | null;
  /** `null` fills the tile; a number is a row in the chat. */
  readonly height: number | null;
  /** The caller's rows for the chip's "More actions" menu. */
  readonly menuItems: ReactNode;
  /** The comment tool. An artifact page on show is put into it. */
  readonly commenting: boolean;
  /** Layers over the page. The frame shows them on every page it is given. */
  readonly overlay: ReactNode;
  /** What the frame reports as the page comments go on. */
  readonly onCommentPage: ((page: ProvenPage | null) => void) | null;
  /** What the surface around the frame provides to open a page's link; `null` provides none. */
  readonly openArtifactLink:
    | ((link: SandboxArtifactLink, documentSignal: AbortSignal) => void)
    | null;
  /** The artifact whose reader finds their place again when it is shown again. */
  readonly keepPlaceFor: string | undefined;
  /** The phone tile's own bar, where a one-page artifact puts its controls. */
  readonly barSlot: HTMLElement | null;
}

const FILLING_ONE_PAGE: PagesOptions = {
  pages: ["index.html"],
  entryPath: null,
  height: null,
  menuItems: undefined,
  commenting: false,
  overlay: null,
  onCommentPage: null,
  openArtifactLink: null,
  keepPlaceFor: undefined,
  barSlot: null,
};

function renderPages(overrides: Partial<PagesOptions>) {
  const options = { ...FILLING_ONE_PAGE, ...overrides };
  const frame = (
    // The frame is not a surface on its own: every call site renders it inside
    // the expansion that raises it, and that is what its Expand toggle asks.
    <ArtifactExpansion title="Report" commentsInline>
      <ArtifactPagesFrame
        source={{
          kind: "artifact",
          artifactId: "artifact-a1",
          treePath: "site",
          entryPath: options.entryPath ?? options.pages[0],
          manifest: manifestOf(options.pages),
          // Never called: the frame that would mount a server is the stand-in
          // above. What a refused read SERVES is the artifact server's own
          // test.
          readSpan: () => Promise.resolve({ unavailable: "failed" }),
          resolveOutsideReference: () => null,
        }}
        title="Report"
        className=""
        height={options.height}
        commenting={options.commenting}
        onSize={() => undefined}
        onStatus={() => undefined}
        onBridge={null}
        onTextSelection={null}
        onFrame={null}
        onCommentPage={options.onCommentPage}
        overlay={options.overlay}
        sourceEquivalent={undefined}
        menuItems={options.menuItems}
        keepPlaceFor={options.keepPlaceFor}
      />
    </ArtifactExpansion>
  );
  const wrap = (paneVisible: boolean, tabSelected: boolean) => {
    const withVisibility = (
      <PaneVisibilityContext value={paneVisible}>
        <TabBodySelectedContext value={tabSelected}>
          <TileBarSlotContext value={options.barSlot}>
            {frame}
          </TileBarSlotContext>
        </TabBodySelectedContext>
      </PaneVisibilityContext>
    );
    return options.openArtifactLink === null ? (
      withVisibility
    ) : (
      <HtmlArtifactLinkContext value={options.openArtifactLink}>
        {withVisibility}
      </HtmlArtifactLinkContext>
    );
  };
  const rendered = render(wrap(true, true));
  const setVisibility = (next: {
    readonly paneVisible: boolean;
    readonly tabSelected: boolean;
  }): void => {
    rendered.rerender(wrap(next.paneVisible, next.tabSelected));
  };
  const navigation = (): NonNullable<SandboxFrameProps["pageNavigation"]> => {
    const value = frames.latest?.pageNavigation ?? null;
    if (value === null) throw new Error("expected a page navigation");
    return value;
  };
  /** What the served document reports, committed before the test looks. */
  const report = (
    what: (
      navigation: NonNullable<SandboxFrameProps["pageNavigation"]>,
    ) => void,
  ): void => {
    act(() => what(navigation()));
  };
  return { navigation, report, setVisibility };
}

const UNREACHABLE = "Couldn't load this page from its host.";
const MISSING = "This page is not in the artifact.";
const UNCOMMENTABLE = "Comments can't be added on this page.";

afterEach(() => {
  cleanup();
  disposeBridges();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  frames.toast.mockClear();
  frames.latest = null;
  frames.bridge = null;
  disposeBridges();
});

describe("a served page the host would not hand over", () => {
  /**
   * The defect: the shell answers an unreadable artifact body with its error
   * status, whose body is the wire reason, and the frame renders that — the
   * reader is shown the bare word "failed" where the page should be.
   */
  it("says the page could not be loaded, and names where from", () => {
    const { report } = renderPages({});

    report((navigation) => navigation.onPageUnreachable());

    expect(screen.getByText(UNREACHABLE)).toBeTruthy();
  });

  /**
   * Retry has to ask for the page the reader wanted, not send them home: the
   * page that failed is usually the entry page, so Home is the same broken
   * document. `visit` is what carries the ask, because `path` has not changed.
   */
  it("asks for the same page again on Retry, and clears the overlay", async () => {
    const user = userEvent.setup();
    const { navigation, report } = renderPages({});
    // Off the entry page first, which is what lets this tell Retry from Home:
    // on the entry page the two are indistinguishable - Home's path, empty
    // back stack and bumped visit are all what Retry leaves behind.
    report((page) => page.onNavigate("report.html"));
    report((page) => page.onPageUnreachable());
    const before = navigation();

    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(navigation().path).toBe("report.html");
    expect(navigation().visit).toBe(before.visit + 1);
    expect(screen.queryByText(UNREACHABLE)).toBeNull();
  });

  /**
   * A page the folder LACKS and a page whose bytes did not arrive are
   * different answers, and the reader gets a different sentence and a
   * different offer for each. One load has one answer, so the second report
   * must displace the first rather than stack a second overlay over it.
   */
  it("replaces the missing-page answer when a later load is unreachable instead", () => {
    const { report } = renderPages({});

    report((page) => page.onPageMissing());
    expect(screen.getByText(MISSING)).toBeTruthy();

    report((page) => page.onPageUnreachable());

    expect(screen.getByText(UNREACHABLE)).toBeTruthy();
    expect(screen.queryByText(MISSING)).toBeNull();
    expect(screen.queryByRole("button", { name: "Go home" })).toBeNull();
  });

  it("says the page could not be loaded while the artifact's entry page has not arrived", () => {
    const { report } = renderPages({
      pages: ["report.html"],
      entryPath: "index.html",
    });

    report((page) => page.onPageMissing());

    expect(screen.getByText(UNREACHABLE)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText(MISSING)).toBeNull();
  });

  it("clears the overlay once a page does load", () => {
    const { report } = renderPages({});
    report((page) => page.onPageUnreachable());
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();

    report((page) => page.onNavigate("index.html"));

    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });
});

const TWO_PAGES = ["index.html", "report.html"];

function button(name: string): HTMLButtonElement {
  const found = screen.getByRole("button", { name });
  if (!(found instanceof HTMLButtonElement)) {
    throw new Error(`${name} is not a button`);
  }
  return found;
}

function openMoreActions(): void {
  // Radix opens the menu on pointerdown, not on the click event.
  fireEvent.pointerDown(button("More actions"), { button: 0 });
}

function menuItemNames(): string[] {
  return screen.getAllByRole("menuitem").map((item) => item.textContent.trim());
}

function frameProps(): SandboxFrameProps {
  if (frames.latest === null) throw new Error("expected a mounted frame");
  return frames.latest;
}

it("opens the current page over the task and keeps the reader's place on Escape", async () => {
  const user = userEvent.setup();
  const { report } = renderPages({ pages: TWO_PAGES });
  report((page) => page.onNavigate("report.html"));
  await user.click(button("Expand"));
  const dialog = screen.getByRole("dialog", { name: "Report" });
  const expandedFrame = within(dialog).getByTestId("page-frame");
  expect(expandedFrame.getAttribute("data-path")).toBe("report.html");
  expect(expandedFrame.getAttribute("data-mode")).toBe("fullscreen");
  expect(within(dialog).queryByRole("button", { name: "Expand" })).toBeNull();
  const back = within(dialog).getByRole("button", { name: "Back" });
  const home = within(dialog).getByRole("button", { name: "Home" });
  expect(back.hasAttribute("disabled")).toBe(false);
  await user.click(home);
  expect(
    within(dialog).getByTestId("page-frame").getAttribute("data-path"),
  ).toBe("index.html");
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  // One surface, raised and lowered again: the page the reader moved to while
  // it was up is the page waiting for them afterwards. The expanded view used
  // to be a second frame with its own history, which is exactly why it also
  // had its own, emptier set of controls.
  await waitFor(() => expect(document.activeElement).toBe(button("Expand")));
  const inlineFrame = screen.getByTestId("page-frame");
  expect(inlineFrame.getAttribute("data-path")).toBe("index.html");
  expect(inlineFrame.getAttribute("data-mode")).toBe("inline");
});

it("closes on the first Escape immediately after opening and restores focus", async () => {
  const user = userEvent.setup();
  renderPages({});
  await user.click(button("Expand"));
  expect(screen.getByRole("dialog", { name: "Report" })).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  // Expand stands down while the surface is up and returns with it, so this is
  // the restored control rather than the node that was clicked.
  await waitFor(() => expect(document.activeElement).toBe(button("Expand")));
});

describe("the floating controls chip", () => {
  it("asks the page for a typed zoom level, and shows the level the page then reports", () => {
    renderPages({});
    const bridge = realBridge();
    const setHtmlView = vi.spyOn(bridge, "setHtmlView");
    act(() => frameProps().onBridge?.(bridge));
    act(() => frameProps().onStatus("ready"));
    setHtmlView.mockClear();
    const zoomLevel = screen.getByLabelText<HTMLInputElement>("Zoom level");

    fireEvent.change(zoomLevel, { target: { value: "150" } });
    fireEvent.keyDown(zoomLevel, { key: "Enter" });

    expect(setHtmlView).toHaveBeenCalledTimes(1);
    expect(setHtmlView).toHaveBeenCalledWith({
      enabled: true,
      scale: 1.5,
      commenting: false,
    });
    // The field follows the page, not the draft: it reads 100% until the page reports 1.5.
    expect(zoomLevel.value).toBe("100%");
    act(() => frameProps().onHtmlZoom?.(1.5));
    expect(zoomLevel.value).toBe("150%");
  });

  it("offers no Back or Home on an artifact with one page", () => {
    renderPages({});

    expect(
      screen.getByRole("toolbar", { name: "HTML artifact controls" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Home" })).toBeNull();
  });

  it("offers Back and Home from the first page of an artifact with several, both disabled on the entry page", () => {
    renderPages({ pages: TWO_PAGES });

    expect(button("Back").disabled).toBe(true);
    expect(button("Home").disabled).toBe(true);
  });

  it("keeps a way out on a one-page artifact whose link led to a page it lacks", () => {
    const { report } = renderPages({});

    report((page) => page.onNavigate("gone.html"));
    report((page) => page.onPageMissing());

    expect(button("Back").disabled).toBe(false);
    expect(button("Home").disabled).toBe(false);
  });

  it("enables Back and Home away from the entry page, and disables both again on return", async () => {
    const user = userEvent.setup();
    const { navigation, report } = renderPages({ pages: TWO_PAGES });

    report((page) => page.onNavigate("report.html"));

    expect(button("Back").disabled).toBe(false);
    expect(button("Home").disabled).toBe(false);

    await user.click(button("Back"));

    expect(navigation().path).toBe("index.html");
    expect(button("Back").disabled).toBe(true);
    expect(button("Home").disabled).toBe(true);
  });
});

describe("the page's name in a phone's row", () => {
  it("takes a title the page reports later, and goes back to the file's name on an empty one", () => {
    vi.stubGlobal("innerWidth", 390);
    const { report } = renderPages({
      pages: ["index.html", "q3-findings.html"],
    });
    report((page) => page.onNavigate("q3-findings.html"));
    const row = screen.getByRole("toolbar", {
      name: "HTML artifact controls",
    });
    expect(within(row).getByText("Q3 findings")).toBeTruthy();

    act(() => frameProps().onHtmlTitle?.("Revenue by region"));
    expect(within(row).getByText("Revenue by region")).toBeTruthy();

    act(() => frameProps().onHtmlTitle?.(""));
    expect(within(row).getByText("Q3 findings")).toBeTruthy();
  });
});

describe("Expand in the mobile layout", () => {
  it("is not offered on a phone HTML tile (multi-page or single-page)", () => {
    vi.stubGlobal("innerWidth", 390);
    const barSlot = document.createElement("div");
    document.body.append(barSlot);

    renderPages({ pages: TWO_PAGES });
    expect(screen.queryByRole("button", { name: "Expand" })).toBeNull();
    cleanup();

    renderPages({ barSlot });
    expect(screen.queryByRole("button", { name: "Expand" })).toBeNull();
    expect(
      within(barSlot).queryByRole("button", { name: "Expand" }),
    ).toBeNull();
  });

  it("raises an inline phone preview and keeps its expanded controls inside the dialog instead of a tile bar slot", async () => {
    vi.stubGlobal("innerWidth", 390);
    const user = userEvent.setup();
    const barSlot = document.createElement("div");
    document.body.append(barSlot);
    renderPages({ height: 240, barSlot });
    const frame = screen.getByTestId("page-frame");

    await user.click(screen.getByRole("button", { name: "Expand" }));

    const dialog = screen.getByRole("dialog", { name: "Report" });
    // The tile bar sits outside the modal behind an inert document, so nothing
    // from the raised card may portal into it.
    expect(barSlot.childElementCount).toBe(0);
    expect(
      within(dialog).getByRole("button", { name: "More actions" }),
    ).toBeTruthy();
    expect(within(dialog).getByTestId("page-frame")).toBe(frame);

    await user.click(within(dialog).getByRole("button", { name: "Close" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Expand" }),
      ),
    );
  });
});

describe("the reader's place across a reload", () => {
  const PLACE = {
    top: 1200,
    left: 0,
    anchor: { tag: "H2", text: "Findings", offset: 40 },
  };

  /** A page that proves itself on `path` with the bridge ready, as a load does. */
  function load(
    report: (
      what: (
        navigation: NonNullable<SandboxFrameProps["pageNavigation"]>,
      ) => void,
    ) => void,
    path: string,
  ): void {
    report((page) => page.onNavigate(path));
    act(() => frameProps().onStatus("ready"));
  }

  it("opens the document that replaces a page where the reader was on it", () => {
    const { report } = renderPages({ pages: TWO_PAGES });
    const bridge = realBridge();
    const restore = vi.spyOn(bridge, "restoreHtmlScroll");
    act(() => frameProps().onBridge?.(bridge));
    load(report, "index.html");
    act(() => frameProps().onHtmlScroll?.(PLACE));

    load(report, "index.html");

    expect(restore).toHaveBeenCalledExactlyOnceWith(PLACE, {
      onlyIfAtTop: false,
    });
  });

  it("opens a page the reader left and came back to at its top", () => {
    const { report } = renderPages({ pages: TWO_PAGES });
    const bridge = realBridge();
    const restore = vi.spyOn(bridge, "restoreHtmlScroll");
    act(() => frameProps().onBridge?.(bridge));
    load(report, "index.html");
    act(() => frameProps().onHtmlScroll?.(PLACE));

    load(report, "report.html");
    load(report, "index.html");

    expect(restore).not.toHaveBeenCalled();
  });

  it("restores scroll with onlyIfAtTop when pane visibility returns", () => {
    const { report, setVisibility } = renderPages({ pages: TWO_PAGES });
    const bridge = realBridge();
    const restore = vi.spyOn(bridge, "restoreHtmlScroll");
    act(() => frameProps().onBridge?.(bridge));
    load(report, "index.html");
    act(() => frameProps().onHtmlScroll?.(PLACE));

    setVisibility({ paneVisible: false, tabSelected: true });
    // A zero-scroll report while the pane is hidden must not overwrite the saved place.
    act(() => frameProps().onHtmlScroll?.({ top: 0, left: 0, anchor: null }));
    expect(restore).not.toHaveBeenCalled();

    setVisibility({ paneVisible: true, tabSelected: true });
    expect(restore).toHaveBeenCalledExactlyOnceWith(PLACE, {
      onlyIfAtTop: true,
    });
  });

  it("restores scroll with onlyIfAtTop when tab selection returns", () => {
    const { report, setVisibility } = renderPages({ pages: TWO_PAGES });
    const bridge = realBridge();
    const restore = vi.spyOn(bridge, "restoreHtmlScroll");
    act(() => frameProps().onBridge?.(bridge));
    load(report, "index.html");
    act(() => frameProps().onHtmlScroll?.(PLACE));

    setVisibility({ paneVisible: true, tabSelected: false });
    expect(restore).not.toHaveBeenCalled();

    setVisibility({ paneVisible: true, tabSelected: true });
    expect(restore).toHaveBeenCalledExactlyOnceWith(PLACE, {
      onlyIfAtTop: true,
    });
  });

  it("defers a reload scroll restore while hidden and applies it unconditionally on return", () => {
    const { report, setVisibility } = renderPages({ pages: TWO_PAGES });
    const bridge = realBridge();
    const restore = vi.spyOn(bridge, "restoreHtmlScroll");
    act(() => frameProps().onBridge?.(bridge));
    load(report, "index.html");
    act(() => frameProps().onHtmlScroll?.(PLACE));

    setVisibility({ paneVisible: false, tabSelected: true });
    load(report, "index.html");
    expect(restore).not.toHaveBeenCalled();

    setVisibility({ paneVisible: true, tabSelected: true });
    expect(restore).toHaveBeenCalledExactlyOnceWith(PLACE, {
      onlyIfAtTop: false,
    });
  });

  it("keeps the pre-reload position across an unselected tab reload while still accepting trailing reports before reload", () => {
    const { report, setVisibility } = renderPages({ pages: TWO_PAGES });
    const bridge = realBridge();
    const restore = vi.spyOn(bridge, "restoreHtmlScroll");
    act(() => frameProps().onBridge?.(bridge));
    load(report, "index.html");
    act(() => frameProps().onHtmlScroll?.(PLACE));

    // Switch away within the same pane (paneVisible stays true).
    setVisibility({ paneVisible: true, tabSelected: false });
    const trailing = { top: 1450, left: 0, anchor: PLACE.anchor };
    act(() => frameProps().onHtmlScroll?.(trailing));

    // A reload completes while unselected and the replacement document emits a
    // scroll report (e.g. from zoom adjustment) before the deferred restore.
    load(report, "index.html");
    act(() => frameProps().onHtmlScroll?.({ top: 60, left: 0, anchor: null }));
    expect(restore).not.toHaveBeenCalled();

    setVisibility({ paneVisible: true, tabSelected: true });
    expect(restore).toHaveBeenCalledExactlyOnceWith(trailing, {
      onlyIfAtTop: false,
    });
  });
});

describe("an artifact shown again on a version with fewer pages", () => {
  it("goes Back past the pages the version lacks, and never to the page on show", async () => {
    const user = userEvent.setup();
    const before = renderPages({
      pages: ["index.html", "report.html", "extra.html"],
      keepPlaceFor: "kept-artifact",
    });
    before.report((page) => page.onNavigate("report.html"));
    before.report((page) => page.onNavigate("extra.html"));
    before.report((page) => page.onNavigate("report.html"));
    cleanup();

    const { navigation } = renderPages({
      pages: ["index.html", "report.html"],
      keepPlaceFor: "kept-artifact",
    });
    expect(navigation().path).toBe("report.html");
    await user.click(button("Back"));

    expect(navigation().path).toBe("index.html");
    expect(button("Back").disabled).toBe(true);
  });
});

describe("the More actions menu", () => {
  it("keeps Actual size for a page that fills its tile, enabled only once the page is ready and off 100%", () => {
    renderPages({});
    openMoreActions();
    const actualSize = (): string | null =>
      screen
        .getByRole("menuitem", { name: "Actual size" })
        .getAttribute("aria-disabled");
    expect(actualSize()).toBe("true");

    act(() => frameProps().onStatus("ready"));
    expect(actualSize()).toBe("true");

    act(() => frameProps().onHtmlZoom?.(1.2));
    expect(actualSize()).toBeNull();

    // The readout rounds, so a scale that reads 100% is at actual size.
    act(() => frameProps().onHtmlZoom?.(1.004));
    expect(actualSize()).toBe("true");
  });

  it("lists the caller's rows after Actual size", () => {
    renderPages({
      menuItems: <DropdownMenuItem>Download</DropdownMenuItem>,
    });

    openMoreActions();

    // The item's text starts with its "1:1" glyph.
    expect(menuItemNames()).toEqual([
      expect.stringContaining("Actual size"),
      "Download",
    ]);
  });

  it("offers neither zoom nor a menu in the chat, where the row has a fixed height", () => {
    renderPages({ pages: TWO_PAGES, height: 240 });

    const toolbar = screen.getByRole("toolbar", {
      name: "HTML artifact controls",
    });
    expect(
      within(toolbar).getByRole("button", { name: "Expand" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Zoom in" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Zoom out" })).toBeNull();
  });

  it("holds only the caller's rows in the chat", () => {
    renderPages({
      pages: TWO_PAGES,
      height: 240,
      menuItems: <DropdownMenuItem>Download</DropdownMenuItem>,
    });

    openMoreActions();

    expect(menuItemNames()).toEqual(["Download"]);
  });
});

describe("the room a filling page keeps for the controls", () => {
  /**
   * jsdom lays nothing out and its observer never reports, so this declares
   * the layout (the chip sits 8px down and is 30px tall) and gives the page
   * the observer a browser has: it reports once as it starts observing, and
   * again when told the chip changed size.
   */
  function layOutControlsChip(): { readonly growTo: (height: number) => void } {
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockReturnValue(8);
    const chipHeight = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockReturnValue(30);
    const observing = new Set<ReportingResizeObserver>();
    class ReportingResizeObserver implements ResizeObserver {
      private readonly callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
      }
      observe(): void {
        observing.add(this);
        this.report();
      }
      unobserve(): void {}
      disconnect(): void {
        observing.delete(this);
      }
      report(): void {
        this.callback([], this);
      }
    }
    vi.stubGlobal("ResizeObserver", ReportingResizeObserver);
    return {
      growTo: (height) => {
        chipHeight.mockReturnValue(height);
        act(() => {
          for (const observer of observing) observer.report();
        });
      },
    };
  }

  it("is the chip's bottom edge, so the page opens clear of it", () => {
    layOutControlsChip();

    renderPages({});

    expect(frameProps().pageInsetTop).toBe(38);
  });

  it("follows the chip when its controls wrap onto another row", () => {
    const layout = layOutControlsChip();
    renderPages({});

    layout.growTo(66);

    expect(frameProps().pageInsetTop).toBe(74);
  });

  it("keeps the last measured inset when the chip collapses to zero height under display:none", () => {
    const layout = layOutControlsChip();
    renderPages({});
    expect(frameProps().pageInsetTop).toBe(38);

    layout.growTo(0);

    expect(frameProps().pageInsetTop).toBe(38);
  });

  it("is none in the chat, where the toolbar has its own row above the page", () => {
    layOutControlsChip();

    renderPages({ pages: TWO_PAGES, height: 240 });

    expect(frameProps().pageInsetTop).toBe(0);
  });

  // A narrow window lays the chip out in flow above the frame (its `max-md`
  // classes), so it covers nothing there.
  it("is none on a narrow window, where the chip sits above the page", () => {
    vi.stubGlobal("innerWidth", 480);
    layOutControlsChip();

    renderPages({});

    expect(frameProps().pageInsetTop).toBe(0);
  });
});

const COMMENT_OVERLAY = <div data-testid="comment-overlay">Comment tools</div>;

/** Records each page the frame says comments go on. */
function watchCommentPage(): {
  readonly record: (page: ProvenPage | null) => void;
  readonly last: () => ProvenPage | null;
} {
  const reports: (ProvenPage | null)[] = [];
  return {
    record: (page) => {
      reports.push(page);
    },
    last: () => reports.at(-1) ?? null,
  };
}

describe("commenting on an artifact page", () => {
  it("reports each artifact page that proves itself", () => {
    const watched = watchCommentPage();
    const { report } = renderPages({
      pages: TWO_PAGES,
      commenting: true,
      overlay: COMMENT_OVERLAY,
      onCommentPage: watched.record,
    });

    // Nothing has proved itself yet, so comments have no page.
    expect(watched.last()).toBeNull();

    report((page) => {
      page.onNavigate("index.html");
      frameProps().onStatus("ready");
    });
    const entry = watched.last();
    expect(entry?.path).toBe("index.html");
    expect(screen.getByTestId("comment-overlay")).toBeTruthy();
    expect(screen.queryByText(UNCOMMENTABLE)).toBeNull();

    report((page) => {
      page.onNavigate("report.html");
      frameProps().onStatus("ready");
    });

    // The overlay belongs to the caller now: a sub page does not lose it,
    // and it is a page comments can go on.
    const sub = watched.last();
    expect(sub?.path).toBe("report.html");
    expect(sub).not.toBe(entry);
    expect(screen.getByTestId("comment-overlay")).toBeTruthy();

    report((page) => {
      page.onNavigate("index.html");
      frameProps().onStatus("ready");
    });

    // A fresh object per document, so a page loaded again is not the one
    // that was on show before.
    const again = watched.last();
    expect(again?.path).toBe("index.html");
    expect(again).not.toBe(entry);
  });

  it("does not show the comment notice on a sub-page when commenting is off", () => {
    const { report } = renderPages({ pages: TWO_PAGES });

    report((page) => {
      page.onNavigate("report.html");
      frameProps().onStatus("ready");
    });

    expect(screen.queryByText(UNCOMMENTABLE)).toBeNull();
    expect(screen.queryByRole("button", { name: "Go home" })).toBeNull();
  });

  it("tells every artifact page to edit, and the page being left stays out of edit", async () => {
    const user = userEvent.setup();
    const bridge = realBridge();
    frames.bridge = bridge;
    const setHtmlView = vi.spyOn(bridge, "setHtmlView");
    const setMode = vi.spyOn(bridge, "setMode");
    const { report } = renderPages({ pages: TWO_PAGES, commenting: true });
    const source = frameProps().source;

    // A proven page names itself before it says ready, as the bridge does.
    report((page) => {
      page.onNavigate("index.html");
      frameProps().onStatus("ready");
    });

    expect(screen.getByRole("button", { name: "Zoom in" })).toBeTruthy();
    expect(setMode).toHaveBeenLastCalledWith("edit");
    expect(setHtmlView).toHaveBeenLastCalledWith({
      enabled: true,
      scale: 1,
      commenting: true,
    });

    report((page) => page.onNavigate("report.html"));

    expect(frameProps().source).toBe(source);
    expect(setMode).toHaveBeenLastCalledWith("edit");
    expect(setHtmlView).toHaveBeenLastCalledWith({
      enabled: true,
      scale: 1,
      commenting: true,
    });

    setMode.mockClear();
    await user.click(button("Back"));

    // Back has moved the request, but the page being left is still the one
    // loaded. It is not put in Edit while the destination proves itself.
    expect(setMode).not.toHaveBeenCalledWith("edit");
    expect(setMode).toHaveBeenLastCalledWith("play");

    report((page) => {
      page.onNavigate("index.html");
      frameProps().onStatus("loading");
      frameProps().onStatus("ready");
    });

    expect(frameProps().source).toBe(source);
    expect(setMode).toHaveBeenLastCalledWith("edit");
    expect(setHtmlView).toHaveBeenLastCalledWith({
      enabled: true,
      scale: 1,
      commenting: true,
    });
  });

  // A page's own link reports where it landed and that it is ready in one go.
  // The new document is told that page's mode, with no stale word from the
  // page it left. Both of the artifact's pages are commentable, so the word
  // the page being left had is already edit.
  it("tells a page reached by its own link that page's mode, and only that", () => {
    const bridge = realBridge();
    frames.bridge = bridge;
    const setMode = vi.spyOn(bridge, "setMode");
    const { report } = renderPages({ pages: TWO_PAGES, commenting: true });
    report((page) => {
      page.onNavigate("index.html");
      frameProps().onStatus("ready");
    });
    report((page) => page.onNavigate("report.html"));
    expect(setMode).toHaveBeenLastCalledWith("edit");
    setMode.mockClear();

    report((page) => {
      page.onNavigate("index.html");
      frameProps().onStatus("loading");
      frameProps().onStatus("ready");
    });

    expect(setMode.mock.calls).toEqual([["edit"]]);
  });
});

describe("a page comments cannot go on", () => {
  function commentingBridge() {
    const bridge = realBridge();
    frames.bridge = bridge;
    return { setMode: vi.spyOn(bridge, "setMode") };
  }

  it("keeps a missing page on its stand-in and out of comment mode", () => {
    const { setMode } = commentingBridge();
    const watched = watchCommentPage();
    const { report } = renderPages({
      pages: TWO_PAGES,
      commenting: true,
      onCommentPage: watched.record,
    });
    report((page) => {
      page.onNavigate("index.html");
      frameProps().onStatus("ready");
    });
    setMode.mockClear();

    report((page) => {
      page.onNavigate("gone.html");
      page.onPageMissing();
    });

    expect(screen.getByText(MISSING)).toBeTruthy();
    expect(screen.queryByText(UNCOMMENTABLE)).toBeNull();
    expect(setMode).toHaveBeenLastCalledWith("play");
    expect(setMode).not.toHaveBeenCalledWith("edit");
    expect(watched.last()).toBeNull();
  });

  it("keeps an unreachable page on its stand-in and out of comment mode", () => {
    const { setMode } = commentingBridge();
    const watched = watchCommentPage();
    const { report } = renderPages({
      pages: TWO_PAGES,
      commenting: true,
      onCommentPage: watched.record,
    });
    report((page) => {
      page.onNavigate("index.html");
      frameProps().onStatus("ready");
    });
    setMode.mockClear();

    report((page) => {
      page.onNavigate("report.html");
      page.onPageUnreachable();
    });

    expect(screen.getByText(UNREACHABLE)).toBeTruthy();
    expect(screen.queryByText(UNCOMMENTABLE)).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(setMode).toHaveBeenLastCalledWith("play");
    expect(setMode).not.toHaveBeenCalledWith("edit");
    expect(watched.last()).toBeNull();
  });

  it("tells a proven page that is not an artifact page to play, and offers home", async () => {
    const user = userEvent.setup();
    const { setMode } = commentingBridge();
    const watched = watchCommentPage();
    const { navigation, report } = renderPages({
      pages: TWO_PAGES,
      commenting: true,
      onCommentPage: watched.record,
    });
    report((page) => {
      page.onNavigate("index.html");
      frameProps().onStatus("ready");
    });
    setMode.mockClear();

    report((page) => {
      page.onNavigate("notes.txt");
      frameProps().onStatus("ready");
    });

    expect(screen.getByText(UNCOMMENTABLE)).toBeTruthy();
    expect(setMode).toHaveBeenLastCalledWith("play");
    expect(setMode).not.toHaveBeenCalledWith("edit");
    expect(watched.last()).toBeNull();

    await user.click(button("Go home"));

    expect(navigation().path).toBe("index.html");
    expect(screen.queryByText(UNCOMMENTABLE)).toBeNull();
  });
});

describe("a page that is already showing when the surface is raised or lowered", () => {
  // A chat row has a fixed height, so its page is not told to take the zoom
  // view. Raising it makes the page fill, and the page must hear that without
  // anything else happening - it is already loaded and ready.
  it("is told its view again when the frame starts and stops filling, keeping the reader's place", async () => {
    const user = userEvent.setup();
    const bridge = realBridge();
    frames.bridge = bridge;
    const setHtmlView = vi.spyOn(bridge, "setHtmlView");
    const { report } = renderPages({ pages: TWO_PAGES, height: 240 });
    report((page) => {
      page.onNavigate("report.html");
      frameProps().onStatus("ready");
    });
    expect(setHtmlView).toHaveBeenLastCalledWith({
      enabled: false,
      scale: 1,
      commenting: false,
    });

    await user.click(button("Expand"));

    expect(setHtmlView).toHaveBeenLastCalledWith({
      enabled: true,
      scale: 1,
      commenting: false,
    });
    expect(screen.getByTestId("page-frame").getAttribute("data-path")).toBe(
      "report.html",
    );
    expect(screen.getByTestId("page-frame").getAttribute("data-mode")).toBe(
      "fullscreen",
    );

    await user.click(button("Close"));

    expect(setHtmlView).toHaveBeenLastCalledWith({
      enabled: false,
      scale: 1,
      commenting: false,
    });
    expect(screen.getByTestId("page-frame").getAttribute("data-path")).toBe(
      "report.html",
    );
    expect(screen.getByTestId("page-frame").getAttribute("data-mode")).toBe(
      "inline",
    );
  });
});

describe("a link on a page that leads out of the artifact", () => {
  const LINK: SandboxArtifactLink = {
    href: "../sibling/index.html",
    pagePath: "site/index.html",
    pageUrl: "traycer-artifact://artifact-a1--m1/site/index.html",
  };
  const DOCUMENT = new AbortController();
  function clickLink(): void {
    const onArtifactLink = frames.latest?.onArtifactLink;
    if (onArtifactLink === undefined) throw new Error("expected a link hook");
    act(() => onArtifactLink(LINK, DOCUMENT.signal));
  }

  it("reaches the opener the surface around the frame provides", () => {
    const open =
      vi.fn<(link: SandboxArtifactLink, documentSignal: AbortSignal) => void>();
    renderPages({ openArtifactLink: open });

    clickLink();

    // The frame's own document signal and collapse hook reach the opener with the link.
    expect(open).toHaveBeenCalledExactlyOnceWith(
      LINK,
      DOCUMENT.signal,
      expect.any(Function),
    );
    expect(frames.toast).not.toHaveBeenCalled();
  });

  it("is answered with a toast where the surface provides no opener", () => {
    renderPages({});

    clickLink();

    expect(frames.toast).toHaveBeenCalledExactlyOnceWith("Couldn't open link");
  });
});
