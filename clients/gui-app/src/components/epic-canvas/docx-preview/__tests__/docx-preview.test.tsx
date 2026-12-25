/**
 * `DocxPreview`'s render, zoom, failure, search and re-render contracts
 * (docx-preview.tsx): it fetches the URL to a Blob, renders it through the
 * (mocked) `docx-preview` package into a SHADOW ROOT, measures the widest
 * page against the scroll container to fit-to-width, and answers the tile's
 * find bar with the Word find engine. `docx-preview`,
 * `fetch`, `ResizeObserver` and the CSS Custom Highlight API are all fakes
 * here - jsdom implements none of the layout, custom-element or highlight
 * machinery this component depends on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  expectSearchControlsToWorkTheAppBar,
  watchForNotAvailable,
} from "@/components/epic-canvas/document-preview/__tests__/document-find-controls";
import type { DocumentViewerProps } from "@/components/epic-canvas/document-preview/lazy-document-viewer";
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import { openActiveTileFind } from "@/lib/commands/tile-find";
import type { OpenLink } from "@/lib/links/open-link";
import { useTileFindStore } from "@/stores/tile-find";

type RenderAsyncMock = (
  data: Blob,
  bodyContainer: HTMLElement,
  styleContainer: HTMLElement,
  options: unknown,
) => Promise<unknown>;

class Deferred<T> {
  readonly promise: Promise<T>;
  resolve!: (value: T | PromiseLike<T>) => void;

  constructor() {
    this.promise = new Promise<T>((resolve) => {
      this.resolve = resolve;
    });
  }
}

const state = vi.hoisted(() => ({
  renderAsync: vi.fn<RenderAsyncMock>(),
  openLink: vi.fn<OpenLink>(),
  warn: vi.fn<
    (message: string, fields: Readonly<Record<string, unknown>>) => void
  >(),
}));

vi.mock("docx-preview", () => ({
  renderAsync: state.renderAsync,
}));

vi.mock("@/lib/logger", () => ({
  appLogger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: state.warn,
    error: vi.fn(),
    errorSummary: vi.fn(),
  },
}));

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => state.openLink,
}));

import DocxPreview from "../docx-preview";

/** One rendered "page": a docx-preview `section.docx` with its runs. */
interface FixturePage {
  readonly widthPx: number;
  /** Each entry is one paragraph, made of one `<span>` run per string. */
  readonly paragraphs: ReadonlyArray<ReadonlyArray<string>>;
}

/**
 * Builds a `.docx-wrapper` the way docx-preview would, with `offsetWidth`
 * pinned on each page - jsdom always reports 0, and fit-to-width is exactly
 * the computation under test.
 */
function buildDocxWrapper(pages: readonly FixturePage[]): HTMLDivElement {
  const wrapper = document.createElement("div");
  wrapper.className = "docx-wrapper";
  for (const page of pages) {
    const section = document.createElement("section");
    section.className = "docx";
    Object.defineProperty(section, "offsetWidth", {
      configurable: true,
      value: page.widthPx,
    });
    for (const runs of page.paragraphs) {
      const paragraph = document.createElement("p");
      for (const run of runs) {
        const span = document.createElement("span");
        span.textContent = run;
        paragraph.append(span);
      }
      section.append(paragraph);
    }
    wrapper.append(section);
  }
  return wrapper;
}

function mockRenderAsyncWith(pages: readonly FixturePage[]): void {
  state.renderAsync.mockImplementation((_data, body) => {
    body.append(buildDocxWrapper(pages));
    return Promise.resolve();
  });
}

