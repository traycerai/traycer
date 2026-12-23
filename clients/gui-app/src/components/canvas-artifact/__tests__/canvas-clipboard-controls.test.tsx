import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { CanvasElement } from "@/lib/sandbox/canvas-bridge";
import { CanvasClipboardBoundary } from "../canvas-clipboard-controls";
import {
  useCanvasSelectionStore,
  type CanvasSelection,
} from "../canvas-selection-store";
import {
  ARTIFACT_ID,
  disposeBridges,
  pendingSaves,
  quotedSelection,
  registryServing,
  textSelection,
} from "./canvas-edit-test-support";

vi.mock("../use-artboard-edit", async () =>
  (await import("./canvas-edit-test-support")).artboardEditModule(),
);

vi.mock("@/components/ui/agent-spinning-dots", () => ({
  AgentSpinningDots: () => <span data-testid="saving-spinner" />,
}));

const SERVED = "sha-served";
const PNG_BYTES = new Uint8Array([1, 2, 3]);
const PNG_BASE64 = "AQID";

/** What `new ClipboardItem(...)` was given; jsdom has no such class. */
class FakeClipboardItem {
  constructor(readonly parts: Readonly<Record<string, Blob>>) {}
}

const clipboard = {
  write: vi.fn<(items: FakeClipboardItem[]) => Promise<void>>(),
};

function imageFileOf(name: string, type: string, bytes: Uint8Array): File {
  return new File([new Uint8Array(bytes)], name, { type });
}

function imageFile(name: string, type: string): File {
  return imageFileOf(name, type, PNG_BYTES);
}

function selectElement(overrides: Partial<CanvasElement>): CanvasSelection {
  const selection = textSelection(null, overrides);
  act(() => {
    useCanvasSelectionStore.getState().select(selection);
  });
  return selection;
}

/** The edit is handed to the save the moment the component applies it. */
function startedSaves(count: number): Promise<void> {
  return waitFor(() => expect(pendingSaves).toHaveLength(count));
}

beforeEach(() => {
  pendingSaves.length = 0;
  clipboard.write.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: clipboard,
  });
  vi.stubGlobal("ClipboardItem", FakeClipboardItem);
  useCanvasSelectionStore.getState().clear();
});

afterEach(() => {
  cleanup();
  disposeBridges();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useCanvasSelectionStore.getState().clear();
});

