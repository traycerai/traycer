import { currentPageAmong } from "@/components/epic-canvas/document-preview/document-page-position";
import { renderPptxToShadowDom } from "@/components/epic-canvas/pptx-preview/pptx-dom-renderer";
import { parsePptxPresentation } from "@/components/epic-canvas/pptx-preview/pptx-parser";
import { openPptxArchive } from "@/components/epic-canvas/pptx-preview/pptx-zip";
import type { SlidesScene, ToViewer, ViewerPin } from "../protocol";
import { nextId, tell } from "./app";
import { setViewport } from "./canvas";
import { readWhole } from "./files";
import { make } from "./view";

const GUTTER = 16;
const never = (): boolean => false;

/** The slides scroll with the page itself, whose root the observer refuses. */
class PageObserver extends IntersectionObserver {
  constructor(
    seen: IntersectionObserverCallback,
    options: IntersectionObserverInit | undefined,
  ) {
    super(seen, { ...options, root: null });
  }
}

function slideOf(element: Element): string {
  return element.closest(".pptx-slide")?.getAttribute("aria-label") ?? "";
}

function describe(element: HTMLElement): string {
  return (
    element.textContent.slice(0, 120).replace(/\s+/g, " ").trim() ||
    element.dataset.description ||
    element.dataset.pptxKind ||
    "Element"
  );
}