function mockRenderAsyncWithLinks(): void {
  state.renderAsync.mockImplementation((_data, body) => {
    const wrapper = buildDocxWrapper([
      { widthPx: 400, paragraphs: [["Document links"]] },
    ]);
    const section = wrapper.querySelector("section.docx");
    if (section === null) throw new Error("missing docx fixture section");
    const paragraph = document.createElement("p");
    for (const [href, text] of [
      ["https://example.test/report", "External report"],
      ["#bookmark", "Local bookmark"],
    ] as const) {
      const anchor = document.createElement("a");
      anchor.setAttribute("href", href);
      anchor.textContent = text;
      paragraph.append(anchor);
    }
    const rightClick = document.createElement("a");
    rightClick.setAttribute("href", "https://example.test/right-click");
    rightClick.textContent = "Right click target";
    paragraph.append(rightClick);
    const bookmark = document.createElement("div");
    bookmark.id = "bookmark";
    bookmark.textContent = "Bookmark target";
    section.append(paragraph, bookmark);
    body.append(wrapper);
    return Promise.resolve();
  });
}

function installFetchStub(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve({
        blob: () => Promise.resolve(new Blob(["docx-bytes"])),
      }),
    ),
  );
}

const resizeObservers: ControllableResizeObserver[] = [];

class ControllableResizeObserver implements ResizeObserver {
  private target: Element | null = null;

  constructor(private readonly callback: ResizeObserverCallback) {}

  observe(target: Element): void {
    this.target = target;
    resizeObservers.push(this);
  }

  unobserve(): void {
    this.target = null;
  }

  disconnect(): void {
    this.target = null;
  }

  trigger(): void {
    const target = this.target;
    if (target === null) return;
    this.callback(
      [
        {
          target,
          contentRect: new DOMRect(),
          borderBoxSize: [],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        },
      ],
      this,
    );
  }
}

function baseProps(
  overrides: Partial<DocumentViewerProps>,
): DocumentViewerProps {
  return {
    url: "blob:docx-bytes",
    fileName: "report.docx",
    compact: false,
    toolbarActions: null,
    onRenderFailure: vi.fn(),
    ...overrides,
  };
}

function setScrollContainerWidth(width: number): void {
  const scrollContainer = screen.getByTestId("docx-preview-container");
  Object.defineProperty(scrollContainer, "clientWidth", {
    configurable: true,
    value: width,
  });
}

/**
 * Waits for the toolbar's page field to come up ready - the "N pages" text
 * the toolbar used to render is gone now that the shared
 * `DocumentPreviewToolbar` owns page display; the page field ("1", enabled)
 * and the "/ N" count are what replace it as the ready signal.
 */
async function waitForReady(pageCount: number): Promise<HTMLInputElement> {
  await screen.findByText(`/ ${pageCount}`);
  const field = screen.getByLabelText<HTMLInputElement>("Page number");
  await waitFor(() => expect(field.value).toBe("1"));
  return field;
}

function inTile(viewer: ReactNode): ReactNode {
  return (
    <TileFindScope
      node={{ id: "report", instanceId: "docx-tile", type: "workspace-file" }}
      viewTabId="view-1"
      tileId="pane-1"
      epicId="epic-1"
      isActive
    >
      {viewer}
    </TileFindScope>
  );
}

function findBox(): HTMLInputElement | null {
  return screen.queryByRole<HTMLInputElement>("textbox", {
    name: "Find in tile",
  });
}

function typeInFindBox(words: string): void {
  fireEvent.change(screen.getByRole("textbox", { name: "Find in tile" }), {
    target: { value: words },
  });
}

beforeEach(() => {
  resizeObservers.length = 0;
  vi.stubGlobal("ResizeObserver", ControllableResizeObserver);
  // The CSS Custom Highlight API, stubbed the same way docx-find.test.ts
  // stubs it - a real Map satisfies the engine's set/delete registry shape.
  vi.stubGlobal("CSS", { highlights: new Map() });
  vi.stubGlobal(
    "Highlight",
    class {
      readonly ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }

      add(range: Range): void {
        this.ranges.push(range);
      }
    },
  );
  installFetchStub();
  state.renderAsync.mockReset();
  state.openLink.mockReset();
  state.openLink.mockResolvedValue(undefined);
  state.warn.mockReset();
});

