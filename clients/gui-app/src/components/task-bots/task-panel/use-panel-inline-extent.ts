import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";

export interface PanelExtentLabel {
  readonly key: string;
  readonly label: string;
  readonly indent: number;
  readonly kind: "time" | "count";
}

interface ExtentResult {
  readonly keys: ReadonlySet<string>;
  readonly complete: boolean;
  readonly source: readonly PanelExtentLabel[] | null;
  readonly version: number;
}

// Small sets finish before paint; larger sets leave room for other frame work.
const SINGLE_PASS_LIMIT = 2048;
const DEFERRED_BATCH_SIZE = 512;

function loadedLabelFaces(
  document: Document,
  fontFamily: string,
): Set<FontFace> {
  const loaded = new Set<FontFace>();
  if (!Reflect.has(document, "fonts")) return loaded;
  const family = fontFamily.toLowerCase();
  const simpleStack = /^[\x20-\x7e]*$/u.test(family) && !family.includes("\\");
  document.fonts.forEach((face) => {
    if (face.status !== "loaded") return;
    const name = face.family.replace(/^["']|["']$/g, "").toLowerCase();
    // Non-ASCII or escaped names need CSS's full caseless matching.
    if (!simpleStack || !/^[a-z0-9 _-]+$/u.test(name) || family.includes(name))
      loaded.add(face);
  });
  return loaded;
}

interface TypographySnapshot {
  readonly family: string;
  readonly signature: string;
  readonly width: number | null;
  readonly faces: ReadonlySet<FontFace>;
}

function readTypography(
  document: Document,
  probe: HTMLElement,
): TypographySnapshot {
  const style = getComputedStyle(probe);
  const width = Number.parseFloat(style.width);
  return {
    family: style.fontFamily,
    signature: [
      style.fontFamily,
      style.fontSize,
      style.fontStyle,
      style.fontWeight,
      style.fontStretch,
      style.letterSpacing,
      style.fontFeatureSettings,
      style.fontVariationSettings,
      style.fontVariantNumeric,
    ].join("\n"),
    width: Number.isFinite(width) && width > 0 ? width : null,
    faces: loadedLabelFaces(document, style.fontFamily),
  };
}

function typographyChanged(
  before: TypographySnapshot,
  after: TypographySnapshot,
): boolean {
  if (
    before.signature !== after.signature ||
    before.width === null ||
    after.width === null
  )
    return true;
  if (
    Math.abs(before.width - after.width) > 0.001 ||
    before.faces.size !== after.faces.size
  )
    return true;
  return [...after.faces].some((face) => !before.faces.has(face));
}

function listenForFontChanges(
  document: Document,
  loaded: () => void,
  failed: () => void,
): () => void {
  if (!Reflect.has(document, "fonts")) return () => {};
  const fonts = document.fonts;
  fonts.addEventListener("loadingdone", loaded);
  fonts.addEventListener("loadingerror", failed);
  return () => {
    fonts.removeEventListener("loadingdone", loaded);
    fonts.removeEventListener("loadingerror", failed);
  };
}

function bestKeys(
  candidates: readonly PanelExtentLabel[],
  widths: ReadonlyMap<string, number>,
  guideWidth: number,
): ReadonlySet<string> {
  const best = new Map<
    PanelExtentLabel["kind"],
    { key: string; width: number }
  >();
  for (const candidate of candidates) {
    const width = widths.get(candidate.label);
    if (width === undefined || !Number.isFinite(width)) continue;
    const score = candidate.indent * guideWidth + width;
    const previous = best.get(candidate.kind);
    if (previous === undefined || score > previous.width)
      best.set(candidate.kind, { key: candidate.key, width: score });
  }
  return new Set([...best.values()].map(({ key }) => key));
}

/** Measure unclipped labels in the panel's actual typography, then retain real rows. */
export function usePanelInlineExtent(
  regionRef: RefObject<HTMLDivElement | null>,
  candidates: readonly PanelExtentLabel[] | null,
): {
  readonly keys: ReadonlySet<string>;
  readonly pending: boolean;
  readonly typographyPending: boolean;
  readonly version: number;
} {
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<ExtentResult>({
    keys: new Set(),
    complete: false,
    source: null,
    version: -1,
  });
  const generation = useRef(0);
  const cache = useRef(new Map<string, number>());
  const fontProbeRef = useRef<HTMLSpanElement | null>(null);
  const cacheTypography = useRef<TypographySnapshot | null>(null);
  const enabled = candidates !== null;

  useLayoutEffect(() => {
    const region = regionRef.current;
    if (region === null || !enabled) return;
    const document = region.ownerDocument;
    const fontLayer = document.createElement("div");
    Object.assign(fontLayer.style, {
      position: "absolute",
      insetInlineStart: "0",
      top: "0",
      width: "0",
      height: "0",
      overflow: "hidden",
      visibility: "hidden",
      pointerEvents: "none",
      contain: "layout style",
    });
    fontLayer.setAttribute("aria-hidden", "true");
    const fontProbe = document.createElement("span");
    fontProbe.className =
      "inline-flex text-ui-xs tracking-normal normal-case tabular-nums";
    fontProbe.style.width = "max-content";
    fontProbe.textContent =
      "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
    fontLayer.append(fontProbe);
    region.append(fontLayer);
    fontProbeRef.current = fontProbe;
    let probeWidth: number | null = null;
    let wasHidden = false;
    const scroller = region.parentElement;
    let wasVisible =
      scroller !== null &&
      scroller.clientWidth > 0 &&
      scroller.clientHeight > 0;
    const restart = (clearWidths: boolean): void => {
      generation.current += 1;
      if (clearWidths) cache.current.clear();
      flushSync(() => setVersion((value) => value + 1));
      const width = Number.parseFloat(getComputedStyle(fontProbe).width);
      if (Number.isFinite(width) && width > 0) {
        probeWidth = width;
        wasHidden = false;
      }
      wasVisible =
        scroller !== null &&
        scroller.clientWidth > 0 &&
        scroller.clientHeight > 0;
    };
    const root = document.documentElement;
    const typography = (): string =>
      `${root.style.fontSize}\n${root.style.getPropertyValue("--traycer-font-ui")}`;
    let lastTypography = typography();
    const observer = new MutationObserver((records) => {
      // Theme writers do not force layout before this observer runs.
      const next = typography();
      if (next !== lastTypography) {
        lastTypography = next;
        restart(true);
        return;
      }
      if (!records.some((record) => record.target !== root)) return;
      restart(false);
    });
    let observerFrame: number | null = null;
    let observerGeneration = 0;
    let observerReveal = false;
    const scheduleObserverRestart = (revealed: boolean): void => {
      observerReveal ||= revealed;
      if (observerFrame !== null) return;
      observerGeneration = generation.current;
      observerFrame = requestAnimationFrame(() => {
        observerFrame = null;
        const shouldReveal = observerReveal;
        observerReveal = false;
        if (
          observerGeneration !== generation.current ||
          scroller === null ||
          scroller.clientWidth === 0 ||
          scroller.clientHeight === 0
        )
          return;
        const current = readTypography(document, fontProbe);
        const previous = cacheTypography.current;
        if (previous === null || typographyChanged(previous, current))
          restart(true);
        else if (shouldReveal) restart(false);
      });
    };
    const fontObserver =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver((entries) => {
            let changed = false;
            let revealed = false;
            const probe = entries.find((entry) => entry.target === fontProbe);
            if (probe !== undefined) {
              const width = probe.contentRect.width;
              if (width <= 0) wasHidden = true;
              else {
                if (probeWidth !== null && Math.abs(width - probeWidth) > 0.001)
                  changed = true;
                if (wasHidden) revealed = true;
                wasHidden = false;
                probeWidth = width;
              }
            }
            if (
              scroller !== null &&
              entries.some((entry) => entry.target === scroller)
            ) {
              const visible =
                scroller.clientWidth > 0 && scroller.clientHeight > 0;
              if (visible && !wasVisible) revealed = true;
              wasVisible = visible;
            }
            if (changed || revealed) scheduleObserverRestart(revealed);
          });
    fontObserver?.observe(fontProbe);
    if (scroller !== null)
      fontObserver?.observe(scroller, { box: "border-box" });
    let ancestor: HTMLElement | null = region.parentElement;
    while (ancestor !== null) {
      observer.observe(ancestor, {
        attributes: true,
        attributeFilter:
          ancestor === document.documentElement
            ? ["class", "style", "data-theme"]
            : ["class", "data-theme"],
      });
      ancestor = ancestor.parentElement;
    }
    const fontsLoaded = (): void => {
      const snapshot = cacheTypography.current;
      if (snapshot === null) {
        restart(true);
        return;
      }
      const loaded = loadedLabelFaces(document, snapshot.family);
      if ([...loaded].some((face) => !snapshot.faces.has(face))) restart(true);
    };
    const fontsFailed = (): void => restart(true);
    const view = document.defaultView;
    let pixelRatio = view?.devicePixelRatio ?? 1;
    const resized = (): void => {
      const next = view?.devicePixelRatio ?? 1;
      if (next === pixelRatio) return;
      pixelRatio = next;
      restart(true);
    };
    const unlistenFonts = listenForFontChanges(
      document,
      fontsLoaded,
      fontsFailed,
    );
    view?.addEventListener("resize", resized);
    return () => {
      observer.disconnect();
      fontObserver?.disconnect();
      if (observerFrame !== null) cancelAnimationFrame(observerFrame);
      unlistenFonts();
      view?.removeEventListener("resize", resized);
      fontLayer.remove();
      fontProbeRef.current = null;
    };
  }, [regionRef, enabled]);

  useLayoutEffect(() => {
    const region = regionRef.current;
    if (region === null || candidates === null) return;
    const id = ++generation.current;
    const scroller = region.parentElement;
    if (
      scroller === null ||
      scroller.clientWidth === 0 ||
      scroller.clientHeight === 0
    )
      return;
    const document = region.ownerDocument;
    const probe = fontProbeRef.current;
    if (probe === null) return;
    const typographyAtStart = readTypography(document, probe);
    if (typographyAtStart.width === null) return;
    const previousTypography = cacheTypography.current;
    if (
      cache.current.size > 0 &&
      (previousTypography === null ||
        typographyChanged(previousTypography, typographyAtStart))
    )
      cache.current.clear();
    if (cache.current.size === 0) cacheTypography.current = typographyAtStart;
    const layer = document.createElement("div");
    Object.assign(layer.style, {
      position: "absolute",
      insetInlineStart: "0",
      top: "0",
      width: "0",
      height: "0",
      overflow: "hidden",
      visibility: "hidden",
      pointerEvents: "none",
      contain: "layout style",
    });
    layer.setAttribute("aria-hidden", "true");
    region.append(layer);
    const guide = document.createElement("div");
    guide.className = "w-3";
    layer.append(guide);
    const guideWidth = guide.getBoundingClientRect().width;
    guide.remove();
    const missing = [...new Set(candidates.map(({ label }) => label))].filter(
      (label) => !cache.current.has(label),
    );
    const deferred = missing.length > SINGLE_PASS_LIMIT;
    const batchSize = deferred ? DEFERRED_BATCH_SIZE : SINGLE_PASS_LIMIT;
    let cursor = 0;
    let frame: number | null = null;
    let yielded = deferred;
    const measure = (): void => {
      if (
        id !== generation.current ||
        !region.isConnected ||
        scroller.clientWidth === 0 ||
        scroller.clientHeight === 0
      ) {
        layer.remove();
        return;
      }
      const labels = missing.slice(cursor, cursor + batchSize);
      const spans = labels.map((label) => {
        const span = document.createElement("span");
        span.className =
          "inline-flex text-ui-xs tracking-normal normal-case tabular-nums";
        span.style.width = "max-content";
        span.textContent = label;
        layer.append(span);
        return span;
      });
      let valid = true;
      for (let index = 0; index < spans.length; index += 1) {
        const width = Number.parseFloat(getComputedStyle(spans[index]).width);
        if (!Number.isFinite(width)) valid = false;
        else cache.current.set(labels[index], width);
      }
      for (const span of spans) span.remove();
      if (!valid) {
        layer.remove();
        return;
      }
      cursor += labels.length;
      const complete = cursor >= missing.length;
      if (!complete) {
        yielded = true;
        frame = requestAnimationFrame(measure);
      } else {
        if (
          yielded &&
          typographyChanged(typographyAtStart, readTypography(document, probe))
        ) {
          generation.current += 1;
          cache.current.clear();
          layer.remove();
          flushSync(() => setVersion((value) => value + 1));
          return;
        }
        layer.remove();
        const publish = (): void => {
          setResult((current) =>
            id === generation.current
              ? {
                  keys: bestKeys(candidates, cache.current, guideWidth),
                  complete: true,
                  source: candidates,
                  version,
                }
              : current,
          );
        };
        if (yielded) flushSync(publish);
        else publish();
      }
    };
    if (deferred) frame = requestAnimationFrame(measure);
    else measure();
    return () => {
      if (generation.current === id) generation.current += 1;
      if (frame !== null) cancelAnimationFrame(frame);
      layer.remove();
    };
  }, [regionRef, candidates, version]);

  return {
    keys: result.keys,
    pending:
      candidates !== null &&
      (!result.complete ||
        result.source !== candidates ||
        result.version !== version),
    typographyPending: result.version !== version,
    version,
  };
}
