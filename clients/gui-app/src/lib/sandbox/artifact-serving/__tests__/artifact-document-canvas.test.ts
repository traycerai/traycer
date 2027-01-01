import {
  HtmlSource,
  locatePassage,
  SEARCHED_PAGE_MAX_CHARS,
} from "@traycer/html-source";
import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_INBOUND_MESSAGE_BYTES } from "../../bridge-host";
import {
  CANVAS_SCROLLED_LISTS_MAX,
  parseCanvasBox,
  parseCanvasElement,
  parseCanvasScroll,
} from "../../canvas-bridge";
import { buildHtmlSelectionPrelude } from "../../canvas-bootstrap";
import { buildArtifactDocument } from "../artifact-document";
import { buildHtmlViewerPrelude } from "../../html-viewer-bootstrap";
import { buildPageFindPrelude } from "../../page-find-prelude";
import {
  closeComposedPages,
  installPaintObserver,
  installSightObserver,
  loaded,
  NONCE,
  optionsFor,
  request,
  runComposedPage,
  scriptsOf,
  UNMARKED_PAGES,
  type ObserverRecord,
  type Page,
  type Posted,
  windows,
} from "./composed-page-support";

function runCanvasPage(markup: string): Page {
  return runComposedPage(buildArtifactDocument(markup, optionsFor(true)));
}

afterEach(closeComposedPages);

const STAMP = "data-traycer-pos";
const STAMP_PATTERN = new RegExp(` ${STAMP}="\\d+"`, "g");

/** The first element of `markup`, put in a web component on the page. */
function inShadowRoot(page: Page, markup: string): Element {
  const host = page.window.document.createElement("div");
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = markup;
  page.window.document.body.append(host);
  const element = root.firstElementChild;
  if (element === null) throw new Error("no element in the markup");
  return element;
}

interface Area {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

/**
 * What `scrollIntoView` brings into view: the box on screen and its scroll
 * margins, which count in the element's own pixels, `zoom` of them on screen.
 */
function areaBroughtIntoView(
  box: DOMRect,
  style: CSSStyleDeclaration,
  zoom: number,
): Area {
  const margin = (value: string) => (parseFloat(value) || 0) * zoom;
  return {
    top: box.top - margin(style.scrollMarginTop),
    right: box.right + margin(style.scrollMarginRight),
    bottom: box.bottom + margin(style.scrollMarginBottom),
    left: box.left - margin(style.scrollMarginLeft),
  };
}

describe("canvas documents stamp source positions", () => {
  it("stamps every element with its original start-tag offset", () => {
    const html = "<div><p>a</p><p>b</p></div>";
    const composed = buildArtifactDocument(html, optionsFor(true));
    expect(composed).toContain(
      `<div ${STAMP}="0"><p ${STAMP}="5">a</p><p ${STAMP}="13">b</p></div>`,
    );
  });

  it("counts offsets in the page as authored, doctype included", () => {
    const html = "<!doctype html><section><p>x</p></section>";
    const composed = buildArtifactDocument(html, optionsFor(true));
    // The builder lifts the doctype out, but a marker still names the
    // authored offset or the editor would edit the wrong element.
    expect(composed).toContain(`<section ${STAMP}="15"><p ${STAMP}="24">x</p>`);
    expect(html.slice(15, 23)).toBe("<section");
    expect(html.slice(24, 26)).toBe("<p");
  });

  it("points every marker at the start tag it stamps", () => {
    const html =
      "<main>\n  <h1 class='t'>Title</h1>\n  <ul><li>one</li><li>two</li></ul>\n</main>";
    const composed = buildArtifactDocument(html, optionsFor(true));
    const markers = [
      ...composed.matchAll(new RegExp(`<(\\w+)[^>]*${STAMP}="(\\d+)"`, "g")),
    ];
    expect(markers.map((match) => match[1])).toEqual([
      "main",
      "h1",
      "ul",
      "li",
      "li",
    ]);
    for (const [, tag, offset] of markers) {
      expect(html.slice(Number(offset), Number(offset) + tag.length + 1)).toBe(
        `<${tag}`,
      );
    }
  });

  it("replaces a marker the author already wrote instead of trusting it", () => {
    const html = `<p ${STAMP}="999">x</p>`;
    const composed = buildArtifactDocument(html, optionsFor(true));
    expect(composed).toContain(`<p ${STAMP}="0">x</p>`);
    expect(composed).not.toContain(`${STAMP}="999"`);
  });

  it("stamps elements only, never text or comments that look like tags", () => {
    const html = "<!-- <b>no</b> --><p>&lt;i&gt;</p>";
    const composed = buildArtifactDocument(html, optionsFor(true));
    expect([...composed.matchAll(STAMP_PATTERN)]).toHaveLength(1);
    expect(composed).toContain(`<p ${STAMP}="18">`);
  });
});

describe("the canvas bootstrap is a separate script", () => {
  const html = "<p>hi</p>";

  it("follows the ordinary bootstrap and precedes the page", () => {
    const composed = buildArtifactDocument(html, optionsFor(true));
    const scripts = scriptsOf(composed);
    expect(scripts).toHaveLength(3);
    expect(scripts[1]).toContain("traycer/canvas/hit-test");
    expect(scripts[1]).toContain(JSON.stringify(NONCE));
    expect(scripts[0]).not.toContain("traycer/canvas/");
    expect(composed.indexOf(scripts[0])).toBeLessThan(
      composed.indexOf(scripts[1]),
    );
    expect(composed.indexOf(scripts[1])).toBeLessThan(
      composed.indexOf(`<p ${STAMP}`),
    );
  });

  it("hands the bootstrap the curated style list", () => {
    const [, canvasScript] = scriptsOf(
      buildArtifactDocument(html, optionsFor(true)),
    );
    expect(canvasScript).toContain('"styleProperties":["display"');
  });

  it("differs from the ordinary document only in its channel, stamps and readiness flags", () => {
    const ordinary = buildArtifactDocument(html, optionsFor(false));
    const canvas = buildArtifactDocument(html, optionsFor(true));
    const [, canvasScript] = scriptsOf(canvas);
    // A board is not a page the frame navigates between, so its bootstrap
    // carries no page role where the ordinary document carries "found", and
    // the viewer prelude only plain pages get is replaced by the canvas channel.
    expect(
      canvas
        .replace(canvasScript, "")
        .replace(STAMP_PATTERN, "")
        .replace('"canvas":true', '"canvas":false')
        .replace('"artifactPage":null', '"artifactPage":"found"'),
    ).toBe(ordinary.replace(buildHtmlViewerPrelude(), ""));
  });
});

describe("an ordinary document is untouched by the canvas option", () => {
  const pages = [
    "<p>hi</p>",
    "<!doctype html><title>t</title><div class='a'>b</div>",
    "<main>\n<a href='x.html'>x</a></main>",
  ];

  it.each(pages)(
    "builds the same bytes whether canvas is omitted or false: %s",
    (html) => {
      expect(buildArtifactDocument(html, optionsFor(false))).toBe(
        buildArtifactDocument(html, optionsFor(undefined)),
      );
    },
  );

  it.each(pages)(
    "carries only the viewer and find preludes after the bootstrap, no stamps and no canvas channel: %s",
    (html) => {
      const composed = buildArtifactDocument(html, optionsFor(undefined));
      expect(scriptsOf(composed)).toHaveLength(3);
      expect(composed).toContain(
        buildHtmlViewerPrelude() + buildPageFindPrelude(),
      );
      expect(composed).not.toContain(STAMP);
      expect(composed).not.toContain("traycer/canvas/");
      expect(composed).not.toContain("canvasBootstrap");
    },
  );

  it("keeps the page's own bytes after the bootstrap, unstamped", () => {
    const html = "<p   class=x >spaced</p>";
    const composed = buildArtifactDocument(html, optionsFor(false));
    expect(composed.endsWith(`</script>${html}`)).toBe(true);
  });
});

describe("a commentable html page", () => {
  const html =
    "<main><p id='deep'>Deep</p><a href='other.html'>away</a></main>";

  it("is the plain page plus position stamps and the selection script, with the plain bootstrap", () => {
    const plain = buildArtifactDocument(html, optionsFor(false));
    const page = buildArtifactDocument(html, {
      ...optionsFor(true),
      canvasLinks: "native",
    });
    const selection = buildHtmlSelectionPrelude(NONCE, true);

    // A board would swap the viewer prelude for the canvas channel and set
    // the bootstrap's canvas flag. A commentable page adds to the plain one.
    expect(page).not.toBe(plain);
    expect(page).toContain(selection);
    // The zoom script's touch listeners must come first; see documentParts.
    expect(page.indexOf(buildHtmlViewerPrelude())).toBeLessThan(
      page.indexOf(selection),
    );
    expect(page.replace(STAMP_PATTERN, "").replace(selection, "")).toBe(plain);
  });
});

/**
 * Presses a key and returns whether the page kept the event (not cancelled),
 * after the page's deferred verdict callbacks, captured from its own window
 * timer and run once the whole dispatch is over, have run.
 */
function pressAndSettle(
  page: Page,
  target: Element,
  init: KeyboardEventInit,
): boolean {
  const deferred: Array<() => void> = [];
  const pageSetTimeout = page.window.setTimeout;
  page.window.setTimeout = (handler) => {
    if (typeof handler !== "function") {
      throw new Error("expected a callback timer in the key fixture");
    }
    return deferred.push(() => {
      Reflect.apply(handler, page.window, []);
    });
  };
  try {
    const kept = target.dispatchEvent(
      new page.window.KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        ...init,
      }),
    );
    for (const callback of deferred.splice(0)) callback();
    return kept;
  } finally {
    page.window.setTimeout = pageSetTimeout;
  }
}