afterEach(() => {
  cleanup();
  useTileFindStore.getState().resetForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("<DocxPreview />", () => {
  it("renders pages into the shadow root and reports the page count and fit-to-width percent", async () => {
    mockRenderAsyncWith([
      { widthPx: 400, paragraphs: [["Page one"]] },
      { widthPx: 400, paragraphs: [["Page two"]] },
    ]);
    const onRenderFailure = vi.fn();

    render(<DocxPreview {...baseProps({ onRenderFailure })} />);
    setScrollContainerWidth(832);

    await waitForReady(2);
    // available = 832 - 16*2 = 800; scale = 800 / 400 = 2 -> 200%.
    expect(screen.getByLabelText<HTMLInputElement>("Zoom level").value).toBe(
      "200%",
    );

    const host = screen.getByTestId("docx-preview-host");
    expect(host.shadowRoot?.querySelectorAll("section.docx").length).toBe(2);
    // Encapsulation: the rendered document lives entirely behind the shadow
    // boundary, invisible to a light-DOM query on the same host element.
    expect(host.querySelector("section.docx")).toBeNull();
    expect(onRenderFailure).not.toHaveBeenCalled();
  });

  it("scrolls the container to the target page's computed offset on Next page", async () => {
    mockRenderAsyncWith([
      { widthPx: 400, paragraphs: [["Page one"]] },
      { widthPx: 400, paragraphs: [["Page two"]] },
    ]);

    render(<DocxPreview {...baseProps({})} />);
    setScrollContainerWidth(832);

    const pageField = await waitForReady(2);
    expect(
      screen
        .getByRole("button", { name: "Previous page" })
        .hasAttribute("disabled"),
    ).toBe(true);

    // jsdom's getBoundingClientRect always returns a zeroed rect - stub the
    // scroll container and the target page section so scrollTopForPage has
    // real geometry to compute from.
    const scrollContainer = screen.getByTestId("docx-preview-container");
    vi.spyOn(scrollContainer, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 832, 600),
    );
    const host = screen.getByTestId("docx-preview-host");
    const sections =
      host.shadowRoot?.querySelectorAll<HTMLElement>("section.docx");
    const secondPage = sections?.[1];
    if (secondPage === undefined)
      throw new Error("second page section missing");
    vi.spyOn(secondPage, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 532, 400, 68),
    );

    fireEvent.click(screen.getByRole("button", { name: "Next page" }));

    // scrollTopForPage: page.top(532) - container.top(0) +
    // containerScrollTop(0) - fixed gutter(16px) = 516.
    expect(scrollContainer.scrollTop).toBe(516);
    expect(pageField.value).toBe("2");
  });

  it("tracks a far scroll position without measuring every page", async () => {
    const pageCount = 300;
    mockRenderAsyncWith(
      Array.from({ length: pageCount }, (_, index) => ({
        widthPx: 400,
        paragraphs: [[`Page ${index + 1}`]],
      })),
    );

    render(<DocxPreview {...baseProps({})} />);
    setScrollContainerWidth(832);
    const pageField = await waitForReady(pageCount);
    const scrollContainer = screen.getByTestId("docx-preview-container");
    vi.spyOn(scrollContainer, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 832, 500),
    );

    const host = screen.getByTestId("docx-preview-host");
    const pages = [
      ...(host.shadowRoot?.querySelectorAll<HTMLElement>("section.docx") ?? []),
    ];
    let pageRectCalls = 0;
    for (const [index, page] of pages.entries()) {
      vi.spyOn(page, "getBoundingClientRect").mockImplementation(() => {
        pageRectCalls += 1;
        const top = index * 120 - scrollContainer.scrollTop;
        return new DOMRect(0, top, 400, 100);
      });
    }

    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    scrollContainer.scrollTop = 249 * 120;
    fireEvent.scroll(scrollContainer);
    expect(frames).toHaveLength(1);
    act(() => frames[0](0));

    expect(pageField.value).toBe("250");
    expect(pageRectCalls).toBeLessThan(20);
  });

  it("zooms in by 1.1x and clears fit mode so a later resize does not re-fit; Fit to width restores it", async () => {
    mockRenderAsyncWith([
      { widthPx: 400, paragraphs: [["Page one"]] },
      { widthPx: 400, paragraphs: [["Page two"]] },
    ]);

    render(<DocxPreview {...baseProps({})} />);
    setScrollContainerWidth(832);

    await waitForReady(2);
    expect(screen.getByLabelText<HTMLInputElement>("Zoom level").value).toBe(
      "200%",
    );

    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(screen.getByLabelText<HTMLInputElement>("Zoom level").value).toBe(
      "220%",
    );

    expect(resizeObservers).toHaveLength(1);
    act(() => {
      resizeObservers[0]?.trigger();
    });
    // A manual zoom cleared the automatic fit mode - the resize must not
    // silently snap the zoom back to fit-to-width.
    expect(screen.getByLabelText<HTMLInputElement>("Zoom level").value).toBe(
      "220%",
    );

    fireEvent.click(screen.getByRole("button", { name: "Fit to width" }));
    expect(screen.getByLabelText<HTMLInputElement>("Zoom level").value).toBe(
      "200%",
    );
  });

  it("holds a typed zoom level to the largest size and takes one inside the range as typed", async () => {
    mockRenderAsyncWith([{ widthPx: 400, paragraphs: [["Page one"]] }]);

    render(<DocxPreview {...baseProps({})} />);
    setScrollContainerWidth(832);
    await waitForReady(1);
    const zoomLevel = screen.getByLabelText<HTMLInputElement>("Zoom level");

    fireEvent.change(zoomLevel, { target: { value: "900" } });
    fireEvent.keyDown(zoomLevel, { key: "Enter" });
    expect(zoomLevel.value).toBe("500%");

    fireEvent.change(zoomLevel, { target: { value: "150" } });
    fireEvent.keyDown(zoomLevel, { key: "Enter" });
    expect(zoomLevel.value).toBe("150%");
  });

  it("treats even the level the fit already shows as a manual zoom, so a later resize does not re-fit", async () => {
    mockRenderAsyncWith([{ widthPx: 400, paragraphs: [["Page one"]] }]);

    render(<DocxPreview {...baseProps({})} />);
    setScrollContainerWidth(832);
    await waitForReady(1);
    const zoomLevel = screen.getByLabelText<HTMLInputElement>("Zoom level");
    const fittedPercent = zoomLevel.value.replace("%", "");

    fireEvent.change(zoomLevel, { target: { value: fittedPercent } });
    fireEvent.keyDown(zoomLevel, { key: "Enter" });
    // A fit that survived the typing would follow this narrower container down
    // to 150%.
    setScrollContainerWidth(632);
    act(() => {
      resizeObservers[0]?.trigger();
    });

    expect(zoomLevel.value).toBe(`${fittedPercent}%`);
  });

  it("shows 100% in the Zoom level readout and marks Actual size pressed after clicking it", async () => {
    mockRenderAsyncWith([{ widthPx: 400, paragraphs: [["Page one"]] }]);

    render(<DocxPreview {...baseProps({})} />);
    setScrollContainerWidth(832);

    await waitForReady(1);
    const actualSizeButton = screen.getByRole("button", {
      name: "Actual size",
    });
    expect(actualSizeButton.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(actualSizeButton);

    expect(screen.getByLabelText<HTMLInputElement>("Zoom level").value).toBe(
      "100%",
    );
    expect(actualSizeButton.getAttribute("aria-pressed")).toBe("true");
  });

  it("calls onRenderFailure and logs a warning when renderAsync rejects", async () => {
    state.renderAsync.mockRejectedValueOnce(new Error("docx-preview blew up"));
    const onRenderFailure = vi.fn();

    render(<DocxPreview {...baseProps({ onRenderFailure })} />);

    await waitFor(() => expect(onRenderFailure).toHaveBeenCalledTimes(1));

    expect(state.warn).toHaveBeenCalledWith(
      "docx-preview: document failed to open",
      { error: "docx-preview blew up" },
    );
    expect(onRenderFailure).toHaveBeenCalledTimes(1);
  });

  it("calls onRenderFailure and logs a warning when docx-preview renders no wrapper", async () => {
    state.renderAsync.mockImplementationOnce(() => Promise.resolve(undefined));
    const onRenderFailure = vi.fn();

    render(<DocxPreview {...baseProps({ onRenderFailure })} />);

    await waitFor(() => expect(onRenderFailure).toHaveBeenCalledTimes(1));

    expect(state.warn).toHaveBeenCalledWith(
      "docx-preview: document failed to open",
      { error: "docx-preview rendered no document wrapper" },
    );
    expect(onRenderFailure).toHaveBeenCalledTimes(1);
  });

  describe("search", () => {
    it("finds a match spanning two runs and shows the count", async () => {
      mockRenderAsyncWith([
        { widthPx: 400, paragraphs: [["Hel", "lo world"]] },
      ]);

      render(inTile(<DocxPreview {...baseProps({})} />));
      fireEvent.click(
        await screen.findByRole("button", { name: "Search document" }),
      );
      typeInFindBox("hello world");

      expect(screen.getByText("1 of 1")).toBeTruthy();
    });

    it("shows No matches for a query with no match, also after stepping", async () => {
      mockRenderAsyncWith([
        { widthPx: 400, paragraphs: [["Hel", "lo world"]] },
      ]);

      render(inTile(<DocxPreview {...baseProps({})} />));
      fireEvent.click(
        await screen.findByRole("button", { name: "Search document" }),
      );
      typeInFindBox("not present");
      expect(screen.getByText("No matches")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Next match" }));
      expect(screen.getByText("No matches")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Previous match" }));
      expect(screen.getByText("No matches")).toBeTruthy();
    });

    it("takes the highlights off when the bar is closed, and keeps its words", async () => {
      mockRenderAsyncWith([
        { widthPx: 400, paragraphs: [["Hel", "lo world"]] },
      ]);

      render(inTile(<DocxPreview {...baseProps({})} />));
      const searchButton = await screen.findByRole("button", {
        name: "Search document",
      });
      fireEvent.click(searchButton);
      typeInFindBox("hello world");
      expect(CSS.highlights.size).toBe(1);

      fireEvent.click(screen.getByRole("button", { name: "Close find" }));
      expect(findBox()).toBeNull();
      expect(CSS.highlights.size).toBe(0);

      fireEvent.click(searchButton);
      expect(findBox()?.value).toBe("hello world");
    });
  });

  it("routes external primary and middle clicks through markdown link policy", async () => {
    mockRenderAsyncWithLinks();

    render(<DocxPreview {...baseProps({})} />);
    setScrollContainerWidth(832);
    await waitForReady(1);

    const host = screen.getByTestId("docx-preview-host");
    const root = host.shadowRoot;
    if (root === null) throw new Error("missing docx shadow root");
    const external = root.querySelector<HTMLAnchorElement>(
      'a[href="https://example.test/report"]',
    );
    if (external === null) throw new Error("missing external link");

    const primaryEvent = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      altKey: true,
      ctrlKey: true,
      metaKey: true,
      shiftKey: true,
      button: 0,
    });
    fireEvent(external, primaryEvent);
    expect(primaryEvent.defaultPrevented).toBe(true);
    expect(state.openLink).toHaveBeenLastCalledWith(
      "https://example.test/report",
      "markdown",
      expect.objectContaining({
        altKey: true,
        ctrlKey: true,
        metaKey: true,
        shiftKey: true,
        button: 0,
      }),
    );

    const middleEvent = new MouseEvent("auxclick", {
      bubbles: true,
      cancelable: true,
      altKey: true,
      metaKey: true,
      shiftKey: true,
      button: 1,
    });
    fireEvent(external, middleEvent);
    expect(middleEvent.defaultPrevented).toBe(true);
    expect(state.openLink).toHaveBeenLastCalledWith(
      "https://example.test/report",
      "markdown",
      expect.objectContaining({
        altKey: true,
        ctrlKey: false,
        metaKey: true,
        shiftKey: true,
        button: 1,
      }),
    );
  });

  it("ignores right clicks and keeps local bookmark navigation in the shadow document", async () => {
    mockRenderAsyncWithLinks();

    render(<DocxPreview {...baseProps({})} />);
    setScrollContainerWidth(832);
    await waitForReady(1);

    const host = screen.getByTestId("docx-preview-host");
    const root = host.shadowRoot;
    if (root === null) throw new Error("missing docx shadow root");
    const rightClick = root.querySelector<HTMLAnchorElement>(
      'a[href="https://example.test/right-click"]',
    );
    const local = root.querySelector<HTMLAnchorElement>('a[href="#bookmark"]');
    if (rightClick === null || local === null)
      throw new Error("missing link fixture");

    const rightClickEvent = new MouseEvent("auxclick", {
      bubbles: true,
      cancelable: true,
      button: 2,
    });
    fireEvent(rightClick, rightClickEvent);
    expect(state.openLink).not.toHaveBeenCalled();

    const scrollIntoView = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(() => undefined);
    const localEvent = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
    });
    fireEvent(local, localEvent);
    expect(localEvent.defaultPrevented).toBe(true);
    expect(state.openLink).not.toHaveBeenCalled();
    expect(local.getRootNode()).toBe(root);
    expect(scrollIntoView).toHaveBeenCalledWith({
      block: "start",
      inline: "nearest",
    });
    scrollIntoView.mockRestore();
  });

  it("re-renders on a url change, replacing the shadow contents and searching the new document for the same words", async () => {
    mockRenderAsyncWith([
      { widthPx: 400, paragraphs: [["Hel", "lo world"]] },
      { widthPx: 400, paragraphs: [["Second page"]] },
    ]);
    const onRenderFailure = vi.fn();

    const { rerender } = render(
      inTile(
        <DocxPreview {...baseProps({ onRenderFailure, url: "blob:one" })} />,
      ),
    );
    setScrollContainerWidth(832);

    const pageField = await waitForReady(2);
    expect(state.renderAsync).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(pageField.value).toBe("2");
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(screen.getByLabelText<HTMLInputElement>("Zoom level").value).toBe(
      "220%",
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Search document" }),
    );
    typeInFindBox("different");
    expect(screen.getByText("No matches")).toBeTruthy();

    mockRenderAsyncWith([{ widthPx: 400, paragraphs: [["Different text"]] }]);
    rerender(
      inTile(
        <DocxPreview {...baseProps({ onRenderFailure, url: "blob:two" })} />,
      ),
    );
    setScrollContainerWidth(832);

    await waitFor(() => expect(state.renderAsync).toHaveBeenCalledTimes(2));
    await waitForReady(1);
    // A new document resets the page and the zoom. An open search goes on in
    // it, counted in its own text.
    expect(findBox()?.value).toBe("different");
    expect(screen.getByText("1 of 1")).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>("Page number").value).toBe(
      "1",
    );
    expect(screen.getByLabelText<HTMLInputElement>("Zoom level").value).toBe(
      "200%",
    );

    const host = screen.getByTestId("docx-preview-host");
    expect(host.shadowRoot?.querySelectorAll(".docx-wrapper").length).toBe(1);
    expect(host.shadowRoot?.textContent).toContain("Different text");
    expect(onRenderFailure).not.toHaveBeenCalled();
  });

  it("ignores a stale asynchronous render after the document URL changes", async () => {
    const firstRender = new Deferred<void>();
    state.renderAsync
      .mockImplementationOnce((_data, body) =>
        firstRender.promise.then(() => {
          body.append(
            buildDocxWrapper([{ widthPx: 400, paragraphs: [["Stale"]] }]),
          );
        }),
      )
      .mockImplementationOnce((_data, body) => {
        body.append(
          buildDocxWrapper([{ widthPx: 400, paragraphs: [["Current"]] }]),
        );
        return Promise.resolve();
      });
    const onRenderFailure = vi.fn();
    const { rerender } = render(
      <DocxPreview {...baseProps({ onRenderFailure, url: "blob:first" })} />,
    );
    await waitFor(() => expect(state.renderAsync).toHaveBeenCalledTimes(1));

    rerender(
      <DocxPreview {...baseProps({ onRenderFailure, url: "blob:second" })} />,
    );
    setScrollContainerWidth(832);
    await waitFor(() => expect(state.renderAsync).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        screen.getByTestId("docx-preview-host").shadowRoot?.textContent,
      ).toContain("Current"),
    );

    firstRender.resolve();
    await act(async () => {
      await firstRender.promise;
    });

    const host = screen.getByTestId("docx-preview-host");
    expect(host.shadowRoot?.textContent).toContain("Current");
    expect(host.shadowRoot?.textContent).not.toContain("Stale");
    expect(onRenderFailure).not.toHaveBeenCalled();
  });
});