describe("CanvasClipboardBoundary pasting", () => {
  function mount() {
    render(
      <CanvasClipboardBoundary
        artifactId={ARTIFACT_ID}
        registry={registryServing(null, SERVED)}
      >
        <button type="button">board</button>
        <textarea aria-label="Note" />
      </CanvasClipboardBoundary>,
    );
  }
  function paste(
    target: Element,
    data: { readonly files?: File[]; readonly html?: string },
  ): boolean {
    return fireEvent.paste(target, {
      clipboardData: {
        files: data.files ?? [],
        getData: (type: string) =>
          type === "text/html" ? (data.html ?? "") : "",
      },
    });
  }
  const board = (): HTMLElement =>
    screen.getByRole("button", { name: "board" });

  it("replaces the selected image with a pasted image and keeps the browser from pasting it", async () => {
    mount();
    selectElement({ tagName: "img" });
    const notPrevented = paste(board(), {
      files: [imageFile("shot.png", "image/png")],
    });
    await startedSaves(1);

    expect(notPrevented).toBe(false);
    expect(pendingSaves[0].variables.edit).toMatchObject({
      kind: "write-asset",
      fileName: "shot.png",
      mediaType: "image/png",
      bytesBase64: PNG_BASE64,
    });
  });

  it("says so, and uploads nothing, when an image is pasted with no image selected", () => {
    mount();
    paste(board(), { files: [imageFile("shot.png", "image/png")] });
    expect(pendingSaves).toHaveLength(0);
    expect(screen.getByRole("status").textContent).toContain(
      "Select an image to replace.",
    );
  });

  it("says so when an image is pasted while some other kind of element is selected", () => {
    mount();
    selectElement({ tagName: "p" });
    paste(board(), { files: [imageFile("shot.png", "image/png")] });
    expect(pendingSaves).toHaveLength(0);
    expect(screen.getByRole("status").textContent).toContain(
      "Select an image to replace.",
    );
  });

  it("refuses a pasted file that is not a supported image without uploading it", () => {
    mount();
    selectElement({ tagName: "img" });
    paste(board(), { files: [imageFile("shot.svg", "image/svg+xml")] });
    expect(pendingSaves).toHaveLength(0);
    // The status holds the message beside its Dismiss button.
    expect(
      within(screen.getByRole("status")).getByText(
        "Choose a PNG, JPEG, GIF, WebP or AVIF image.",
      ),
    ).toBeDefined();
  });

  it("inserts pasted element markup after the selected element", () => {
    mount();
    selectElement({ tagName: "p" });
    const notPrevented = paste(board(), { html: "<p>copied</p>" });

    expect(notPrevented).toBe(false);
    expect(pendingSaves[0].variables.edit).toEqual({
      kind: "insert-html-after",
      html: "<p>copied</p>",
    });
  });

  it("prefers a pasted image over pasted markup", async () => {
    mount();
    selectElement({ tagName: "img" });
    paste(board(), {
      files: [imageFile("shot.png", "image/png")],
      html: '<img src="x">',
    });
    await startedSaves(1);
    expect(pendingSaves[0].variables.edit).toMatchObject({
      kind: "write-asset",
    });
  });

  it("asks for an element to paste after when none is selected", () => {
    mount();
    paste(board(), { html: "<p>copied</p>" });
    expect(pendingSaves).toHaveLength(0);
    expect(screen.getByRole("status").textContent).toContain(
      "Select an element to paste after.",
    );
  });

  it("refuses markup over 65536 bytes", () => {
    mount();
    selectElement({ tagName: "p" });
    paste(board(), { html: `<p>${"a".repeat(65_536)}</p>` });
    expect(pendingSaves).toHaveLength(0);
    expect(screen.getByRole("status").textContent).toContain(
      "This element is too large to paste here.",
    );
  });

  it("counts bytes, not characters, against that limit", () => {
    mount();
    selectElement({ tagName: "p" });
    paste(board(), { html: `<p>${"€".repeat(30_000)}</p>` });
    expect(pendingSaves).toHaveLength(0);
  });

  it("leaves a paste into a text field alone", () => {
    mount();
    selectElement({ tagName: "p" });
    const notPrevented = paste(screen.getByLabelText("Note"), {
      html: "<p>copied</p>",
      files: [imageFile("shot.png", "image/png")],
    });
    expect(notPrevented).toBe(true);
    expect(pendingSaves).toHaveLength(0);
  });

  it("leaves a plain-text paste to the browser", () => {
    mount();
    selectElement({ tagName: "p" });
    expect(paste(board(), {})).toBe(true);
    expect(pendingSaves).toHaveLength(0);
  });

  it("lets the person dismiss a message", () => {
    mount();
    paste(board(), { html: "<p>copied</p>" });
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("CanvasClipboardBoundary copying a selected range", () => {
  function copyFromBoard(): {
    readonly setData: Mock;
    readonly proceeded: boolean;
  } {
    const setData = vi.fn();
    render(
      <CanvasClipboardBoundary
        artifactId={ARTIFACT_ID}
        registry={registryServing(null, SERVED)}
      >
        <button type="button">board</button>
      </CanvasClipboardBoundary>,
    );
    const proceeded = fireEvent.copy(
      screen.getByRole("button", { name: "board" }),
      { clipboardData: { setData } },
    );
    return { setData, proceeded };
  }

  // The overlay keeps the parent document's focus, so the page never sees the
  // copy; the boundary has to put the quoted text on the clipboard itself.
  it("puts the quoted text on the clipboard and keeps the browser from copying", () => {
    act(() => {
      useCanvasSelectionStore
        .getState()
        .select(quotedSelection("Hello big", 6, 9, {}));
    });
    const { setData, proceeded } = copyFromBoard();

    expect(setData).toHaveBeenCalledExactlyOnceWith("text/plain", "big");
    expect(proceeded).toBe(false);
    expect(pendingSaves).toHaveLength(0);
  });
});