describe("the canvas bootstrap in a running page", () => {
  const MARKUP = `<p style="color: red">hello</p><button>go</button>`;

  it("stays silent until the page has loaded", () => {
    const page = runCanvasPage(MARKUP);
    page.deliver(request(1, "set-mode", { mode: "play" }));
    page.window.dispatchEvent(
      new page.window.ErrorEvent("error", { message: "early" }),
    );
    expect(page.canvasPosts()).toEqual([]);
  });

  const painted = (page: Page) =>
    page
      .canvasPosts()
      .filter((message) => message.method === "traycer/canvas/painted");

  it("reports its first paint once", () => {
    const page = runCanvasPage(MARKUP);
    loaded(page);
    expect(painted(page)).toEqual([]);

    // First paint and first contentful paint are two entries.
    page.paint();
    page.paint();

    expect(painted(page)).toEqual([
      {
        jsonrpc: "2.0",
        method: "traycer/canvas/painted",
        params: { nonce: NONCE },
      },
    ]);
  });

  it("reports a paint that came before it loaded", () => {
    const page = runCanvasPage(MARKUP);
    page.paint();
    expect(painted(page)).toEqual([]);

    loaded(page);

    expect(painted(page)).toHaveLength(1);
  });

  it("says how far it is scrolled, and scrolls where it is told", () => {
    const page = runCanvasPage(MARKUP);
    loaded(page);
    Object.defineProperty(page.window, "scrollX", { value: 3 });
    Object.defineProperty(page.window, "scrollY", { value: 240 });
    const scrolls: unknown[] = [];
    page.window.scrollTo = (options: unknown) => {
      scrolls.push(options);
    };

    page.deliver(request(1, "scroll-position", {}));
    page.deliver(request(2, "scroll-to", { x: 5, y: 60 }));

    expect(page.canvasPosts()).toEqual([
      {
        jsonrpc: "2.0",
        id: 1,
        result: { x: 3, y: 240, lists: [], nonce: NONCE },
      },
      { jsonrpc: "2.0", id: 2, result: { nonce: NONCE } },
    ]);
    expect(scrolls).toEqual([{ left: 5, top: 60, behavior: "instant" }]);
  });

  it.each([
    ["no position", {}],
    ["half a position", { x: 1 }],
    ["a number as text", { x: "1", y: 2 }],
    ["a null coordinate", { x: 1, y: null }],
  ])("does not scroll to %s", (_label, params) => {
    const page = runCanvasPage(MARKUP);
    loaded(page);
    const scrolls: unknown[] = [];
    page.window.scrollTo = (options: unknown) => {
      scrolls.push(options);
    };

    page.deliver(request(1, "scroll-to", params));

    expect(page.canvasPosts()).toEqual([]);
    expect(scrolls).toEqual([]);
  });

  describe("lists scrolled inside the page", () => {
    /** jsdom has no layout, so the offsets and `scrollTo` are written on. */
    function listAt(
      page: Page,
      selector: string,
      left: number,
      top: number,
    ): { readonly element: Element; readonly scrolls: unknown[] } {
      const element = page.window.document.querySelector(selector);
      if (element === null) throw new Error(`no ${selector} in the fixture`);
      const scrolls: unknown[] = [];
      Object.defineProperties(element, {
        scrollLeft: { value: left },
        scrollTop: { value: top },
        scrollTo: { value: (options: unknown) => scrolls.push(options) },
      });
      return { element, scrolls };
    }

    /** The list at the bottom of ten boxes, beside another just like it. */
    const deep = (name: string): string =>
      `${"<div>".repeat(10)}<ul class="${name}"></ul>${"</div>".repeat(10)}`;

    const LISTS = `<div id="list"></div><p class="twin"></p><p class="twin"></p>${deep("first")}${deep("second")}`;

    interface LoadedPage {
      readonly page: Page;
      readonly pageScrolls: unknown[];
    }

    const loadedLists = (): LoadedPage => loadedPage(LISTS);

    function loadedPage(markup: string): LoadedPage {
      const page = runCanvasPage(markup);
      loaded(page);
      const pageScrolls: unknown[] = [];
      page.window.scrollTo = (options: unknown) => {
        pageScrolls.push(options);
      };
      return { page, pageScrolls };
    }

    /** The lists the page reports, as the app reads them. */
    function reported(page: Page) {
      page.deliver(request(9, "scroll-position", {}));
      return parseCanvasScroll(page.canvasPosts().at(-1)?.result)?.lists;
    }

    it("reports each scrolled list with a selector that finds only it", () => {
      const { page } = loadedLists();
      const named = listAt(page, "#list", 0, 40).element;
      const nested = listAt(page, ".second", 7, 0).element;

      for (const list of [named, nested])
        list.dispatchEvent(new page.window.Event("scroll"));

      const lists = reported(page);
      const selector = lists?.[1].selector ?? "";
      expect(lists).toEqual([
        { selector: "#list", x: 0, y: 40 },
        { selector, x: 7, y: 0 },
      ]);
      expect([...page.window.document.querySelectorAll(selector)]).toEqual([
        nested,
      ]);
    });

    it("leaves out a list that is gone and one that is back at its top", () => {
      const { page } = loadedLists();
      const gone = listAt(page, ".first", 0, 40).element;
      const atTop = listAt(page, "#list", 0, 0).element;
      for (const list of [gone, atTop])
        list.dispatchEvent(new page.window.Event("scroll"));

      gone.remove();

      expect(reported(page)).toEqual([]);
    });

    it("carries a full set of lists, and takes a new one once another is gone", () => {
      const count = CANVAS_SCROLLED_LISTS_MAX + 1;
      const { page } = loadedPage(
        Array.from({ length: count }, (_, i) => `<p id="n${i}"></p>`).join(""),
      );
      const lists = Array.from(
        { length: count },
        (_, i) => listAt(page, `#n${i}`, 0, 1).element,
      );
      for (const list of lists)
        list.dispatchEvent(new page.window.Event("scroll"));
      const last = { selector: `#n${count - 1}`, x: 0, y: 1 };
      reported(page);
      // As posted: the app's own reading stops at the same number.
      expect(page.canvasPosts().at(-1)?.result?.lists).toHaveLength(
        CANVAS_SCROLLED_LISTS_MAX,
      );
      expect(reported(page)).not.toContainEqual(last);

      lists[0].remove();
      lists[count - 1].dispatchEvent(new page.window.Event("scroll"));

      expect(reported(page)).toContainEqual(last);
    });

    it("keeps the answer under the bridge's limit when ids are long and not ASCII", () => {
      const ids = Array.from(
        { length: CANVAS_SCROLLED_LISTS_MAX },
        (_, i) => `${"界".repeat(1900)}-${i}`,
      );
      const { page } = loadedPage(
        ids.map((id) => `<p id="${id}"></p>`).join(""),
      );
      for (const i of ids.keys())
        listAt(page, `[id$="-${i}"]`, 0, 1).element.dispatchEvent(
          new page.window.Event("scroll"),
        );

      expect(reported(page)).not.toHaveLength(0);
      const answer = JSON.stringify(page.canvasPosts().at(-1));
      expect(new TextEncoder().encode(answer).length).toBeLessThan(
        MAX_INBOUND_MESSAGE_BYTES,
      );
    });

    it("scrolls the list it is told to, and reports it at once", () => {
      const { page } = loadedLists();
      const list = listAt(page, "#list", 0, 40);

      page.deliver(
        request(1, "scroll-to", {
          x: 0,
          y: 0,
          lists: [{ selector: "#list", x: 0, y: 40 }],
        }),
      );

      expect(list.scrolls).toEqual([{ left: 0, top: 40, behavior: "instant" }]);
      // No scroll event yet: the page knows it moved this one.
      expect(reported(page)).toEqual([{ selector: "#list", x: 0, y: 40 }]);
    });

    it.each([
      ["fits two elements", ".twin"],
      ["fits none", "#gone"],
      ["is not a selector", "#("],
    ])("leaves a list alone when the selector %s", (_label, selector) => {
      const { page, pageScrolls } = loadedLists();
      const twin = listAt(page, ".twin", 0, 0);
      const other = listAt(page, "#list", 0, 0);

      page.deliver(
        request(1, "scroll-to", {
          x: 0,
          y: 60,
          lists: [
            { selector, x: 0, y: 40 },
            { selector: "#list", x: 0, y: 10 },
          ],
        }),
      );

      expect(twin.scrolls).toEqual([]);
      expect(other.scrolls).toEqual([
        { left: 0, top: 10, behavior: "instant" },
      ]);
      expect(pageScrolls).toHaveLength(1);
      expect(page.canvasPosts()).toEqual([
        { jsonrpc: "2.0", id: 1, result: { nonce: NONCE } },
      ]);
    });

    it("skips malformed entries, and still scrolls the page and the rest", () => {
      const { page, pageScrolls } = loadedLists();
      const list = listAt(page, "#list", 0, 0);

      page.deliver(
        request(1, "scroll-to", {
          x: 5,
          y: 60,
          lists: [
            null,
            "#list",
            { x: 1, y: 1 },
            { selector: "#list", x: "1", y: 1 },
            { selector: "#list", x: 1 },
            { selector: "#list", x: 2, y: 30 },
          ],
        }),
      );

      expect(pageScrolls).toEqual([{ left: 5, top: 60, behavior: "instant" }]);
      expect(list.scrolls).toEqual([{ left: 2, top: 30, behavior: "instant" }]);
    });
  });

  it("answers set-mode with the nonce once loaded", () => {
    const page = runCanvasPage(MARKUP);
    loaded(page);
    page.deliver(request(1, "set-mode", { mode: "play" }));
    expect(page.canvasPosts()).toEqual([
      { jsonrpc: "2.0", id: 1, result: { nonce: NONCE } },
    ]);
  });

  it.each([
    [
      "a wrong nonce",
      {
        ...request(1, "set-mode", { mode: "play" }),
        params: { mode: "play", nonce: "other" },
      },
    ],
    [
      "no nonce",
      { ...request(1, "set-mode", { mode: "play" }), params: { mode: "play" } },
    ],
    ["no id", { ...request(1, "set-mode", { mode: "play" }), id: undefined }],
    ["an unknown mode", request(1, "set-mode", { mode: "draw" })],
    ["an unknown method", request(1, "delete-everything", {})],
    ["a non-numeric point", request(1, "hit-test", { x: "1", y: 2 })],
  ])("ignores %s", (_label, message) => {
    const page = runCanvasPage(MARKUP);
    loaded(page);
    page.deliver(message);
    expect(page.canvasPosts()).toEqual([]);
  });

  it("answers a box request that names nothing with no box", () => {
    const page = runCanvasPage(MARKUP);
    loaded(page);
    page.deliver(request(1, "element-box", {}));
    expect(page.canvasPosts()).toEqual([
      {
        jsonrpc: "2.0",
        id: 1,
        result: { box: null, drawn: false, cutOff: false, nonce: NONCE },
      },
    ]);
  });

  it("ignores a message that did not come from the parent", () => {
    const page = runCanvasPage(MARKUP);
    loaded(page);
    page.deliverFrom(request(1, "set-mode", { mode: "play" }), null);
    expect(page.canvasPosts()).toEqual([]);
  });

  it("answers a hit-test with an element the host's parser accepts", () => {
    const page = runCanvasPage(MARKUP);
    loaded(page);
    const paragraph = page.window.document.querySelector("p");
    page.window.document.elementFromPoint = () => paragraph;
    page.deliver(request(2, "hit-test", { x: 3, y: 4 }));

    const [answer] = page.canvasPosts();
    expect(answer.id).toBe(2);
    expect(answer.result?.nonce).toBe(NONCE);
    const element = parseCanvasElement(answer.result?.element);
    expect(element).toMatchObject({
      marker: 0,
      tagName: "p",
      textPreview: "hello",
      generated: false,
    });
  });

  it("marks an element with no stamp as generated", () => {
    const page = runCanvasPage(MARKUP);
    loaded(page);
    const injected = page.window.document.createElement("span");
    page.window.document.body.append(injected);
    page.window.document.elementFromPoint = () => injected;
    page.deliver(request(3, "hit-test", { x: 0, y: 0 }));

    const element = parseCanvasElement(page.canvasPosts()[0].result?.element);
    expect(element).toMatchObject({ marker: null, generated: true });
  });

  it.each(UNMARKED_PAGES)(
    "names no container for an element of a page $which",
    ({ rest }) => {
      // The marker is the file's own, so it says nothing of where this is.
      const page = runComposedPage(
        buildArtifactDocument(
          `<section data-tid="s"><p data-traycer-pos="0">hello</p></section>${rest}`,
          { ...optionsFor(true), canvasLinks: "native" },
        ),
      );
      loaded(page);
      const paragraph = page.window.document.querySelector("p");
      page.window.document.elementFromPoint = () => paragraph;
      page.deliver(request(1, "hit-test", { x: 3, y: 4 }));
      page.deliver(request(2, "literal-ancestor", { selector: "p" }));

      const [hit, ancestor] = page.canvasPosts();
      expect(parseCanvasElement(hit.result?.element)).toMatchObject({
        marker: null,
        generated: true,
      });
      expect(ancestor.result).toEqual({ element: null, nonce: NONCE });
    },
  );

  it("answers null for a hit-test that lands on nothing", () => {
    const page = runCanvasPage(MARKUP);
    loaded(page);
    page.window.document.elementFromPoint = () => null;
    page.deliver(request(4, "hit-test", { x: 0, y: 0 }));
    expect(page.canvasPosts()[0].result).toEqual({
      element: null,
      nonce: NONCE,
    });
  });

  // The browser says what it sees of an element with the next picture it draws,
  // and a page that is not drawn has to wait for that.
  it("answers where an element is before the browser has said what it sees of it, and says once it has", () => {
    const page = runComposedPage(
      buildArtifactDocument(`<p data-tid="hero">hello</p>`, {
        ...optionsFor(true),
        canvasLinks: "native",
      }),
    );
    loaded(page);
    const element = page.window.document.querySelector("p");
    if (element === null) throw new Error("the page has no paragraph");
    // jsdom lays nothing out, and one of no size is never cut off.
    Object.defineProperty(element, "getBoundingClientRect", {
      value: () => new DOMRect(0, 0, 100, 20),
    });
    const watched = { tid: "hero", watchesSight: true };
    page.deliver(request(2, "element-box", watched));
    expect(page.canvasPosts().at(-1)).toMatchObject({
      id: 2,
      result: { box: { width: 100 }, cutOff: false },
    });

    page.see(element, 0);
    expect(page.canvasPosts().at(-1)).toMatchObject({
      method: "traycer/canvas/sight",
    });

    page.deliver(request(3, "element-box", watched));
    expect(page.canvasPosts().at(-1)?.result).toMatchObject({ cutOff: true });
  });

  // The page scrolls it at the app's word, and what the browser saw before then
  // can still be on its way.
  it.each(["reveal-element", "keep-element-in-view"])(
    "goes by what it sees of an element after %s, not by what it saw before",
    (scroll) => {
      const page = runCanvasPage(`<p data-tid="hero">hello</p>`);
      loaded(page);
      const element = page.window.document.querySelector("p");
      if (element === null) throw new Error("the page has no paragraph");
      Object.defineProperty(element, "getBoundingClientRect", {
        value: () => new DOMRect(0, 0, 100, 20),
      });
      // jsdom neither scrolls nor says what is at a point.
      element.scrollIntoView = () => undefined;
      page.window.document.elementFromPoint = () => null;
      const watched = { tid: "hero", watchesSight: true };
      page.deliver(request(1, "element-box", watched));
      page.see(element, 0);
      const seenBefore = page.queueSight(element, 0);

      page.deliver(request(2, scroll, { tid: "hero" }));
      page.deliver(request(3, "element-box", watched));
      expect(page.canvasPosts().at(-1)?.result).toMatchObject({
        cutOff: false,
      });

      seenBefore();
      page.deliver(request(4, "element-box", watched));
      expect(page.canvasPosts().at(-1)?.result).toMatchObject({
        cutOff: false,
      });
    },
  );

  describe("the one element whose sight it watches", () => {
    /** Two paragraphs, each of a size; the line asks after the one named `hero`. */
    function twoParagraphs() {
      const page = runCanvasPage(`<p data-tid="hero">one</p><p>two</p>`);
      loaded(page);
      page.window.Element.prototype.getBoundingClientRect = () =>
        new DOMRect(0, 0, 100, 20);
      const [first, second] = page.window.document.querySelectorAll("p");
      return { page, first, second };
    }

    const watched = { tid: "hero", watchesSight: true };

    /** As a list that draws its rows anew does. */
    function writeAnew(row: Element): Element {
      const anew = row.cloneNode(true) as Element;
      row.replaceWith(anew);
      return anew;
    }

    function sights(page: Page): number {
      return page
        .canvasPosts()
        .filter(({ method }) => method === "traycer/canvas/sight").length;
    }

    function answer(page: Page, params: Record<string, unknown>): unknown {
      page.deliver(request(1, "element-box", params));
      return page.canvasPosts().at(-1)?.result?.cutOff;
    }

    it("watches the element its id has passed to from then on, unasked", () => {
      const { page, first, second } = twoParagraphs();
      answer(page, watched);
      page.see(first, 1);

      first.removeAttribute("data-tid");
      second.setAttribute("data-tid", "hero");
      page.see(first, 0);
      expect({ sights: sights(page), watched: page.watched() }).toEqual({
        sights: 0,
        watched: [second],
      });

      page.see(second, 0);
      expect(sights(page)).toBe(1);
      expect(answer(page, watched)).toBe(true);
    });

    it("forgets a cut-off answer it carried to another element once that is scrolled to", () => {
      const { page, first, second } = twoParagraphs();
      // jsdom neither scrolls nor says what is at a point.
      second.scrollIntoView = () => undefined;
      page.window.document.elementFromPoint = () => null;
      answer(page, watched);
      page.see(first, 0);
      first.removeAttribute("data-tid");
      second.setAttribute("data-tid", "hero");
      page.see(first, 1);

      page.deliver(request(2, "keep-element-in-view", { tid: "hero" }));

      expect(answer(page, watched)).toBe(false);
    });

    it.each(
      ["nothing", "two elements"].flatMap((names) =>
        ["sample", "question"].map((by) => ({ names, by })),
      ),
    )(
      "watches nothing once its locator names $names, found out at a $by",
      ({ names, by }) => {
        const { page, first, second } = twoParagraphs();
        answer(page, watched);
        page.see(first, 0);

        if (names === "nothing") first.removeAttribute("data-tid");
        else second.setAttribute("data-tid", "hero");
        if (by === "sample") page.see(first, 1);
        else expect(answer(page, watched)).toBe(false);

        expect({ sights: sights(page), watched: page.watched() }).toEqual({
          sights: 1,
          watched: [],
        });
        expect(answer(page, watched)).toBe(false);
      },
    );

    it("stops watching, and forgets its answer, at a word that wants no answer", () => {
      const { page, first } = twoParagraphs();
      answer(page, watched);
      page.see(first, 0);
      const posted = page.canvasPosts().length;

      page.deliver({
        jsonrpc: "2.0",
        method: "traycer/canvas/stop-watching-sight",
        params: { nonce: NONCE },
      });

      expect(page.watched()).toEqual([]);
      expect(page.canvasPosts()).toHaveLength(posted);
      expect(answer(page, watched)).toBe(false);
    });

    it("keeps its answer for the same element asked after by its id once it has one", () => {
      const page = runCanvasPage(`<p>one</p>`);
      loaded(page);
      const element = page.window.document.querySelector("p");
      if (element === null) throw new Error("the page has no paragraph");
      element.getBoundingClientRect = () => new DOMRect(0, 0, 100, 20);
      const byPlace = {
        marker: Number(element.getAttribute(STAMP)),
        watchesSight: true,
      };
      answer(page, byPlace);
      page.see(element, 0);

      element.setAttribute("data-tid", "hero");

      expect(answer(page, watched)).toBe(true);
    });

    // The id a comment writes goes on the element the browser last saw, also one a
    // script has put in the same drawing since the page was last asked.
    it("knows a shape written anew in its drawing by the id it is then given", () => {
      const page = runCanvasPage(`<svg style="overflow: hidden"><rect/></svg>`);
      loaded(page);
      page.window.Element.prototype.getBoundingClientRect = () =>
        new DOMRect(0, 0, 100, 20);
      const drawing = page.window.document.querySelector("svg");
      const shape = page.window.document.querySelector("rect");
      if (drawing === null || shape === null)
        throw new Error("the page has no drawing");
      const marker = Number(shape.getAttribute(STAMP));
      answer(page, { marker, watchesSight: true });
      writeAnew(shape);
      page.see(drawing, 0);

      page.deliver(
        request(2, "stamp-tid", { marker, tagName: "rect", tid: "comment" }),
      );
      const byId = { tid: "comment", watchesSight: true };
      const first = answer(page, byId);
      // The browser's next picture, for a watch begun anew.
      page.see(drawing, 0);

      expect([first, answer(page, byId), sights(page)]).toEqual([
        true,
        true,
        1,
      ]);
    });

    // A script can write an element anew, under its id, again and again.
    it("keeps its answer for an element written anew under its id, and says nothing of the new one", () => {
      const { page, first } = twoParagraphs();
      answer(page, watched);
      page.see(first, 0);
      const anew = writeAnew(first);

      expect(answer(page, watched)).toBe(true);
      page.see(anew, 0);
      expect(sights(page)).toBe(1);
    });

    // A question can come before the browser has drawn the new element.
    it("keeps its answer while asked again about a new element the browser has not seen", () => {
      const { page, first } = twoParagraphs();
      answer(page, watched);
      page.see(first, 0);
      const anew = writeAnew(first);
      expect(answer(page, watched)).toBe(true);

      expect(answer(page, watched)).toBe(true);

      page.see(anew, 0);
      expect(sights(page)).toBe(1);
    });

    it("carries its answer on once only, to rows written anew with none of them seen", () => {
      const { page, first } = twoParagraphs();
      answer(page, watched);
      page.see(first, 0);
      const second = writeAnew(first);
      expect(answer(page, watched)).toBe(true);
      const third = writeAnew(second);

      expect(answer(page, watched)).toBe(false);

      const fourth = writeAnew(third);
      expect(answer(page, watched)).toBe(false);
      // Until the browser sees one, and says it is cut off.
      page.see(fourth, 0);
      expect(sights(page)).toBe(2);
      expect(answer(page, watched)).toBe(true);
    });

    /** Rows written anew look alike, so the one watched is told by identity. */
    function expectWatched(page: Page, row: Element): void {
      expect(page.watched()).toHaveLength(1);
      expect(page.watched()[0]).toBe(row);
    }

    /**
     * The line has been told that `first` is cut off, and the page has taken up
     * two elements written in its place since, each at a sample of the one
     * before, which it refused.
     */
    function takenUpTwice() {
      const { page, first } = twoParagraphs();
      answer(page, watched);
      page.see(first, 0);
      const second = writeAnew(first);
      page.see(first, 1);
      expectWatched(page, second);
      const third = writeAnew(second);
      page.see(second, 0);
      expectWatched(page, third);
      return { page, third };
    }

    // In a list drawn anew at each picture, taking up the new element at each
    // sample would have the browser at it for as long as the list draws.
    it("takes up no further element unasked once nothing speaks for its answer", () => {
      const { page, third } = takenUpTwice();
      const fourth = writeAnew(third);

      page.see(third, 0);
      expectWatched(page, third);

      answer(page, watched);
      expectWatched(page, fourth);
    });

    it("says nothing is cut off of the second element it took up unasked", () => {
      const { page } = takenUpTwice();

      expect(answer(page, watched)).toBe(false);
    });

    // The app's answer is still "cut off", which the browser can yet deny.
    it.each([
      { seen: "in view", ratio: 1, told: 1, says: "one sight" },
      { seen: "cut off", ratio: 0, told: 0, says: "no sight" },
    ])(
      "tells $says of the second element it took up unasked, seen $seen",
      ({ ratio, told }) => {
        const { page, third } = takenUpTwice();
        const before = sights(page);

        page.see(third, ratio);

        expect(sights(page)).toBe(before + told);
      },
    );
  });

  // What a drawing shows beyond its own box can be in view while the box is not.
  it.each([
    { drawing: "overflow: hidden", cutOff: true },
    { drawing: "overflow: clip; overflow-clip-margin: 8px", cutOff: false },
    { drawing: "overflow: hidden; overflow-clip-margin: 8px", cutOff: false },
  ])(
    "says whether a shape of a drawing with $drawing is cut off: $cutOff",
    ({ drawing, cutOff }) => {
      const page = runCanvasPage(
        `<svg style="${drawing}"><rect data-tid="shape"/></svg>`,
      );
      loaded(page);
      const svg = page.window.document.querySelector("svg");
      const shape = page.window.document.querySelector("rect");
      if (svg === null || shape === null)
        throw new Error("the page has no drawing");
      Object.defineProperty(shape, "getBoundingClientRect", {
        value: () => new DOMRect(0, 0, 100, 20),
      });
      const watched = { tid: "shape", watchesSight: true };
      page.deliver(request(1, "element-box", watched));
      page.see(svg, 0);

      page.deliver(request(2, "element-box", watched));
      expect(page.canvasPosts().at(-1)?.result).toMatchObject({ cutOff });
    },
  );

  it("answers an element-box for a unique marker, and null for a missing or ambiguous one", () => {
    const page = runCanvasPage(MARKUP);
    loaded(page);
    page.deliver(request(5, "element-box", { marker: 0 }));
    expect(parseCanvasBox(page.canvasPosts()[0].result?.box)).not.toBeNull();

    page.deliver(request(6, "element-box", { marker: 12345 }));
    expect(page.canvasPosts()[1].result).toEqual({
      box: null,
      drawn: false,
      cutOff: false,
      nonce: NONCE,
    });

    // Two elements claiming one marker cannot be told apart, so neither is.
    const twin = page.window.document.createElement("i");
    twin.setAttribute(STAMP, "0");
    page.window.document.body.append(twin);
    page.deliver(request(7, "element-box", { marker: 0 }));
    expect(page.canvasPosts()[2].result).toEqual({
      box: null,
      drawn: false,
      cutOff: false,
      nonce: NONCE,
    });
  });

  it("scrolls the located element to the centre and answers whether it found one", () => {
    const page = runCanvasPage(`<p data-tid="hero">hello</p><p>other</p>`);
    loaded(page);
    // jsdom has no scrollIntoView; record which element the page asked to scroll.
    const scrolled: Array<{ element: Element; options: unknown }> = [];
    page.window.Element.prototype.scrollIntoView = function (
      this: Element,
      options: boolean | ScrollIntoViewOptions | undefined,
    ) {
      scrolled.push({ element: this, options });
    };

    page.deliver(request(8, "reveal-element", { tid: "hero" }));
    expect(page.canvasPosts().at(-1)?.result).toEqual({
      revealed: true,
      nonce: NONCE,
    });
    expect(scrolled).toEqual([
      {
        element: page.window.document.querySelector('[data-tid="hero"]'),
        options: { block: "center", inline: "nearest" },
      },
    ]);

    page.deliver(request(9, "reveal-element", { tid: "gone" }));
    expect(page.canvasPosts().at(-1)?.result).toEqual({
      revealed: false,
      nonce: NONCE,
    });
    expect(scrolled).toHaveLength(1);
  });

  it("brings into view what is in an element with no box of its own, asked to keep it there", () => {
    const page = runCanvasPage(
      `<div data-tid="hero" style="display: contents"><p>hello</p></div>`,
    );
    loaded(page);
    const held = page.window.document.querySelector("p");
    if (held === null) throw new Error("the page has no paragraph");
    // jsdom lays nothing out: only this has a box, and nothing is over it.
    Object.defineProperty(held, "getClientRects", {
      value: () => [new DOMRect()],
    });
    page.window.document.elementFromPoint = () => null;
    const scrolled = new Set<Element>();
    page.window.Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.add(this);
    };

    page.deliver(request(8, "keep-element-in-view", { tid: "hero" }));

    expect([...scrolled]).toEqual([held]);
  });

  it.each([
    { what: "on a page at 50%", zoom: 0.5 },
    { what: "on a page at 200%", zoom: 2 },
    { what: "in a browser that doesn't tell an element's zoom", zoom: null },
  ])(
    "keeps an element clear of a fixed bar by the same room on screen $what",
    ({ zoom }) => {
      const page = runCanvasPage(
        `<header style="position: fixed">bar</header><p data-tid="hero" style="color: red">hello</p>`,
      );
      loaded(page);
      const { document } = page.window;
      const bar = document.querySelector("header");
      const held = document.querySelector("p");
      if (bar === null || held === null) throw new Error("the page is short");
      // jsdom lays nothing out: the bar is 64 high on screen.
      Object.defineProperty(bar, "getBoundingClientRect", {
        value: () => new DOMRect(0, 0, 400, 64),
      });
      Object.defineProperties(held, {
        getBoundingClientRect: {
          value: () => new DOMRect(10, 300, 100, 20),
        },
        ...(zoom === null ? {} : { currentCSSZoom: { value: zoom } }),
      });
      document.elementFromPoint = () => bar;
      const areas: Area[] = [];
      held.scrollIntoView = () => {
        areas.push(
          areaBroughtIntoView(
            held.getBoundingClientRect(),
            held.style,
            zoom ?? 1,
          ),
        );
      };
      const style = held.style.cssText;

      page.deliver(request(8, "keep-element-in-view", { tid: "hero" }));

      expect(areas.at(-1)).toEqual({
        top: 300 - 64 - 12,
        right: 110,
        bottom: 320 + 12,
        left: 10,
      });
      expect(held.style.cssText).toBe(style);
    },
  );

  describe("a comment's id on a live element", () => {
    const TWO = `<p>one</p><p data-tid="kept">two</p>`;
    const stamp = (id: number) =>
      request(id, "stamp-tid", { marker: 0, tagName: "p", tid: "comment" });
    const tids = (page: Page) =>
      Array.from(page.window.document.querySelectorAll("p"), (element) =>
        element.getAttribute("data-tid"),
      );
    const copyFirst = (page: Page) => {
      const first = page.window.document.querySelector("p");
      if (first === null) throw new Error("no paragraph");
      first.after(first.cloneNode(true));
    };

    it("is refused on an element the page's script has copied", () => {
      const page = runCanvasPage(TWO);
      loaded(page);
      copyFirst(page);

      page.deliver(stamp(1));

      expect(page.canvasPosts()).toEqual([
        { jsonrpc: "2.0", id: 1, result: { stamped: false, nonce: NONCE } },
      ]);
      expect(tids(page)).toEqual([null, null, "kept"]);
    });

    it("is taken off every element that has it, and no other id", () => {
      const page = runCanvasPage(TWO);
      loaded(page);
      page.deliver(stamp(1));
      copyFirst(page);
      expect(tids(page)).toEqual(["comment", "comment", "kept"]);

      page.deliver(request(2, "unstamp-tid", { tid: "comment" }));

      expect(page.canvasPosts().at(-1)).toEqual({
        jsonrpc: "2.0",
        id: 2,
        result: { unstamped: true, nonce: NONCE },
      });
      expect(tids(page)).toEqual([null, null, "kept"]);
    });
  });

  describe("a saved text on a live element", () => {
    const BOARD = `<h1>Title</h1><p>Old<b>bold</b></p><p>Last</p>`;
    const PARAGRAPH = BOARD.indexOf("<p>Old");
    const ATTRIBUTE = ` data-tid="t1"`;
    const EDIT = {
      marker: PARAGRAPH,
      tid: "t1",
      index: 0,
      before: "Old",
      after: "Longer",
      // Last place first, each a place in the file before the edit.
      shifts: [
        { at: BOARD.indexOf("Old"), delta: "Longer".length - "Old".length },
        { at: PARAGRAPH + "<p".length, delta: ATTRIBUTE.length },
      ],
    };

    function send(markup: string, edit: Record<string, unknown>) {
      const page = runCanvasPage(markup);
      loaded(page);
      const before = page.window.document.body.innerHTML;
      page.deliver(request(1, "set-text", edit));
      const elements = Array.from(
        page.window.document.body.querySelectorAll("*"),
      );
      return {
        result: page.canvasPosts().at(-1)?.result,
        before,
        after: page.window.document.body.innerHTML,
        elements,
        markers: elements.map((element) => element.getAttribute(STAMP)),
      };
    }

    it.each([
      ["its marker", BOARD, EDIT],
      [
        "its id",
        BOARD.replace("<p>Old", `<p${ATTRIBUTE}>Old`),
        { ...EDIT, marker: null, shifts: [] },
      ],
    ])("changes the text of the element found by %s", (_by, markup, edit) => {
      const { result, elements } = send(markup, edit);

      expect(result).toMatchObject({ changed: true });
      expect(elements[1].getAttribute("data-tid")).toBe("t1");
      expect(elements[1].textContent).toBe("Longerbold");
    });

    it("moves the markers after each of the two places, as in the saved file", () => {
      const { markers } = send(BOARD, EDIT);
      const saved = `<h1>Title</h1><p${ATTRIBUTE}>Longer<b>bold</b></p><p>Last</p>`;

      expect(markers).toEqual(
        ["<h1", "<p data-tid", "<b>", "<p>Last"].map((tag) =>
          String(saved.indexOf(tag)),
        ),
      );
    });

    it("changes nothing when the element's text is not the one that was retyped", () => {
      const { result, before, after } = send(BOARD, {
        ...EDIT,
        before: "Other",
      });

      expect(result).toMatchObject({ changed: false });
      expect(after).toBe(before);
    });

    it("leaves no text node behind for an emptied text", () => {
      const { elements } = send(BOARD, { ...EDIT, after: "" });

      expect(
        Array.from(elements[1].childNodes, (node) => node.nodeName),
      ).toEqual(["B"]);
    });

    describe("put back into an element that was emptied", () => {
      const SAVED = `<h1>Title</h1><p${ATTRIBUTE}>Old</p><p>Last</p>`;
      const CONTENT = SAVED.indexOf("Old");
      const EMPTYING = {
        marker: null,
        tid: "t1",
        index: 0,
        before: "Old",
        after: "",
        shifts: [{ at: CONTENT, delta: -"Old".length }],
      };
      const UNDOING = {
        ...EMPTYING,
        before: "",
        after: "Old",
        shifts: [{ at: CONTENT, delta: "Old".length }],
      };

      function emptied() {
        const page = runCanvasPage(SAVED);
        loaded(page);
        page.deliver(request(1, "set-text", EMPTYING));
        const { body } = page.window.document;
        const [, paragraph, last] = body.querySelectorAll("*");
        return { page, body, paragraph, last };
      }

      it("shows the text again and moves the markers after it", () => {
        const { page, paragraph, last } = emptied();
        expect(last.getAttribute(STAMP)).toBe(
          String(SAVED.indexOf("<p>Last") - "Old".length),
        );

        page.deliver(request(2, "set-text", UNDOING));

        expect(page.canvasPosts().at(-1)?.result).toMatchObject({
          changed: true,
        });
        expect(paragraph.textContent).toBe("Old");
        expect(last.getAttribute(STAMP)).toBe(String(SAVED.indexOf("<p>Last")));
      });

      it.each(["theirs", "<b></b>"])(
        "leaves the element alone once it holds %s",
        (content) => {
          const { page, body, paragraph } = emptied();
          paragraph.innerHTML = content;
          const before = body.innerHTML;

          page.deliver(request(2, "set-text", UNDOING));

          expect(page.canvasPosts().at(-1)?.result).toMatchObject({
            changed: false,
          });
          expect(body.innerHTML).toBe(before);
        },
      );
    });
  });

  describe("describing an element by locator", () => {
    const TAGGED = `<p data-tid="hero" style="color: red">hello</p><p>other</p>`;
    const describeElement = (
      page: Page,
      id: number,
      locator: Record<string, unknown>,
    ) => {
      page.deliver(request(id, "describe-element", locator));
      return page.canvasPosts().at(-1);
    };

    it("answers with the element as it is now, after the page hid it", () => {
      const page = runCanvasPage(TAGGED);
      loaded(page);
      const before = parseCanvasElement(
        describeElement(page, 1, { tid: "hero" })?.result?.element,
      );
      expect(before).toMatchObject({ tid: "hero" });
      expect(before?.computedStyles).not.toContainEqual({
        property: "display",
        value: "none",
      });

      // A hidden element has no point to hit-test, so a refresh by locator
      // is the only way to see what an edit just did to it.
      page.window.document
        .querySelector("[data-tid=hero]")
        ?.setAttribute("style", "display: none");
      const after = parseCanvasElement(
        describeElement(page, 2, { tid: "hero" })?.result?.element,
      );
      expect(after).toMatchObject({
        tid: "hero",
        tagName: "p",
      });
      expect(after?.computedStyles).toContainEqual({
        property: "display",
        value: "none",
      });
    });

    it("finds the same element by its stamped marker", () => {
      const page = runCanvasPage(TAGGED);
      loaded(page);
      const element = parseCanvasElement(
        describeElement(page, 1, { marker: 0 })?.result?.element,
      );
      expect(element).toMatchObject({
        marker: 0,
        tid: "hero",
        generated: false,
      });
    });

    it("finds an element by a selector that matches it alone", () => {
      const page = runCanvasPage(TAGGED);
      loaded(page);
      const element = parseCanvasElement(
        describeElement(page, 1, { selector: "p:nth-of-type(2)" })?.result
          ?.element,
      );
      expect(element).toMatchObject({ tagName: "p", textPreview: "other" });
    });

    // Valid and matching one element, so only its length can refuse it.
    const TOO_LONG = `[data-tid="hero"]${":not(.a)".repeat(130)}`;

    it.each([
      ["matches nothing", "article"],
      ["matches two elements", "p"],
      ["is not a selector", "#("],
      ["is over the length limit", TOO_LONG],
    ])(
      "answers no element for a selector that %s, and goes on answering",
      (_label, selector) => {
        const page = runCanvasPage(TAGGED);
        loaded(page);

        expect(describeElement(page, 1, { selector })?.result).toEqual({
          element: null,
          nonce: NONCE,
        });
        expect(
          parseCanvasElement(
            describeElement(page, 2, { tid: "hero" })?.result?.element,
          ),
        ).toMatchObject({ tid: "hero" });
      },
    );

    it.each([
      ["an unknown tid", { tid: "missing" }],
      ["an unknown marker", { marker: 12345 }],
      ["a locator naming nothing", {}],
    ])("answers no element for %s", (_label, locator) => {
      const page = runCanvasPage(TAGGED);
      loaded(page);
      expect(describeElement(page, 1, locator)?.result).toEqual({
        element: null,
        nonce: NONCE,
      });
    });

    it("answers no element when two share the tid", () => {
      const page = runCanvasPage(TAGGED);
      loaded(page);
      const twin = page.window.document.createElement("span");
      twin.setAttribute("data-tid", "hero");
      page.window.document.body.append(twin);
      expect(describeElement(page, 1, { tid: "hero" })?.result).toEqual({
        element: null,
        nonce: NONCE,
      });
    });

    it("answers nothing for a wrong nonce", () => {
      const page = runCanvasPage(TAGGED);
      loaded(page);
      page.deliver({
        ...request(1, "describe-element", { tid: "hero" }),
        params: { tid: "hero", nonce: "other" },
      });
      expect(page.canvasPosts()).toEqual([]);
    });
  });

  it("reports a page error with the nonce after load", () => {
    const page = runCanvasPage(MARKUP);
    loaded(page);
    // Built inside the page's realm, as the bootstrap's `instanceof` needs.
    const thrown: unknown = page.window.eval("new Error('boom')");
    page.window.dispatchEvent(
      new page.window.ErrorEvent("error", { message: "boom", error: thrown }),
    );
    const [error] = page.canvasPosts();
    expect(error.method).toBe("traycer/canvas/page-error");
    expect(error.params).toMatchObject({ message: "boom", nonce: NONCE });
    expect(typeof error.params?.stack).toBe("string");
  });

  it("keeps clicks from the page's own handlers while editing, and lets them through in play", () => {
    const page = runCanvasPage(MARKUP);
    loaded(page);
    let clicks = 0;
    const button = page.window.document.querySelector("button");
    button?.addEventListener("click", () => {
      clicks += 1;
    });
    const click = () =>
      button?.dispatchEvent(
        new page.window.MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          button: 0,
        }),
      );

    click();
    expect(clicks).toBe(0);

    page.deliver(request(8, "set-mode", { mode: "play" }));
    click();
    expect(clicks).toBe(1);

    page.deliver(request(9, "set-mode", { mode: "edit" }));
    click();
    expect(clicks).toBe(1);
  });

  it("blocks a board control inside the html scrollbar marker while editing", () => {
    const page = runCanvasPage(
      "<div data-traycer-html-scrollbars><button>authored control</button></div>",
    );
    loaded(page);
    let clicks = 0;
    const button = page.window.document.querySelector("button");
    button?.addEventListener("click", () => {
      clicks += 1;
    });
    const click = () =>
      button?.dispatchEvent(
        new page.window.MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          button: 0,
          detail: 1,
        }),
      );

    expect(click()).toBe(false);
    expect(clicks).toBe(0);

    page.deliver(request(10, "set-mode", { mode: "play" }));
    expect(click()).toBe(true);
    expect(clicks).toBe(1);
  });

  describe("Escape", () => {
    const shortcutPosts = (page: Page) =>
      page.posted.filter(
        (message) => message.method === "traycer/notifications/shortcut",
      );
    function pressEscape(page: Page, init: KeyboardEventInit): boolean {
      return page.window.document.body.dispatchEvent(
        new page.window.KeyboardEvent("keydown", {
          code: "Escape",
          key: "Escape",
          bubbles: true,
          cancelable: true,
          ...init,
        }),
      );
    }

    it("tells the app about a bare Escape while editing, and keeps it from the page", () => {
      const page = runCanvasPage(MARKUP);
      loaded(page);
      let pageSaw = 0;
      page.window.document.body.addEventListener("keydown", () => {
        pageSaw += 1;
      });
      expect(pressEscape(page, {})).toBe(false);
      expect(pageSaw).toBe(0);
      expect(shortcutPosts(page)).toEqual([
        {
          jsonrpc: "2.0",
          method: "traycer/notifications/shortcut",
          params: {
            key: "Escape",
            code: "Escape",
            ctrl: false,
            meta: false,
            alt: false,
            shift: false,
            nonce: NONCE,
          },
        },
      ]);
    });

    it.each([
      ["Shift", { shiftKey: true }],
      ["Ctrl", { ctrlKey: true }],
      ["Meta", { metaKey: true }],
      ["Alt", { altKey: true }],
    ])("leaves Escape with %s to the page", (_label, init) => {
      const page = runCanvasPage(MARKUP);
      loaded(page);
      expect(pressEscape(page, init)).toBe(true);
      expect(shortcutPosts(page)).toEqual([]);
    });

    it("leaves other keys to the page", () => {
      const page = runCanvasPage(MARKUP);
      loaded(page);
      expect(pressEscape(page, { code: "KeyA", key: "a" })).toBe(true);
      expect(shortcutPosts(page)).toEqual([]);
    });

    describe("while the page is tried out", () => {
      const POPUP = `<div id="popup" class="open"><button id="inner">x</button></div>`;
      function playing(): Page {
        const page = runCanvasPage(POPUP);
        loaded(page);
        page.deliver(request(1, "set-mode", { mode: "play" }));
        return page;
      }
      const pressSettled = (page: Page): boolean =>
        pressAndSettle(page, page.window.document.body, {
          code: "Escape",
          key: "Escape",
        });

      it("lets the page see a bare Escape it does nothing with, and tells the app once the dispatch is over", () => {
        const page = playing();
        let pageSaw = 0;
        page.window.document.body.addEventListener("keydown", () => {
          pageSaw += 1;
        });

        expect(pressSettled(page)).toBe(true);

        expect(pageSaw).toBe(1);
        expect(shortcutPosts(page)).toHaveLength(1);
      });

      it("lets go of a web component's text field first when the board is fullscreen", () => {
        const page = playing();
        page.deliver({
          jsonrpc: "2.0",
          method: "ui/notifications/host-context-changed",
          params: { displayMode: "fullscreen" },
        });
        const field = inShadowRoot(page, `<input>`);
        if (!(field instanceof page.window.HTMLElement)) {
          throw new Error("the field is no HTML element");
        }
        field.focus();
        const root = field.getRootNode();
        if (!(root instanceof page.window.ShadowRoot)) {
          throw new Error("the field is in no shadow root");
        }
        expect(root.activeElement).toBe(field);

        pressAndSettle(page, field, {
          code: "Escape",
          key: "Escape",
          composed: true,
        });
        expect(root.activeElement).toBeNull();
        expect(shortcutPosts(page)).toEqual([]);

        pressSettled(page);
        expect(shortcutPosts(page)).toHaveLength(1);
      });

      it("tells the app nothing of an Escape the page cancelled", () => {
        const page = playing();
        page.window.document.body.addEventListener("keydown", (event) => {
          event.preventDefault();
        });

        expect(pressSettled(page)).toBe(false);

        expect(shortcutPosts(page)).toEqual([]);
      });

      it.each([
        [
          "removes an element",
          (page: Page) =>
            page.window.document.getElementById("inner")?.remove(),
        ],
        [
          "changes a class value",
          (page: Page) =>
            page.window.document
              .getElementById("popup")
              ?.classList.remove("open"),
        ],
      ])(
        "still tells the app when the page only %s without cancelling Escape",
        (_label, mutate) => {
          const page = playing();
          page.window.document.body.addEventListener("keydown", () => {
            mutate(page);
          });

          pressSettled(page);

          expect(shortcutPosts(page)).toHaveLength(1);
        },
      );

      it("keeps a covered page from seeing Escape, and tells the app at once", () => {
        const page = playing();
        page.deliver(request(2, "set-covered", { covered: true }));
        let pageSaw = 0;
        page.window.document.body.addEventListener("keydown", () => {
          pageSaw += 1;
        });

        expect(pressEscape(page, {})).toBe(false);

        expect(pageSaw).toBe(0);
        expect(shortcutPosts(page)).toHaveLength(1);
      });
    });

    it("says nothing before the page has loaded", () => {
      const page = runCanvasPage(MARKUP);
      pressEscape(page, {});
      expect(shortcutPosts(page)).toEqual([]);
    });
  });

  describe("left and right arrows", () => {
    const shortcutPosts = (page: Page) =>
      page.posted.filter(
        (message) => message.method === "traycer/notifications/shortcut",
      );
    function pressArrow(
      page: Page,
      target: Element,
      init: KeyboardEventInit,
    ): boolean {
      return pressAndSettle(page, target, {
        code: "ArrowRight",
        key: "ArrowRight",
        ...init,
      });
    }
    function playing(markup: string): Page {
      const page = runCanvasPage(markup);
      loaded(page);
      page.deliver(request(1, "set-mode", { mode: "play" }));
      return page;
    }

    it("tells the app about a bare arrow the playing page left alone, and never cancels it", () => {
      const page = playing(MARKUP);
      let pageSaw = 0;
      page.window.document.body.addEventListener("keydown", () => {
        pageSaw += 1;
      });
      expect(pressArrow(page, page.window.document.body, {})).toBe(true);
      expect(pageSaw).toBe(1);
      expect(shortcutPosts(page)).toEqual([
        {
          jsonrpc: "2.0",
          method: "traycer/notifications/shortcut",
          params: {
            key: "ArrowRight",
            code: "ArrowRight",
            ctrl: false,
            meta: false,
            alt: false,
            shift: false,
            nonce: NONCE,
          },
        },
      ]);
    });

    it.each([
      ["on the body", (page: Page) => page.window.document.body],
      // The page's own listener on window was added after the prelude's, so
      // it runs after it; the prelude still honours its cancellation.
      ["on the window, added after the prelude", (page: Page) => page.window],
    ])(
      "leaves an arrow the page cancelled %s to the page",
      (_label, target) => {
        const page = playing(MARKUP);
        target(page).addEventListener("keydown", (event: Event) => {
          event.preventDefault();
        });
        pressArrow(page, page.window.document.body, {});
        expect(shortcutPosts(page)).toEqual([]);
      },
    );

    it.each([
      ["a text field", `<input id="t">`],
      ["a slider", `<div id="t" role="slider" tabindex="0"></div>`],
      [
        "a tab inside a tab list",
        `<div role="tablist"><button id="t" role="tab">a</button></div>`,
      ],
    ])("leaves an arrow pressed in %s to the page", (_label, markup) => {
      const page = playing(markup);
      const target = page.window.document.getElementById("t");
      if (target === null) throw new Error("no target");
      pressArrow(page, target, {});
      expect(shortcutPosts(page)).toEqual([]);
    });

    it("leaves an arrow pressed in a web component's text field to the page", () => {
      const page = playing(MARKUP);
      pressArrow(page, inShadowRoot(page, `<input>`), { composed: true });
      expect(shortcutPosts(page)).toEqual([]);
    });

    it.each([
      ["Shift", { shiftKey: true }],
      ["Alt", { altKey: true }],
      ["ArrowDown", { code: "ArrowDown", key: "ArrowDown" }],
    ])("leaves %s to the page", (_label, init) => {
      const page = playing(MARKUP);
      pressArrow(page, page.window.document.body, init);
      expect(shortcutPosts(page)).toEqual([]);
    });

    it("leaves arrows to the page while editing", () => {
      const page = runCanvasPage(MARKUP);
      loaded(page);
      pressArrow(page, page.window.document.body, {});
      expect(shortcutPosts(page)).toEqual([]);
    });
  });

  describe("a wheel on the playing page", () => {
    const panPosts = (page: Page) =>
      page.posted.filter((message) => message.method === "traycer/canvas/pan");
    /** Returns true when the page kept the event (not cancelled). */
    function wheel(page: Page, target: Element, deltaY: number): boolean {
      return target.dispatchEvent(
        new page.window.WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          composed: true,
          deltaY,
        }),
      );
    }
    function playing(markup: string): Page {
      const page = runCanvasPage(markup);
      loaded(page);
      page.deliver(request(1, "set-mode", { mode: "play" }));
      return page;
    }
    /** jsdom has no layout, so scrollability is written onto the element. */
    function scroller(page: Page): Element {
      const element = page.window.document.querySelector("#scroller");
      if (element === null) throw new Error("no scroller in the fixture");
      return withRoom(element);
    }
    function withRoom(element: Element): Element {
      Object.defineProperty(element, "scrollHeight", { value: 200 });
      Object.defineProperty(element, "clientHeight", { value: 50 });
      return element;
    }
    const SCROLLER = `<div id="scroller" style="overflow-y: auto"><p>tall</p></div>`;

    it("hands a gesture nothing under the cursor can scroll to the canvas as a pan", () => {
      const page = playing(MARKUP);
      expect(wheel(page, page.window.document.body, 40)).toBe(false);
      expect(panPosts(page)).toEqual([
        {
          jsonrpc: "2.0",
          method: "traycer/canvas/pan",
          params: { dx: 0, dy: 40, nonce: NONCE },
        },
      ]);
    });

    it("leaves the wheel to an element that can still scroll that way, momentum included", () => {
      const page = playing(SCROLLER);
      const target = scroller(page);
      expect(wheel(page, target, 40)).toBe(true);
      // The element reaches its end mid-gesture: the 250ms latch keeps the
      // rest of this gesture off the canvas instead of flipping it into a pan.
      target.scrollTop = 150;
      wheel(page, target, 40);
      expect(panPosts(page)).toEqual([]);
    });

    it("leaves the wheel to a scroll area in a web component", () => {
      const page = playing(MARKUP);
      const target = withRoom(inShadowRoot(page, SCROLLER));
      expect(wheel(page, target, 40)).toBe(true);
      expect(panPosts(page)).toEqual([]);
    });

    it("pans with the next gesture once the element sits at its end", () => {
      const page = playing(SCROLLER);
      const target = scroller(page);
      target.scrollTop = 150;
      expect(wheel(page, target, 40)).toBe(false);
      expect(panPosts(page)).toHaveLength(1);
    });

    it("never pans while editing; the base wheel chaining keeps the event", () => {
      const page = runCanvasPage(MARKUP);
      loaded(page);
      wheel(page, page.window.document.body, 40);
      expect(panPosts(page)).toEqual([]);
    });
  });

  describe("text selection refresh", () => {
    const selectionPosts = (page: Page) =>
      page.posted.filter(
        (message) => message.method === "traycer/canvas/text-selection",
      );
    /** The bootstrap builds its selection observer after the ordinary one. */
    const selectionObserver = (page: Page): ObserverRecord => {
      const record = page.observers.at(-1);
      if (record === undefined) throw new Error("no selection observer");
      return record;
    };
    function elementOf(page: Page, selector: string): Element {
      const target = page.window.document.querySelector(selector);
      if (target === null) throw new Error(`no ${selector}`);
      return target;
    }
    function select(page: Page, selector: string): void {
      const target = elementOf(page, selector);
      const range = page.window.document.createRange();
      range.selectNodeContents(target);
      const selection = page.window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    const changeSelection = (page: Page): void => {
      page.window.document.dispatchEvent(
        new page.window.Event("selectionchange"),
      );
    };

    it("reports a selection once per frame however many things asked", () => {
      const page = runCanvasPage(MARKUP);
      loaded(page);
      select(page, "p");
      changeSelection(page);
      page.window.dispatchEvent(new page.window.Event("resize"));
      page.window.document.body.dispatchEvent(new page.window.Event("scroll"));
      selectionObserver(page).callback();
      expect(selectionPosts(page)).toEqual([]);

      page.flushFrames();
      expect(selectionPosts(page)).toHaveLength(1);
      expect(selectionPosts(page)[0].params).toMatchObject({
        quote: "hello",
        start: 0,
        end: 5,
        nonce: NONCE,
      });
    });

    it("refreshes the same selection when the page scrolls, resizes or changes size", () => {
      const page = runCanvasPage(MARKUP);
      loaded(page);
      select(page, "p");
      changeSelection(page);
      page.flushFrames();

      page.window.document.body.dispatchEvent(new page.window.Event("scroll"));
      page.flushFrames();
      page.window.dispatchEvent(new page.window.Event("resize"));
      page.flushFrames();
      selectionObserver(page).callback();
      page.flushFrames();
      expect(selectionPosts(page)).toHaveLength(4);
    });

    it("watches the page root, and only the element that holds the selection", () => {
      const page = runCanvasPage(MARKUP);
      loaded(page);
      expect([...selectionObserver(page).observed]).toEqual([
        page.window.document.documentElement,
      ]);

      select(page, "p");
      changeSelection(page);
      page.flushFrames();
      const paragraph = elementOf(page, "p");
      const button = elementOf(page, "button");
      expect(selectionObserver(page).observed.has(paragraph)).toBe(true);

      select(page, "button");
      changeSelection(page);
      page.flushFrames();
      expect(selectionObserver(page).observed.has(button)).toBe(true);
      expect(selectionObserver(page).observed.has(paragraph)).toBe(false);
      expect(
        selectionObserver(page).observed.has(
          page.window.document.documentElement,
        ),
      ).toBe(true);
    });

    it("says nothing for a collapsed selection or one that spans the whole body", () => {
      const page = runCanvasPage(MARKUP);
      loaded(page);
      page.window.getSelection()?.removeAllRanges();
      page.window.dispatchEvent(new page.window.Event("resize"));
      page.flushFrames();
      expect(selectionPosts(page)).toEqual([]);

      const range = page.window.document.createRange();
      range.selectNodeContents(page.window.document.body);
      page.window.getSelection()?.addRange(range);
      page.window.dispatchEvent(new page.window.Event("resize"));
      page.flushFrames();
      expect(selectionPosts(page)).toEqual([]);
    });

    it("says nothing before the page has loaded", () => {
      const page = runCanvasPage(MARKUP);
      select(page, "p");
      changeSelection(page);
      page.flushFrames();
      expect(selectionPosts(page)).toEqual([]);
    });

    describe("with an explicit text target", () => {
      const NESTED = `<p data-tid="para">one <span>two</span> three</p><p>other</p>`;

      function targeted(target: Record<string, unknown> | null) {
        const page = runCanvasPage(NESTED);
        loaded(page);
        page.deliver(request(1, "set-text-selection-target", { target }));
        page.flushFrames();
        return page;
      }
      const lastSelection = (page: Page) => selectionPosts(page).at(-1)?.params;
      function selectText(
        page: Page,
        selector: string,
        from: number,
        to: number,
      ): void {
        const node = elementOf(page, selector).firstChild;
        if (node === null) throw new Error(`no text in ${selector}`);
        const range = page.window.document.createRange();
        range.setStart(node, from);
        range.setEnd(node, to);
        const selection = page.window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        changeSelection(page);
        page.flushFrames();
      }

      it("answers the request with the nonce", () => {
        const page = runCanvasPage(NESTED);
        loaded(page);
        page.deliver(
          request(7, "set-text-selection-target", { target: { tid: "para" } }),
        );
        expect(page.posted.find((message) => message.id === 7)?.result).toEqual(
          { nonce: NONCE },
        );
      });

      it("ignores a request with the wrong nonce or a malformed target", () => {
        const page = runCanvasPage(NESTED);
        loaded(page);
        page.deliver({
          ...request(1, "set-text-selection-target", {
            target: { tid: "para" },
          }),
          params: { target: { tid: "para" }, nonce: "other" },
        });
        page.deliver(
          request(2, "set-text-selection-target", { target: "para" }),
        );
        expect(
          page.posted.filter((message) => message.id === 1 || message.id === 2),
        ).toEqual([]);
      });

      it("measures offsets from the whole target even when the selection sits inside a nested span", () => {
        const page = targeted({ tid: "para" });
        selectText(page, "span", 0, 3);
        const params = lastSelection(page);
        expect(params).toMatchObject({
          quote: "two",
          start: 4,
          end: 7,
          nonce: NONCE,
        });
        expect(parseCanvasElement(params?.element)).toMatchObject({
          tid: "para",
          tagName: "p",
        });
        expect(
          page.window.document
            .querySelector("[data-tid=para]")
            ?.textContent.slice(4, 7),
        ).toBe("two");

        selectText(page, "span", 1, 3);
        expect(lastSelection(page)).toMatchObject({
          quote: "wo",
          start: 5,
          end: 7,
        });
      });

      it("reports a selection that spans the target's own text and its nested span", () => {
        const page = targeted({ tid: "para" });
        const paragraph = elementOf(page, "p");
        const span = elementOf(page, "span");
        const range = page.window.document.createRange();
        range.setStart(paragraph.firstChild ?? paragraph, 2);
        range.setEnd(span.firstChild ?? span, 2);
        page.window.getSelection()?.removeAllRanges();
        page.window.getSelection()?.addRange(range);
        changeSelection(page);
        page.flushFrames();
        expect(lastSelection(page)).toMatchObject({
          quote: "e tw",
          start: 2,
          end: 6,
        });
      });

      it("clears when the selection crosses out of the target", () => {
        const page = targeted({ tid: "para" });
        const paragraph = elementOf(page, "p");
        const other = page.window.document.querySelectorAll("p").item(1);
        const range = page.window.document.createRange();
        range.setStart(paragraph.firstChild ?? paragraph, 1);
        range.setEnd(other.firstChild ?? other, 2);
        page.window.getSelection()?.removeAllRanges();
        page.window.getSelection()?.addRange(range);
        changeSelection(page);
        page.flushFrames();
        expect(lastSelection(page)).toEqual({ selection: null, nonce: NONCE });
      });

      it("clears for a selection wholly outside the target, and when it collapses", () => {
        const page = targeted({ tid: "para" });
        selectText(page, "p:nth-of-type(2)", 0, 3);
        expect(lastSelection(page)).toEqual({ selection: null, nonce: NONCE });

        selectText(page, "span", 0, 3);
        expect(lastSelection(page)).toMatchObject({ quote: "two" });
        page.window.getSelection()?.removeAllRanges();
        changeSelection(page);
        page.flushFrames();
        expect(lastSelection(page)).toEqual({ selection: null, nonce: NONCE });
      });

      it("clears every selection for a target that matches nothing", () => {
        const page = targeted({ tid: "missing" });
        selectText(page, "span", 0, 3);
        expect(lastSelection(page)).toEqual({ selection: null, nonce: NONCE });
      });

      it("falls back to the common ancestor once the target is cleared", () => {
        const page = targeted({ tid: "para" });
        selectText(page, "span", 0, 3);
        expect(lastSelection(page)).toMatchObject({ start: 4 });

        page.deliver(request(2, "set-text-selection-target", { target: null }));
        page.flushFrames();
        const before = selectionPosts(page).length;
        selectText(page, "span", 0, 3);
        const params = lastSelection(page);
        expect(selectionPosts(page).length).toBeGreaterThan(before);
        expect(params).toMatchObject({ quote: "two", start: 0, end: 3 });
        expect(parseCanvasElement(params?.element)).toMatchObject({
          tagName: "span",
        });

        // No target again means a collapsed selection is silence, not a clear.
        const count = selectionPosts(page).length;
        page.window.getSelection()?.removeAllRanges();
        changeSelection(page);
        page.flushFrames();
        expect(selectionPosts(page)).toHaveLength(count);
      });
    });
  });

  describe("the live text snapshot", () => {
    const HERO = `<p data-tid="hero"></p>`;
    const BUDGET = 65_536;
    const byteLength = (value: string): number =>
      new TextEncoder().encode(value).length;
    function heroOf(page: Page): Element {
      const hero = page.window.document.querySelector("[data-tid=hero]");
      if (hero === null) throw new Error("no hero");
      return hero;
    }
    function describeHero(page: Page) {
      page.deliver(request(1, "describe-element", { tid: "hero" }));
      return parseCanvasElement(page.canvasPosts().at(-1)?.result?.element);
    }
    function loadedPage(markup: string): Page {
      const page = runCanvasPage(markup);
      loaded(page);
      return page;
    }

    it("reports the text of an element that holds only text", () => {
      const page = loadedPage(`<p data-tid="hero">Hello world</p>`);
      expect(describeHero(page)?.textSnapshot).toEqual({
        content: "Hello world",
        nodes: ["Hello world"],
        textOnly: true,
      });
    });

    it("reports an empty element as text-only with nothing in it", () => {
      expect(describeHero(loadedPage(HERO))?.textSnapshot).toEqual({
        content: "",
        nodes: [],
        textOnly: true,
      });
    });

    it("reports mixed content as not text-only, with the text beside the elements", () => {
      const page = loadedPage(`<p data-tid="hero">Hello <b>big</b> world</p>`);
      expect(describeHero(page)?.textSnapshot).toEqual({
        content: "Hello big world",
        nodes: ["Hello ", " world"],
        textOnly: false,
      });
    });

    it("reports a lone text node beside an element as a node, not text-only", () => {
      const page = loadedPage(`<h1 data-tid="hero">Title <i>x</i></h1>`);
      expect(describeHero(page)?.textSnapshot).toEqual({
        content: "Title x",
        nodes: ["Title "],
        textOnly: false,
      });
    });

    it("reports the text as it is now, after the page changed it", () => {
      const page = loadedPage(`<p data-tid="hero">Before</p>`);
      heroOf(page).textContent = "After a script ran";
      expect(describeHero(page)?.textSnapshot?.content).toBe(
        "After a script ran",
      );
    });

    it("reports entities decoded, as the page reads them", () => {
      const page = loadedPage(`<p data-tid="hero">a &amp; b</p>`);
      expect(describeHero(page)?.textSnapshot?.content).toBe("a & b");
    });

    it("sends it with a double-click too", () => {
      const page = loadedPage(`<p data-tid="hero">Hello</p>`);
      page.deliver(
        request(7, "set-text-selection-target", { target: { tid: "hero" } }),
      );
      heroOf(page).dispatchEvent(
        new page.window.MouseEvent("dblclick", {
          bubbles: true,
          cancelable: true,
        }),
      );
      const posted = page.posted.find(
        (message) => message.method === "traycer/canvas/double-click",
      );
      expect(parseCanvasElement(posted?.params?.element)?.textSnapshot).toEqual(
        {
          content: "Hello",
          nodes: ["Hello"],
          textOnly: true,
        },
      );
    });

    it("leaves it off a hit-test", () => {
      const page = loadedPage(`<p data-tid="hero">hi</p>`);
      page.window.document.elementFromPoint = () => heroOf(page);
      page.deliver(request(1, "hit-test", { x: 1, y: 1 }));
      const element = page.canvasPosts().at(-1)?.result?.element;
      expect(element).not.toHaveProperty("textSnapshot");
    });

    it("sends content and nodes of exactly 65536 bytes together in full", () => {
      const page = loadedPage(HERO);
      // One text node counts twice: once as the content, once as the node.
      heroOf(page).textContent = "a".repeat(BUDGET / 2);
      const snapshot = describeHero(page)?.textSnapshot;
      expect(snapshot).not.toBeNull();
      expect(
        byteLength(snapshot?.content ?? "") +
          (snapshot?.nodes ?? []).reduce(
            (sum, node) => sum + byteLength(node),
            0,
          ),
      ).toBe(BUDGET);
    });

    it("sends null, not a truncation, over the budget", () => {
      const page = loadedPage(HERO);
      heroOf(page).textContent = "a".repeat(BUDGET / 2 + 1);
      const described = describeHero(page);
      expect(described).toMatchObject({ tid: "hero", tagName: "p" });
      expect(described?.textSnapshot).toBeNull();
    });

    it("counts bytes, not characters, against the budget", () => {
      const page = loadedPage(HERO);
      heroOf(page).textContent = "€".repeat(11_000);
      expect(describeHero(page)?.textSnapshot).toBeNull();
    });

    it("sends null when an element has more than 1024 direct text nodes", () => {
      const page = loadedPage(HERO);
      const hero = heroOf(page);
      const nodes = (count: number): Text[] =>
        Array.from({ length: count }, () =>
          page.window.document.createTextNode("x"),
        );
      hero.append(...nodes(1024));
      expect(describeHero(page)?.textSnapshot?.nodes).toHaveLength(1024);

      hero.append(...nodes(1));
      expect(describeHero(page)?.textSnapshot).toBeNull();
    });
  });

  describe("double-click to retype", () => {
    const TEXT = `<p data-tid="para">one <span>two</span> three</p><p data-tid="other">other</p>`;
    const doubleClickPosts = (page: Page) =>
      page.posted.filter(
        (message) => message.method === "traycer/canvas/double-click",
      );

    function target(page: Page, locator: Record<string, unknown> | null): void {
      page.deliver(
        request(100, "set-text-selection-target", { target: locator }),
      );
    }
    function doubleClick(page: Page, selector: string): boolean {
      const element = page.window.document.querySelector(selector);
      if (element === null) throw new Error(`no ${selector}`);
      return element.dispatchEvent(
        new page.window.MouseEvent("dblclick", {
          bubbles: true,
          cancelable: true,
        }),
      );
    }

    it("reports the text target when it is double-clicked in Edit", () => {
      const page = runCanvasPage(TEXT);
      loaded(page);
      target(page, { tid: "para" });
      doubleClick(page, "[data-tid=para]");

      expect(doubleClickPosts(page)).toHaveLength(1);
      const params = doubleClickPosts(page)[0].params;
      expect(params?.nonce).toBe(NONCE);
      expect(parseCanvasElement(params?.element)).toMatchObject({
        tid: "para",
        tagName: "p",
      });
    });

    it("reports the target, not the nested element that was hit", () => {
      const page = runCanvasPage(TEXT);
      loaded(page);
      target(page, { tid: "para" });
      doubleClick(page, "span");

      expect(
        parseCanvasElement(doubleClickPosts(page)[0].params?.element),
      ).toMatchObject({ tid: "para", tagName: "p" });
    });

    it("keeps the double-click from the authored page and from the browser", () => {
      const page = runCanvasPage(TEXT);
      loaded(page);
      target(page, { tid: "para" });
      let pageSaw = 0;
      page.window.document
        .querySelector("[data-tid=para]")
        ?.addEventListener("dblclick", () => {
          pageSaw += 1;
        });

      // false means preventDefault ran, which also stops the word selection.
      expect(doubleClick(page, "span")).toBe(false);
      expect(pageSaw).toBe(0);
    });

    it("says nothing for a double-click outside the text target", () => {
      const page = runCanvasPage(TEXT);
      loaded(page);
      target(page, { tid: "para" });
      let pageSaw = 0;
      page.window.document
        .querySelector("[data-tid=other]")
        ?.addEventListener("dblclick", () => {
          pageSaw += 1;
        });

      expect(doubleClick(page, "[data-tid=other]")).toBe(true);
      expect(doubleClickPosts(page)).toEqual([]);
      expect(pageSaw).toBe(1);
    });

    it("says nothing when no text target was set", () => {
      const page = runCanvasPage(TEXT);
      loaded(page);
      expect(doubleClick(page, "[data-tid=para]")).toBe(true);
      expect(doubleClickPosts(page)).toEqual([]);
    });

    it("stops reporting once the text target is cleared", () => {
      const page = runCanvasPage(TEXT);
      loaded(page);
      target(page, { tid: "para" });
      target(page, null);
      expect(doubleClick(page, "[data-tid=para]")).toBe(true);
      expect(doubleClickPosts(page)).toEqual([]);
    });

    it("says nothing for a target that no longer resolves to one element", () => {
      const page = runCanvasPage(TEXT);
      loaded(page);
      target(page, { tid: "missing" });
      expect(doubleClick(page, "[data-tid=para]")).toBe(true);
      expect(doubleClickPosts(page)).toEqual([]);
    });

    it("does nothing in play mode, so the page's own handler runs", () => {
      const page = runCanvasPage(TEXT);
      loaded(page);
      target(page, { tid: "para" });
      page.deliver(request(101, "set-mode", { mode: "play" }));
      let pageSaw = 0;
      page.window.document
        .querySelector("[data-tid=para]")
        ?.addEventListener("dblclick", () => {
          pageSaw += 1;
        });

      expect(doubleClick(page, "[data-tid=para]")).toBe(true);
      expect(pageSaw).toBe(1);
      expect(doubleClickPosts(page)).toEqual([]);
    });

    it("reports again when Edit mode returns", () => {
      const page = runCanvasPage(TEXT);
      loaded(page);
      target(page, { tid: "para" });
      page.deliver(request(101, "set-mode", { mode: "play" }));
      page.deliver(request(102, "set-mode", { mode: "edit" }));
      doubleClick(page, "[data-tid=para]");
      expect(doubleClickPosts(page)).toHaveLength(1);
    });

    it("says nothing before the page has loaded", () => {
      const page = runCanvasPage(TEXT);
      doubleClick(page, "[data-tid=para]");
      expect(doubleClickPosts(page)).toEqual([]);
    });

    it("sends one report per double-click", () => {
      const page = runCanvasPage(TEXT);
      loaded(page);
      target(page, { tid: "para" });
      doubleClick(page, "[data-tid=para]");
      doubleClick(page, "span");
      expect(doubleClickPosts(page)).toHaveLength(2);
    });
  });

  describe("retype and text-range requests from the editing overlay", () => {
    const TEXT = `<p data-tid="para">one <span>two</span> three</p><p data-tid="other">other</p>`;
    const doubleClickPosts = (page: Page) =>
      page.posted.filter(
        (message) => message.method === "traycer/canvas/double-click",
      );
    const selectionPosts = (page: Page) =>
      page.posted.filter(
        (message) => message.method === "traycer/canvas/text-selection",
      );
    function elementOf(page: Page, selector: string): Element {
      const found = page.window.document.querySelector(selector);
      if (found === null) throw new Error(`no ${selector}`);
      return found;
    }
    /** jsdom has no layout, so the test says what is under the point. */
    function stubElementFromPoint(page: Page, under: Element | null): void {
      Object.defineProperty(page.window.document, "elementFromPoint", {
        configurable: true,
        value: () => under,
      });
    }

    describe("retype-at", () => {
      it("reports the nearest literal block with its full text when the point is over a nested inline", () => {
        const page = runCanvasPage(TEXT);
        loaded(page);
        stubElementFromPoint(page, elementOf(page, "span"));
        page.deliver(request(1, "retype-at", { x: 5, y: 5 }));

        expect(page.posted.find((message) => message.id === 1)?.result).toEqual(
          { nonce: NONCE },
        );
        expect(doubleClickPosts(page)).toHaveLength(1);
        expect(
          parseCanvasElement(doubleClickPosts(page)[0].params?.element),
        ).toMatchObject({
          tid: "para",
          tagName: "p",
          textSnapshot: {
            content: "one two three",
            nodes: ["one ", " three"],
            textOnly: false,
          },
        });
      });

      it("says nothing in play mode", () => {
        const page = runCanvasPage(TEXT);
        loaded(page);
        page.deliver(request(1, "set-mode", { mode: "play" }));
        stubElementFromPoint(page, elementOf(page, "span"));
        page.deliver(request(2, "retype-at", { x: 5, y: 5 }));

        expect(page.posted.find((message) => message.id === 2)?.result).toEqual(
          { nonce: NONCE },
        );
        expect(doubleClickPosts(page)).toEqual([]);
      });

      it("says nothing for a point over the page background or nothing at all", () => {
        const page = runCanvasPage(TEXT);
        loaded(page);
        stubElementFromPoint(page, page.window.document.body);
        page.deliver(request(1, "retype-at", { x: 5, y: 5 }));
        stubElementFromPoint(page, null);
        page.deliver(request(2, "retype-at", { x: 5, y: 5 }));

        expect(doubleClickPosts(page)).toEqual([]);
      });
    });

    describe("select-text-range", () => {
      /** Maps a point's x to the text node and offset the caret would land on. */
      function stubCaret(
        page: Page,
        carets: Record<number, { selector: string; offset: number }>,
      ): void {
        Object.defineProperty(page.window.document, "caretPositionFromPoint", {
          configurable: true,
          value: (x: number) => {
            const caret = carets[x];
            return {
              offsetNode: elementOf(page, caret.selector).firstChild,
              offset: caret.offset,
            };
          },
        });
      }
      function targeted() {
        const page = runCanvasPage(TEXT);
        loaded(page);
        page.deliver(
          request(1, "set-text-selection-target", { target: { tid: "para" } }),
        );
        page.flushFrames();
        return page;
      }
      const range = {
        start: { x: 1, y: 0 },
        end: { x: 2, y: 0 },
      };

      it("selects the real text between two points inside the target and reports its quote", () => {
        const page = targeted();
        stubCaret(page, {
          1: { selector: "[data-tid=para]", offset: 1 },
          2: { selector: "span", offset: 2 },
        });
        page.deliver(request(2, "select-text-range", range));
        page.flushFrames();

        expect(page.posted.find((message) => message.id === 2)?.result).toEqual(
          { nonce: NONCE },
        );
        const selection = page.window.getSelection();
        expect(selection?.rangeCount).toBe(1);
        expect(selection?.getRangeAt(0).toString()).toBe("ne tw");
        expect(selectionPosts(page).at(-1)?.params).toMatchObject({
          quote: "ne tw",
          start: 1,
          end: 6,
          nonce: NONCE,
        });
      });

      it("selects nothing when either end lands outside the target", () => {
        const page = targeted();
        const before = selectionPosts(page).length;
        stubCaret(page, {
          1: { selector: "[data-tid=para]", offset: 1 },
          2: { selector: "[data-tid=other]", offset: 3 },
        });
        page.deliver(request(2, "select-text-range", range));
        page.flushFrames();

        expect(page.window.getSelection()?.rangeCount).toBe(0);
        expect(selectionPosts(page)).toHaveLength(before);
      });

      it("selects nothing in play mode", () => {
        const page = targeted();
        page.deliver(request(3, "set-mode", { mode: "play" }));
        stubCaret(page, {
          1: { selector: "[data-tid=para]", offset: 1 },
          2: { selector: "span", offset: 2 },
        });
        page.deliver(request(4, "select-text-range", range));

        expect(page.window.getSelection()?.rangeCount).toBe(0);
      });
    });
  });

  describe("relative links", () => {
    function clickAnchor(page: Page, href: string): boolean {
      const anchor = page.window.document.createElement("a");
      anchor.setAttribute("href", href);
      page.window.document.body.append(anchor);
      return anchor.dispatchEvent(
        new page.window.MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          button: 0,
        }),
      );
    }
    const linkPosts = (page: Page) =>
      page.posted.filter(
        (message) => message.method === "traycer/canvas/relative-link",
      );

    it("forwards a same-origin link in play and stops the navigation", () => {
      const page = runCanvasPage(MARKUP);
      loaded(page);
      page.deliver(request(1, "set-mode", { mode: "play" }));
      expect(clickAnchor(page, "other.html#part")).toBe(false);
      expect(linkPosts(page)).toEqual([
        {
          jsonrpc: "2.0",
          method: "traycer/canvas/relative-link",
          params: { href: "other.html#part", nonce: NONCE },
        },
      ]);
    });

    it("forwards a link in a web component", () => {
      const page = runCanvasPage(MARKUP);
      loaded(page);
      page.deliver(request(1, "set-mode", { mode: "play" }));
      const anchor = inShadowRoot(page, `<a href="other.html">Next</a>`);
      const followed = anchor.dispatchEvent(
        new page.window.MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
      expect(followed).toBe(false);
      expect(linkPosts(page)).toHaveLength(1);
    });

    it("forwards nothing while editing", () => {
      const page = runCanvasPage(MARKUP);
      loaded(page);
      clickAnchor(page, "other.html");
      expect(linkPosts(page)).toEqual([]);
    });

    it("forwards a link that keeps this path but changes the query, even with a hash", () => {
      const page = runCanvasPage(MARKUP);
      loaded(page);
      page.deliver(request(1, "set-mode", { mode: "play" }));
      // The page is served at /page.html with no query, so this reloads it.
      expect(clickAnchor(page, "page.html?step=2#details")).toBe(false);
      expect(linkPosts(page)).toHaveLength(1);
    });

    it.each([
      ["a hash within this page", "#section"],
      ["a hash on this page's own path and query", "page.html#details"],
      ["an external page", "https://example.com/x.html"],
    ])("forwards nothing for %s in play", (_label, href) => {
      const page = runCanvasPage(MARKUP);
      loaded(page);
      page.deliver(request(1, "set-mode", { mode: "play" }));
      clickAnchor(page, href);
      expect(linkPosts(page)).toEqual([]);
    });
  });
});

