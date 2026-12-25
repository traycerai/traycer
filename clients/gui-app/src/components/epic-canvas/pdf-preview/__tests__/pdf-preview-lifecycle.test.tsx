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
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import { openActiveTileFind } from "@/lib/commands/tile-find";
import { resetReadingPositionServiceForTests } from "@/lib/reading-position";
import { useTileFindStore } from "@/stores/tile-find";
import type { PdfOutlineEntry } from "../pdf-outline-panel";

interface FakePdfDocument {
  readonly numPages: number;
  readonly getOutline: () => Promise<readonly PdfOutlineEntry[] | null>;
}

interface FakeLoadingTask {
  readonly promise: Promise<FakePdfDocument>;
  readonly destroy: () => Promise<void>;
}

interface FakeViewerInstance {
  readonly currentScale: number;
  readonly currentScaleValue: string;
  readonly currentPageNumber: number;
  readonly pagesRotation: number;
}

const state = vi.hoisted(() => ({
  getDocument: vi.fn(),
  viewerInstances: [] as FakeViewerInstance[],
}));

vi.mock("pdfjs-dist", () => ({
  getDocument: state.getDocument,
  GlobalWorkerOptions: { workerSrc: "" },
}));

vi.mock("pdfjs-dist/web/pdf_viewer.mjs", () => {
  class EventBus {
    private readonly listeners = new Map<
      string,
      Array<(event: unknown) => void>
    >();

    on(name: string, listener: (event: unknown) => void): void {
      const listeners = this.listeners.get(name) ?? [];
      listeners.push(listener);
      this.listeners.set(name, listeners);
    }

    off(name: string, listener: (event: unknown) => void): void {
      const listeners = this.listeners.get(name) ?? [];
      this.listeners.set(
        name,
        listeners.filter((entry) => entry !== listener),
      );
    }

    dispatch(name: string, event: unknown): void {
      for (const listener of this.listeners.get(name) ?? []) listener(event);
    }
  }

  class PDFLinkService {
    setViewer(): void {}
    setDocument(): void {}
    goToDestination(): Promise<void> {
      return Promise.resolve();
    }
  }

  const FindState = { FOUND: 0, NOT_FOUND: 1 };

  // Counts the query in a two-chapter text, as pdf.js reports its last word on
  // a search.
  class PDFFindController {
    constructor(options: { readonly eventBus: EventBus }) {
      options.eventBus.on("find", (event) => {
        const { query } = event as { readonly query: string };
        const total = "Chapter one. Chapter two.".split(query).length - 1;
        options.eventBus.dispatch("updatefindcontrolstate", {
          state: total === 0 ? FindState.NOT_FOUND : FindState.FOUND,
          matchesCount: { current: Math.min(total, 1), total },
        });
      });
    }
  }

  class PDFViewer {
    private scale = 1;
    private scaleValue = "";
    private page = 1;
    private rotation = 0;
    private readonly eventBus: EventBus;

    constructor(options: { readonly eventBus: EventBus }) {
      this.eventBus = options.eventBus;
      state.viewerInstances.push(this);
    }

    get currentScale(): number {
      return this.scale;
    }

    set currentScale(value: number) {
      this.scale = value;
      this.eventBus.dispatch("scalechanging", { scale: value });
    }

    get currentScaleValue(): string {
      return this.scaleValue;
    }

    set currentScaleValue(value: string) {
      this.scaleValue = value;
      if (value === "page-width") this.currentScale = 1;
    }

    get currentPageNumber(): number {
      return this.page;
    }

    set currentPageNumber(value: number) {
      this.page = value;
      this.eventBus.dispatch("pagechanging", { pageNumber: value });
    }

    get pagesRotation(): number {
      return this.rotation;
    }

    set pagesRotation(value: number) {
      this.rotation = value;
    }

    setDocument(document: FakePdfDocument): void {
      void document;
      queueMicrotask(() => this.eventBus.dispatch("pagesinit", {}));
    }
  }

  return {
    EventBus,
    FindState,
    PDFFindController,
    PDFLinkService,
    PDFViewer,
  };
});

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => vi.fn(),
}));

import PdfPreview from "../pdf-preview";
import type { DocumentViewerProps } from "@/components/epic-canvas/document-preview/lazy-document-viewer";

class Deferred<T> {
  readonly promise: Promise<T>;
  resolve!: (value: T | PromiseLike<T>) => void;

  constructor() {
    this.promise = new Promise<T>((resolve) => {
      this.resolve = resolve;
    });
  }
}

const OUTLINE: readonly PdfOutlineEntry[] = [
  { title: "Chapter one", dest: "chapter-one", url: null, items: [] },
];

function baseProps(
  overrides: Partial<DocumentViewerProps>,
): DocumentViewerProps {
  return {
    url: "blob:first",
    fileName: "report.pdf",
    compact: false,
    toolbarActions: null,
    onRenderFailure: vi.fn(),
    ...overrides,
  };
}

