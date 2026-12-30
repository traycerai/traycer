import { afterEach, describe, expect, it } from "vitest";
import { HtmlSource } from "@traycer/html-source";
import {
  CanvasFrameRegistry,
  type CanvasCommentView,
} from "../canvas-frame-registry";
import {
  BOARD_PATH,
  canvasElement,
  disposeBridges,
  realBridge,
} from "./canvas-edit-test-support";

afterEach(disposeBridges);

const SHA = "sha-served";

function registryWithRequest() {
  const bridge = realBridge();
  const registry = new CanvasFrameRegistry();
  registry.update(BOARD_PATH, { bridge, sha256: SHA });
  registry.update(BOARD_PATH, {
    retype: {
      id: "request-1",
      generation: 1,
      element: canvasElement({}),
      sha256: SHA,
      bridge,
    },
  });
  return { registry, bridge };
}

describe("CanvasFrameRegistry retype request", () => {
  it("is kept while the frame it came from is unchanged", () => {
    const { registry, bridge } = registryWithRequest();
    expect(registry.get(BOARD_PATH).retype).toMatchObject({
      id: "request-1",
      bridge,
    });
  });

  it("is kept through updates that say nothing new about the frame's identity", () => {
    const { registry } = registryWithRequest();
    registry.update(BOARD_PATH, { page: "page-1" });
    registry.update(BOARD_PATH, { sha256: SHA });
    expect(registry.get(BOARD_PATH).retype?.id).toBe("request-1");
  });

  it("is cleared when the bridge goes away", () => {
    const { registry } = registryWithRequest();
    registry.update(BOARD_PATH, { bridge: null });
    expect(registry.get(BOARD_PATH).retype).toBeNull();
  });

  it("is not brought back by the same bridge returning", () => {
    const { registry, bridge } = registryWithRequest();
    registry.update(BOARD_PATH, { bridge: null });
    registry.update(BOARD_PATH, { bridge });
    expect(registry.get(BOARD_PATH).retype).toBeNull();
  });

  it("is cleared when another bridge takes over", () => {
    const { registry } = registryWithRequest();
    registry.update(BOARD_PATH, { bridge: realBridge() });
    expect(registry.get(BOARD_PATH).retype).toBeNull();
  });

  it("is cleared when the frame element is replaced or removed", () => {
    const first = registryWithRequest();
    first.registry.update(BOARD_PATH, {
      frame: document.createElement("iframe"),
    });
    expect(first.registry.get(BOARD_PATH).retype).toBeNull();

    const second = registryWithRequest();
    second.registry.update(BOARD_PATH, { frame: null });
    // Already null, so nothing changed and the request stays.
    expect(second.registry.get(BOARD_PATH).retype?.id).toBe("request-1");
  });

  // The page can take an edit in, or be reported at it, under an open field.
  it("is kept when the board's source or served revision changes", () => {
    const { registry } = registryWithRequest();
    registry.update(BOARD_PATH, {
      sha256: "sha-newer",
      source: { kind: "html", html: "<p>new</p>" },
    });
    expect(registry.get(BOARD_PATH).retype?.id).toBe("request-1");
  });

  it("belongs to one board and leaves the others alone", () => {
    const { registry } = registryWithRequest();
    registry.update("boards/other.html", { bridge: realBridge() });
    expect(registry.get(BOARD_PATH).retype?.id).toBe("request-1");
  });

  it("tells subscribers when it is cleared", () => {
    const { registry } = registryWithRequest();
    let heard = 0;
    registry.subscribe(() => {
      heard += 1;
    });
    registry.update(BOARD_PATH, { bridge: null });
    expect(heard).toBe(1);
  });
});

describe("CanvasFrameRegistry parsed text", () => {
  const TEXT = `<p data-tid="a">one</p>`;
  const NEWER = `<p data-tid="a">two</p>`;

  it("answers the same parse for the same text of a board", () => {
    const registry = new CanvasFrameRegistry();
    const first = registry.parsedText(BOARD_PATH, TEXT);
    expect(first.text).toBe(TEXT);
    expect(registry.parsedText(BOARD_PATH, TEXT)).toBe(first);
  });

  it("keeps only the last text of a board", () => {
    const registry = new CanvasFrameRegistry();
    const first = registry.parsedText(BOARD_PATH, TEXT);
    const newer = registry.parsedText(BOARD_PATH, NEWER);
    expect(newer.text).toBe(NEWER);
    expect(registry.parsedText(BOARD_PATH, NEWER)).toBe(newer);
    expect(registry.parsedText(BOARD_PATH, TEXT)).not.toBe(first);
  });

  it("keeps one board's parse while another board is read", () => {
    const registry = new CanvasFrameRegistry();
    const first = registry.parsedText(BOARD_PATH, TEXT);
    const other = registry.parsedText("boards/other.html", NEWER);
    expect(registry.parsedText(BOARD_PATH, TEXT)).toBe(first);
    expect(registry.parsedText("boards/other.html", NEWER)).toBe(other);
  });

  it("answers the parse an edit of the board already made", () => {
    const registry = new CanvasFrameRegistry();
    registry.parsedText(BOARD_PATH, TEXT);
    const edited = new HtmlSource(NEWER);
    registry.keepParsedText(BOARD_PATH, edited);
    expect(registry.parsedText(BOARD_PATH, NEWER)).toBe(edited);
  });

  const OTHER_PATH = "boards/other.html";

  function viewOf(order: readonly string[]): CanvasCommentView {
    return {
      tool: "select",
      play: false,
      playedBoard: null,
      commenting: false,
      setCommenting: () => undefined,
      outlinesSelection: true,
      order,
      drawn: { pages: [""], boards: order },
      sourceForBoard: () => null,
      revealBoard: () => true,
      notePages: new Map(),
      placedBoards: new Map(),
      placedOn: () => ({ notes: new Map(), boards: new Map() }),
      revealCanvasPin: () => true,
      page: null,
      clearNodeSelection: () => undefined,
    };
  }

  it("drops the parse of a board a new view no longer has", () => {
    const registry = new CanvasFrameRegistry();
    registry.setView(viewOf([BOARD_PATH, OTHER_PATH]));
    const removed = registry.parsedText(BOARD_PATH, TEXT);
    const remaining = registry.parsedText(OTHER_PATH, NEWER);

    registry.setView(viewOf([OTHER_PATH]));

    expect(registry.parsedText(BOARD_PATH, TEXT)).not.toBe(removed);
    expect(registry.parsedText(OTHER_PATH, NEWER)).toBe(remaining);
  });

  it("drops nothing while there is no view", () => {
    const registry = new CanvasFrameRegistry();
    registry.setView(viewOf([BOARD_PATH]));
    const first = registry.parsedText(BOARD_PATH, TEXT);

    registry.setView(null);

    expect(registry.parsedText(BOARD_PATH, TEXT)).toBe(first);
  });

  it("keeps a parse made before the first view when that view has the board", () => {
    const registry = new CanvasFrameRegistry();
    const early = registry.parsedText(BOARD_PATH, TEXT);

    registry.setView(viewOf([BOARD_PATH]));

    expect(registry.parsedText(BOARD_PATH, TEXT)).toBe(early);
  });
});