/**
 * The tests above run the scripts by hand, after the page exists. A startup
 * failure is different: the page's own inline script throws while the
 * document is still being parsed, before `load`. Only a real parse of the
 * composed document, with jsdom executing its inline scripts in order,
 * shows what the prelude catches.
 */
describe("startup errors in a real composed document", () => {
  const PAGE_ERROR = "traycer/canvas/page-error";
  const READY = "traycer/notifications/document-ready";

  async function loadComposed(markup: string, canvas: boolean) {
    const composed = buildArtifactDocument(markup, optionsFor(canvas));
    const posted: Posted[] = [];
    const dom = new JSDOM(composed, {
      runScripts: "dangerously",
      url: "https://sandbox.test/page.html",
      // A script that throws is the point; keep jsdom from printing it.
      virtualConsole: new VirtualConsole(),
      beforeParse(window) {
        window.postMessage = (message: Posted) => {
          posted.push(message);
        };
        window.ResizeObserver = class {
          observe(): void {
            return;
          }
          unobserve(): void {
            return;
          }
        };
        window.requestAnimationFrame = () => 0;
        installPaintObserver(window);
        installSightObserver(window);
      },
    });
    const { window } = dom;
    windows.push(window);
    await new Promise<void>((resolve) => {
      window.addEventListener("load", () => resolve(), { once: true });
    });
    return { window, posted };
  }

  const pageErrors = (posted: readonly Posted[]) =>
    posted.filter((message) => message.method === PAGE_ERROR);
  const readyIndex = (posted: readonly Posted[]) =>
    posted.findIndex((message) => message.method === READY);
  const messages = (posted: readonly Posted[]) =>
    pageErrors(posted).map((message) => String(message.params?.message));

  it("reports a script that throws while the page loads, after document-ready", async () => {
    const { posted } = await loadComposed(
      `<p>hi</p><script>throw new Error("first-err")</script>`,
      true,
    );
    const ready = readyIndex(posted);
    const first = posted.findIndex((message) => message.method === PAGE_ERROR);
    expect(ready).toBeGreaterThanOrEqual(0);
    expect(first).toBeGreaterThan(ready);
    // Nothing reached the host before the document proved its nonce.
    expect(
      posted.slice(0, ready).filter((message) => message.method === PAGE_ERROR),
    ).toEqual([]);

    const [error] = pageErrors(posted);
    expect(error.params).toMatchObject({ nonce: NONCE });
    expect(error.params?.message).toContain("first-err");
    expect(error.params?.stack).toEqual(expect.stringContaining("first-err"));
  });

  it("reports a startup rejection the same way, with its stack", async () => {
    const { posted } = await loadComposed(
      `<p>hi</p><script>
        var rejection = new Event("unhandledrejection");
        rejection.reason = new Error("rejected-x");
        window.dispatchEvent(rejection);
      </script>`,
      true,
    );
    const [error] = pageErrors(posted);
    expect(posted.indexOf(error)).toBeGreaterThan(readyIndex(posted));
    expect(error.params).toMatchObject({ message: "rejected-x", nonce: NONCE });
    expect(error.params?.stack).toEqual(expect.stringContaining("rejected-x"));
  });

  it("keeps startup errors in the order they happened", async () => {
    const { posted } = await loadComposed(
      `<script>throw new Error("first-err")</script>
       <script>
         var rejection = new Event("unhandledrejection");
         rejection.reason = new Error("second-rej");
         window.dispatchEvent(rejection);
       </script>
       <script>throw new Error("third-err")</script>`,
      true,
    );
    const found = messages(posted);
    expect(found).toHaveLength(3);
    expect(found[0]).toContain("first-err");
    expect(found[1]).toContain("second-rej");
    expect(found[2]).toContain("third-err");
  });

  it("keeps only the first eight startup errors", async () => {
    const names = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"];
    const scripts = names
      .map((name) => `<script>throw new Error("err-${name}")</script>`)
      .join("");
    const { posted } = await loadComposed(`<p>hi</p>${scripts}`, true);
    const found = messages(posted);
    expect(found).toHaveLength(8);
    found.forEach((message, index) => {
      expect(message).toContain(`err-${names[index]}`);
    });
    expect(found.join(" ")).not.toContain("err-i");
  });

  it("sends errors that happen after load immediately, past the startup bound", async () => {
    const names = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
    const scripts = names
      .map((name) => `<script>throw new Error("err-${name}")</script>`)
      .join("");
    const { window, posted } = await loadComposed(scripts, true);
    expect(pageErrors(posted)).toHaveLength(8);

    const live: unknown = window.eval("new Error('live-now')");
    window.dispatchEvent(
      new window.ErrorEvent("error", { message: "live-now", error: live }),
    );
    expect(pageErrors(posted)).toHaveLength(9);
    expect(pageErrors(posted).at(-1)?.params).toMatchObject({
      message: "live-now",
      nonce: NONCE,
    });
  });

  it("posts nothing for a page that starts cleanly", async () => {
    const { posted } = await loadComposed(`<p>fine</p>`, true);
    expect(readyIndex(posted)).toBeGreaterThanOrEqual(0);
    expect(pageErrors(posted)).toEqual([]);
  });

  it("is not a canvas channel on an ordinary document", async () => {
    const { posted } = await loadComposed(
      `<p>hi</p><script>throw new Error("first-err")</script>`,
      false,
    );
    expect(pageErrors(posted)).toEqual([]);
    // The ordinary bootstrap still tells the app about the early error.
    expect(
      posted.some(
        (message) => message.method === "traycer/notifications/early-error",
      ),
    ).toBe(true);
  });
});