/** A presentation, one slide below the other, with its comments. */
export function showSlides(scene: SlidesScene, root: HTMLElement) {
  const { sha256 } = scene.file;
  let { pins } = scene;
  let commenting = false;
  let wrapper: HTMLElement | null = null;
  /** By their place in the file, which only this exact file can resolve. */
  const elements = new Map<string, HTMLElement>();
  const ids = new Map<Element, string>();
  let drawn: readonly HTMLElement[] = [];
  let slides: readonly HTMLElement[] = [];
  let current = 0;
  let looking = false;

  function target({ page, elementId }: ViewerPin): HTMLElement | null {
    const element = elements.get(elementId);
    return element !== undefined && slideOf(element) === page ? element : null;
  }
  function select(element: HTMLElement | null): void {
    wrapper?.querySelector("[data-selected]")?.removeAttribute("data-selected");
    element?.setAttribute("data-selected", "");
  }
  function drawPins(): void {
    for (const mark of drawn) mark.remove();
    for (const element of elements.values())
      element.removeAttribute("data-thread");
    const placed = new Map<HTMLElement, ViewerPin[]>();
    for (const pin of pins) {
      const element = target(pin);
      if (element === null) continue;
      const here = placed.get(element) ?? [];
      placed.set(element, here);
      here.push(pin);
    }
    // On the slide and not in the element, which another one may cover.
    drawn = [...placed].flatMap(([element, here]) => {
      const slide = element.closest(".pptx-slide");
      if (slide === null) return [];
      const place = element.getBoundingClientRect();
      const around = slide.getBoundingClientRect();
      const pin = make("button", "thread");
      pin.style.left = `${(100 * (place.right - around.left)) / around.width}%`;
      pin.style.top = `${(100 * (place.top - around.top)) / around.height}%`;
      pin.textContent = String(here.length);
      pin.type = "button";
      pin.dataset.thread = here[0].threadId;
      pin.setAttribute("aria-label", `Comments on ${slideOf(element)}`);
      element.setAttribute("data-thread", "");
      slide.append(pin);
      return [pin];
    });
  }
  function setCommenting(on: boolean): void {
    commenting = on;
    for (const element of elements.values())
      element.toggleAttribute("data-comment-opener", on);
    if (!on) select(null);
  }

  function look(): void {
    looking = false;
    const top = window.visualViewport?.offsetTop ?? 0;
    const height = window.visualViewport?.height ?? window.innerHeight;
    const slide = currentPageAmong(
      slides.length,
      (index) => slides[index].getBoundingClientRect(),
      { top, bottom: top + height },
      current,
    );
    setCurrent(slide);
  }
  function setCurrent(slide: number): void {
    if (slide === current) return;
    current = slide;
    tell({ type: "slide", slide, count: slides.length });
  }
  function scrolled(): void {
    if (looking) return;
    looking = true;
    requestAnimationFrame(look);
  }

  function follow(link: Element): void {
    const slide = link.getAttribute("data-slide-target");
    const address = link.getAttribute("href")?.trim() ?? "";
    if (slide !== null)
      wrapper
        ?.querySelector(`[data-slide-index="${CSS.escape(slide)}"]`)
        ?.scrollIntoView({ block: "start" });
    else if (address !== "" && !address.startsWith("#"))
      tell({ type: "link", id: nextId(), url: address });
  }
  function tapped(event: MouseEvent): void {
    if (!(event.target instanceof Element)) return;
    const thread = event.target.closest<HTMLElement>(".thread");
    const link = event.target.closest("a[href], a[data-slide-target]");
    const element = event.target.closest<HTMLElement>(".pptx-el");
    if (thread?.dataset.thread !== undefined) {
      event.preventDefault();
      tell({ type: "pin", threadId: thread.dataset.thread });
    } else if (commenting) {
      event.preventDefault();
      event.stopPropagation();
      const elementId = element === null ? undefined : ids.get(element);
      if (element === null || elementId === undefined) return;
      select(element);
      const artboard = slideOf(element);
      const label = `${artboard} · ${describe(element)}`;
      tell({
        type: "pick",
        anchor: { kind: "element", artboard, elementId, label },
        quote: label,
      });
    } else if (link !== null) {
      event.preventDefault();
      follow(link);
    }
  }

  async function open(): Promise<void> {
    const archive = openPptxArchive(await readWhole(scene.file));
    const presentation = await parsePptxPresentation(archive, never);
    if (presentation === null) throw new Error("No slides");
    const host = make("div", "deck");
    const shadow = host.attachShadow({ mode: "open" });
    const body = make("div", "");
    shadow.append(body);
    root.append(host);
    window.IntersectionObserver = PageObserver;
    const rendered = renderPptxToShadowDom({
      presentation,
      archive,
      body,
      shadow,
      scrollContainer: document.documentElement,
    });
    wrapper = rendered.wrapper;
    const width = Math.ceil(rendered.naturalPageWidth) + GUTTER * 2;
    const fit = scene.size.width / width;
    setViewport(
      `width=${width}, initial-scale=${fit}, minimum-scale=${fit}, maximum-scale=${fit * 8}, user-scalable=yes`,
    );
    // The slides are drawn small to fit, and what marks a comment is not.
    const marks = make("style", "");
    marks.textContent = `.thread {
        position: absolute; z-index: 1; min-width: 26px; height: 26px; padding: 0 7px;
        border: 2px solid white; border-radius: 13px 13px 13px 3px;
        background: var(--info); color: var(--info-foreground);
        font: 600 12px/22px system-ui; text-align: center;
        transform: translate(-70%, -30%) scale(${1 / fit}); transform-origin: 70% 30%;
      }
      .thread::after { content: ""; position: absolute; inset: -9px; }
      .pptx-el[data-selected], .pptx-el[data-thread] { outline-width: ${2 / fit}px !important; }`;
    shadow.append(marks);
    for (const element of wrapper.querySelectorAll<HTMLElement>(".pptx-el")) {
      const id = `${sha256}:${elements.size + 1}`;
      elements.set(id, element);
      ids.set(element, id);
    }
    body.addEventListener("click", tapped, true);
    slides = [...wrapper.querySelectorAll<HTMLElement>(".pptx-slide")];
    window.addEventListener("scroll", scrolled, { passive: true });
    window.visualViewport?.addEventListener("scroll", scrolled);
    look();
    drawPins();
    setCommenting(commenting);
    tell({ type: "status", board: null, status: "ready" });
  }
  open().catch(() => tell({ type: "media-failed" }));

  return {
    setTheme: (): void => undefined,
    receive(message: ToViewer): void {
      switch (message.type) {
        case "commenting":
          setCommenting(message.on);
          return;
        case "draft-closed":
          select(null);
          return;
        case "pins":
          pins = message.pins;
          drawPins();
          return;
        case "go-to":
          // The slide asked for stays the current one while all of it shows.
          setCurrent(message.slide);
          slides[message.slide - 1].scrollIntoView({ block: "start" });
          return;
        case "show-pin": {
          const pin = pins.find(
            ({ threadId }) => threadId === message.threadId,
          );
          const element = pin === undefined ? null : target(pin);
          if (element === null) return;
          select(element);
          element.scrollIntoView({ block: "center", inline: "nearest" });
        }
      }
    },
  };
}