function makeDocument(
  outlinePromise: Promise<readonly PdfOutlineEntry[] | null>,
): FakePdfDocument {
  return {
    numPages: 2,
    getOutline: () => outlinePromise,
  };
}

function makeTask(
  documentPromise: Promise<FakePdfDocument>,
  destroy: () => Promise<void>,
): FakeLoadingTask {
  return {
    promise: documentPromise,
    destroy,
  };
}

function inTile(viewer: ReactNode): ReactNode {
  return (
    <TileFindScope
      node={{ id: "report", instanceId: "pdf-tile", type: "workspace-file" }}
      viewTabId="view-1"
      tileId="pane-1"
      epicId="epic-1"
      isActive
    >
      {viewer}
    </TileFindScope>
  );
}

function typeInFindBox(words: string): void {
  fireEvent.change(screen.getByRole("textbox", { name: "Find in tile" }), {
    target: { value: words },
  });
}

function installFetch(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve({
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(1)),
      }),
    ),
  );
}

beforeEach(() => {
  installFetch();
  state.getDocument.mockReset();
  state.viewerInstances.length = 0;
});

afterEach(() => {
  cleanup();
  resetReadingPositionServiceForTests();
  useTileFindStore.getState().resetForTests();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("<PdfPreview /> document lifecycle", () => {
  it("resets page, zoom and outline state when the URL changes, and searches the new document for the same words", async () => {
    const firstOutline = Promise.resolve(OUTLINE);
    const secondOutline = Promise.resolve(OUTLINE);
    const firstDestroy = vi.fn(() => Promise.resolve());
    const secondDestroy = vi.fn(() => Promise.resolve());
    const firstDocument = makeDocument(firstOutline);
    const secondDocument = makeDocument(secondOutline);
    state.getDocument
      .mockReturnValueOnce(
        makeTask(Promise.resolve(firstDocument), firstDestroy),
      )
      .mockReturnValueOnce(
        makeTask(Promise.resolve(secondDocument), secondDestroy),
      );
    const onRenderFailure = vi.fn();

    const { rerender } = render(
      inTile(
        <PdfPreview {...baseProps({ onRenderFailure, url: "blob:first" })} />,
      ),
    );

    await waitFor(() => expect(screen.getByText("/ 2")).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Document outline" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Search document" }));
    typeInFindBox("Chapter");
    expect(screen.getByText("1 of 2")).not.toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>("Page number").value).toBe(
      "2",
    );
    expect(screen.getByLabelText<HTMLInputElement>("Zoom level").value).toBe(
      "110%",
    );
    expect(screen.getByTestId("pdf-outline-panel")).not.toBeNull();

    rerender(
      inTile(
        <PdfPreview {...baseProps({ onRenderFailure, url: "blob:second" })} />,
      ),
    );

    await waitFor(() => expect(screen.getByText("/ 2")).not.toBeNull());
    expect(screen.getByLabelText<HTMLInputElement>("Page number").value).toBe(
      "1",
    );
    expect(screen.getByLabelText<HTMLInputElement>("Zoom level").value).toBe(
      "100%",
    );
    expect(await screen.findByText("1 of 2")).not.toBeNull();
    expect(
      screen.getByRole<HTMLInputElement>("textbox", { name: "Find in tile" })
        .value,
    ).toBe("Chapter");
    expect(
      await screen.findByRole("button", { name: "Document outline" }),
    ).not.toBeNull();
    expect(screen.queryByTestId("pdf-outline-panel")).toBeNull();
    expect(firstDestroy).toHaveBeenCalledTimes(1);
    expect(onRenderFailure).not.toHaveBeenCalled();
  });

  it("restores reading position when the PDF remounts with a new blob URL", async () => {
    const loaded = Promise.resolve(makeDocument(Promise.resolve(null)));
    state.getDocument.mockImplementation(() =>
      makeTask(loaded, () => Promise.resolve()),
    );
    const geometry = {
      clientHeight: { value: 400 },
      clientWidth: { value: 500 },
      scrollHeight: { value: 2400 },
      scrollWidth: { value: 800 },
    };
    const scrollInstanceId = "pdf-tile-position";
    const first = render(<PdfPreview {...baseProps({ scrollInstanceId })} />);
    const scroller = screen.getByTestId("pdf-preview-container");
    Object.defineProperties(scroller, geometry);
    await screen.findByText("/ 2");
    scroller.scrollTop = 970;
    scroller.scrollLeft = 80;
    fireEvent.scroll(scroller);
    first.unmount();

    render(
      <PdfPreview {...baseProps({ scrollInstanceId, url: "blob:reopened" })} />,
    );
    const reopened = screen.getByTestId("pdf-preview-container");
    Object.defineProperties(reopened, geometry);
    await screen.findByText("/ 2");
    expect(reopened.scrollTop).toBe(970);
    expect(reopened.scrollLeft).toBe(80);
  });

  it("holds a typed zoom level to the largest size the viewer allows", async () => {
    state.getDocument.mockReturnValueOnce(
      makeTask(
        Promise.resolve(makeDocument(Promise.resolve(null))),
        vi.fn(() => Promise.resolve()),
      ),
    );
    render(<PdfPreview {...baseProps({})} />);
    await waitFor(() => expect(screen.getByText("/ 2")).not.toBeNull());
    const zoomLevel = screen.getByLabelText<HTMLInputElement>("Zoom level");

    fireEvent.change(zoomLevel, { target: { value: "900" } });
    fireEvent.keyDown(zoomLevel, { key: "Enter" });

    expect(zoomLevel.value).toBe("500%");
  });

  it("destroys the old task and ignores its late document after a URL change", async () => {
    const oldDocument = makeDocument(Promise.resolve(null));
    const oldTaskPromise = new Deferred<FakePdfDocument>();
    const oldTaskDestroy = vi.fn(() => Promise.resolve());
    const oldTask = makeTask(oldTaskPromise.promise, oldTaskDestroy);
    const newDocument = makeDocument(Promise.resolve(null));
    const newTask = makeTask(
      Promise.resolve(newDocument),
      vi.fn(() => Promise.resolve()),
    );
    state.getDocument.mockReturnValueOnce(oldTask).mockReturnValueOnce(newTask);
    const onRenderFailure = vi.fn();
    const { rerender } = render(
      <PdfPreview {...baseProps({ onRenderFailure, url: "blob:first" })} />,
    );
    await waitFor(() => expect(state.getDocument).toHaveBeenCalledTimes(1));

    rerender(
      <PdfPreview {...baseProps({ onRenderFailure, url: "blob:second" })} />,
    );
    await waitFor(() => expect(screen.getByText("/ 2")).not.toBeNull());
    expect(oldTaskDestroy).toHaveBeenCalledTimes(1);

    oldTaskPromise.resolve(oldDocument);
    await act(async () => {
      await oldTaskPromise.promise;
    });

    expect(state.viewerInstances).toHaveLength(1);
    expect(screen.getByText("/ 2")).not.toBeNull();
    expect(onRenderFailure).not.toHaveBeenCalled();
  });

  it("sets the viewer's currentScale to 1 when Actual size is clicked", async () => {
    const document = makeDocument(Promise.resolve(null));
    state.getDocument.mockReturnValueOnce(
      makeTask(
        Promise.resolve(document),
        vi.fn(() => Promise.resolve()),
      ),
    );
    const onRenderFailure = vi.fn();

    render(<PdfPreview {...baseProps({ onRenderFailure })} />);

    await waitFor(() => expect(screen.getByText("/ 2")).not.toBeNull());

    // The fake's page-width fit already sits at scale 1, so leave it first
    // or a no-op Actual size would pass.
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(state.viewerInstances[0]?.currentScale).not.toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "Actual size" }));

    expect(state.viewerInstances[0]?.currentScale).toBe(1);
    expect(onRenderFailure).not.toHaveBeenCalled();
  });
});