describe("passage-box", () => {
  const MARKUP =
    '<p>Plans start at <b style="scroll-margin-top: 7px; color: red">$10</b> a month</p>';
  const located = locatePassage(new HtmlSource(MARKUP), {
    quote: "$10",
    before: "Plans start at ",
    after: " a month",
  });
  if (located === null) throw new Error("the file has no quote");
  const PASSAGE = located.place;

  interface Box {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }

  /**
   * A loaded page with a layout for the quote and the element around it, which
   * keeps what it was asked to scroll. jsdom has neither way to scroll: here the
   * element's own scroll moves the quote in it, as a browser does. The boxes are
   * as they are on screen, `zoom` times the page's own pixels; null for a page
   * at 100% in a browser that doesn't tell an element's zoom.
   */
  function passagePage(around: Box, quoted: Box, zoom: number | null) {
    const page = runCanvasPage(MARKUP);
    let inside = quoted;
    const scrolledBy: ScrollToOptions[] = [];
    const broughtIntoView: {
      tag: string;
      block: ScrollLogicalPosition | undefined;
      inline: ScrollLogicalPosition | undefined;
      box: Area;
    }[] = [];
    const rect = ({ x, y, width, height }: Box): DOMRect =>
      new DOMRect(x, y, width, height);
    Object.defineProperty(
      page.window.Range.prototype,
      "getBoundingClientRect",
      { value: () => rect(inside) },
    );
    Object.defineProperties(page.window.Element.prototype, {
      getBoundingClientRect: { value: () => rect(around) },
      ...(zoom === null ? {} : { currentCSSZoom: { value: zoom } }),
      scrollBy: {
        value(options: ScrollToOptions) {
          scrolledBy.push(options);
          inside = {
            ...inside,
            x: inside.x - Number(options.left) * (zoom ?? 1),
            y: inside.y - Number(options.top) * (zoom ?? 1),
          };
        },
      },
      scrollIntoView: {
        value(this: HTMLElement, options: ScrollIntoViewOptions) {
          broughtIntoView.push({
            tag: this.localName,
            block: options.block,
            inline: options.inline,
            box: areaBroughtIntoView(rect(around), this.style, zoom ?? 1),
          });
        },
      },
    });
    loaded(page);
    const quotedElement = page.window.document.querySelector("b");
    if (quotedElement === null) throw new Error("the page has no quote");
    // jsdom has the four scroll margins and not their shorthand.
    Object.defineProperty(quotedElement.style, "scrollMargin", {
      set(this: CSSStyleDeclaration, value: string) {
        const [top, right, bottom, left] = value.split(" ");
        this.setProperty("scroll-margin-top", top);
        this.setProperty("scroll-margin-right", right);
        this.setProperty("scroll-margin-bottom", bottom);
        this.setProperty("scroll-margin-left", left);
      },
    });
    const ask = (params: Record<string, unknown>) => {
      page.deliver(request(1, "passage-box", params));
      return page.canvasPosts().at(-1)?.result;
    };
    return {
      ask,
      scrolledBy,
      broughtIntoView,
      style: () => quotedElement.style.cssText,
    };
  }

  const AROUND: Box = { x: 0, y: 50, width: 400, height: 200 };
  const QUOTED: Box = { x: 10, y: 100, width: 30, height: 20 };

  const { marker, ...withoutMarker } = PASSAGE;
  const { length, ...withoutLength } = PASSAGE;
  const { digest, ...withoutDigest } = PASSAGE;
  const { elementStart, ...withoutElementStart } = PASSAGE;
  const { start, ...withoutStart } = PASSAGE;

  it.each([
    { what: "no marker", params: withoutMarker },
    { what: "a marker that is text", params: { ...PASSAGE, marker: "1" } },
    {
      what: "a marker the page does not have",
      params: { ...PASSAGE, marker: Number(marker) + 1 },
    },
    { what: "no length", params: withoutLength },
    {
      what: "a shorter length than its text has",
      params: { ...PASSAGE, length: length - 1 },
    },
    { what: "no digest", params: withoutDigest },
    {
      what: "the digest of another text",
      params: { ...PASSAGE, digest: digest + 1 },
    },
    { what: "no start of the element", params: withoutElementStart },
    {
      what: "an end of the element that is text",
      params: { ...PASSAGE, elementEnd: "18" },
    },
    { what: "no start of the quote", params: withoutStart },
    {
      what: "a start of the quote that is text",
      params: { ...PASSAGE, start: String(start) },
    },
    {
      what: "a start of the quote before its element",
      params: { ...PASSAGE, start: elementStart - 1 },
    },
    {
      what: "an end of the quote past its element",
      params: { ...PASSAGE, end: PASSAGE.elementEnd + 1 },
    },
  ])("has no box for a question with $what", ({ params }) => {
    const { ask, scrolledBy, broughtIntoView } = passagePage(AROUND, QUOTED, 1);

    expect(ask({ ...params, reveal: true })).toEqual({
      box: null,
      nonce: NONCE,
    });
    expect(scrolledBy).toEqual([]);
    expect(broughtIntoView).toEqual([]);
  });

  /** As many letters as are read on one side of a quote. */
  const WORD = "abcdefgh".repeat(8);
  const PARTED = `<p>${`${WORD} `.repeat(2)}</p>`;

  it.each([
    {
      what: "a digit typed after an unseen character at its end",
      markup: "<p>Due <b>June 1</b>&#8203;</p>",
      passage: { quote: "June 1", before: "Due ", after: "" },
      edit: (paragraph: Element) => paragraph.append("5"),
    },
    {
      what: "a minus put before an unseen character at its start",
      markup: "<p>&#8288;<b>$10</b> a month</p>",
      passage: { quote: "$10", before: "", after: " a month" },
      edit: (paragraph: Element) => paragraph.prepend("-"),
    },
    {
      what: "a digit typed after several unseen characters",
      markup: "<p>Due <b>June 1</b>&#8203;&#8205;&shy;&#xFEFF;</p>",
      passage: { quote: "June 1", before: "Due ", after: "" },
      edit: (paragraph: Element) => paragraph.append("5"),
    },
    {
      what: "another emoji with the same first half after its words",
      markup: `<p><b>Order</b>${WORD}<i>🙂</i></p>`,
      passage: { quote: "Order", before: "", after: WORD },
      edit: (paragraph: Element) =>
        paragraph.lastElementChild?.replaceWith("🙃"),
    },
    {
      what: "another emoji with the same second half before its words",
      markup: `<p><i>\u{1F600}</i>${WORD}<b>Order</b></p>`,
      passage: { quote: "Order", before: WORD, after: "" },
      edit: (paragraph: Element) =>
        paragraph.firstElementChild?.replaceWith("\u{1F200}"),
    },
    {
      what: "a digit typed after it where the page is too long to be read on",
      markup: `<h1>Plan</h1>${PARTED}<p>Due <b>June 1</b></p>`,
      passage: { quote: "June 1", before: "Due ", after: "" },
      edit: (paragraph: Element, title: Element | null) => {
        paragraph.append("5");
        // All that is read before the quote, with the end of each line.
        const read = `\n\n${WORD} ${WORD} \nDue `.length;
        title?.replaceChildren("x".repeat(SEARCHED_PAGE_MAX_CHARS - read));
      },
    },
  ])("has no box for a quote with $what", ({ markup, passage, edit }) => {
    const place = locatePassage(new HtmlSource(markup), passage)?.place;
    if (place === undefined) throw new Error("the file has no quote");
    const boxAfter = (
      change: (paragraph: Element, title: Element | null) => void,
    ) => {
      const page = runCanvasPage(markup);
      const { x, y, width, height } = QUOTED;
      Object.defineProperty(
        page.window.Range.prototype,
        "getBoundingClientRect",
        { value: () => new DOMRect(x, y, width, height) },
      );
      loaded(page);
      const { document } = page.window;
      const paragraph = document.querySelector("p:last-of-type");
      if (paragraph === null) throw new Error("the page has no paragraph");
      change(paragraph, document.querySelector("h1"));
      page.deliver(request(1, "passage-box", { ...place, reveal: false }));
      return page.canvasPosts().at(-1)?.result;
    };

    expect(boxAfter(() => {})).toEqual({ box: QUOTED, nonce: NONCE });
    expect(boxAfter(edit)).toEqual({ box: null, nonce: NONCE });
  });

  it("scrolls nothing for a box that is only measured", () => {
    const { ask, scrolledBy, broughtIntoView } = passagePage(AROUND, QUOTED, 1);

    expect(ask({ ...PASSAGE, reveal: false })).toEqual({
      box: QUOTED,
      nonce: NONCE,
    });
    expect(scrolledBy).toEqual([]);
    expect(broughtIntoView).toEqual([]);
  });

  it.each([
    {
      // To the middle of the element: 2490 above and below its 20 of 5000.
      what: "near the start of a block far taller than the window",
      around: { x: 0, y: -1000, width: 400, height: 5000 },
      quoted: { x: 10, y: -990, width: 30, height: 20 },
      zoom: 1,
      scroll: { top: -2480, left: -175 },
      block: "center",
      box: { top: 1490, right: 215, bottom: 1510, left: 185 },
    },
    {
      // Longer than the element has room for: to its start.
      what: "taller than the window, on a page at 200%",
      around: AROUND,
      quoted: { x: 10, y: 100, width: 30, height: 900 },
      zoom: 2,
      scroll: { top: 25, left: -87.5 },
      block: "start",
      box: { top: 50, right: 215, bottom: 950, left: 185 },
    },
    {
      what: "in a browser that doesn't tell an element's zoom",
      around: AROUND,
      quoted: QUOTED,
      zoom: null,
      scroll: { top: -40, left: -175 },
      block: "center",
      box: { top: 140, right: 215, bottom: 160, left: 185 },
    },
  ])(
    "brings a quote $what into view by its own box",
    ({ around, quoted, zoom, scroll, block, box }) => {
      const page = passagePage(around, quoted, zoom);
      const style = page.style();

      page.ask({ ...PASSAGE, reveal: true });

      expect(page.scrolledBy).toEqual([{ ...scroll, behavior: "instant" }]);
      expect(page.broughtIntoView).toEqual([
        { tag: "b", block, inline: "nearest", box },
      ]);
      expect(page.style()).toBe(style);
    },
  );
});