describe("<DocxPreview /> under the app's Find", () => {
  it("can be searched from a bar that was closed before the viewer came", async () => {
    mockRenderAsyncWith([{ widthPx: 400, paragraphs: [["A harbour"]] }]);
    const view = render(inTile(<p>Loading file</p>));
    act(() => {
      openActiveTileFind();
    });
    typeInFindBox("harbour");
    fireEvent.click(screen.getByRole("button", { name: "Close find" }));

    view.rerender(inTile(<DocxPreview {...baseProps({})} />));
    await waitForReady(1);
    act(() => {
      openActiveTileFind();
    });

    expect(findBox()?.value).toBe("harbour");
    expect(screen.queryByText(/not available/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Match case" }));
    expect(screen.getByText("1 of 1")).toBeTruthy();
  });

  it("opens and closes the app's bar from Find and from its own search controls", async () => {
    mockRenderAsyncWith([{ widthPx: 400, paragraphs: [["Page one"]] }]);
    render(inTile(<DocxPreview {...baseProps({})} />));
    await waitForReady(1);

    vi.useFakeTimers();
    expectSearchControlsToWorkTheAppBar("Search document");
  });

  it("counts and steps through more hits than one function call can take", async () => {
    // V8 throws on a call of somewhat over 100,000 arguments.
    mockRenderAsyncWith([
      { widthPx: 400, paragraphs: [["a".repeat(130_000)]] },
    ]);
    render(inTile(<DocxPreview {...baseProps({})} />));
    await waitForReady(1);
    fireEvent.click(screen.getByRole("button", { name: "Search document" }));

    typeInFindBox("a");
    expect(screen.getByText("1 of 130000")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Previous match" }));
    expect(screen.getByText("130000 of 130000")).toBeTruthy();
  });

  it("takes words while the document loads without calling itself unsearchable, and searches them once ready", async () => {
    const rendering = new Deferred<unknown>();
    state.renderAsync.mockImplementation((_data, body) => {
      body.append(
        buildDocxWrapper([
          { widthPx: 400, paragraphs: [["Page one"], ["Page two"]] },
        ]),
      );
      return rendering.promise;
    });
    render(inTile(<DocxPreview {...baseProps({})} />));
    const endWatch = watchForNotAvailable();
    act(() => {
      openActiveTileFind();
    });
    typeInFindBox("Pag");

    await act(async () => {
      rendering.resolve(undefined);
      await rendering.promise;
    });

    expect(await screen.findByText("1 of 2")).toBeTruthy();
    expect(endWatch()).toBe(false);
    const box = findBox();
    expect(box?.value).toBe("Pag");
    expect(document.activeElement).toBe(box);
    // The cursor waits after the words, ready for the next letter.
    expect([box?.selectionStart, box?.selectionEnd]).toEqual([3, 3]);
  });
});