describe("<PdfPreview /> under the app's Find", () => {
  it("opens and closes the app's bar from Find and from its own search controls", async () => {
    state.getDocument.mockReturnValueOnce(
      makeTask(
        Promise.resolve(makeDocument(Promise.resolve(null))),
        vi.fn(() => Promise.resolve()),
      ),
    );
    render(inTile(<PdfPreview {...baseProps({})} />));
    await screen.findByText("/ 2");

    vi.useFakeTimers();
    expectSearchControlsToWorkTheAppBar("Search document");
  });

  it("takes words while the document loads without calling itself unsearchable, and searches them once ready", async () => {
    const loading = new Deferred<FakePdfDocument>();
    state.getDocument.mockReturnValueOnce(
      makeTask(
        loading.promise,
        vi.fn(() => Promise.resolve()),
      ),
    );
    render(inTile(<PdfPreview {...baseProps({})} />));
    const endWatch = watchForNotAvailable();
    act(() => {
      openActiveTileFind();
    });
    typeInFindBox("Chap");

    await act(async () => {
      loading.resolve(makeDocument(Promise.resolve(null)));
      await loading.promise;
    });

    expect(await screen.findByText("1 of 2")).not.toBeNull();
    expect(endWatch()).toBe(false);
    const box = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Find in tile",
    });
    expect(box.value).toBe("Chap");
    expect(document.activeElement).toBe(box);
    // The cursor waits after the words, ready for the next letter.
    expect([box.selectionStart, box.selectionEnd]).toEqual([4, 4]);
  });
});
