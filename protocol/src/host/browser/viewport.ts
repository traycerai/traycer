import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/** CSS layout limits, independent of raster density and capture quality. */
export const BROWSER_VIEWPORT_MIN_EDGE = 64;
export const BROWSER_VIEWPORT_MAX_EDGE = 8192;
export const BROWSER_VIEWPORT_MAX_PIXELS = 16_777_216;

const viewportEdgeSchema = lazySchema(() =>
  z
    .number()
    .int()
    .min(BROWSER_VIEWPORT_MIN_EDGE)
    .max(BROWSER_VIEWPORT_MAX_EDGE),
);

export const browserViewportSizeSchema = lazySchema(() =>
  z
    .object({ width: viewportEdgeSchema, height: viewportEdgeSchema })
    .strict()
    .refine(
      ({ width, height }) => width * height <= BROWSER_VIEWPORT_MAX_PIXELS,
      {
        message: `Viewport area cannot exceed ${BROWSER_VIEWPORT_MAX_PIXELS.toLocaleString("en-US")} CSS pixels`,
      },
    ),
);
export type BrowserViewportSize = z.infer<typeof browserViewportSizeSchema>;

export const browserViewportIntentSchema = lazySchema(() =>
  z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("fit") }).strict(),
    browserViewportSizeSchema.safeExtend({ mode: z.literal("fixed") }),
  ]),
);
export type BrowserViewportIntent = z.infer<typeof browserViewportIntentSchema>;

/** Observed geometry can be smaller than the manual editor's minimum. */
export const browserViewportGeometrySchema = lazySchema(() =>
  z
    .object({
      width: z.number().int().positive().max(BROWSER_VIEWPORT_MAX_EDGE),
      height: z.number().int().positive().max(BROWSER_VIEWPORT_MAX_EDGE),
      dpr: z.number().positive().max(8),
    })
    .strict(),
);
export type BrowserViewportGeometry = z.infer<
  typeof browserViewportGeometrySchema
>;

export const browserViewportStateV28Schema = lazySchema(() =>
  z
    .object({
      sessionId: z.string(),
      tabId: z.string(),
      intent: browserViewportIntentSchema,
      // Last confirmed application. Null means there is no observed live layout.
      // Native display-density changes are remeasured on the next application.
      applied: browserViewportGeometrySchema.nullable(),
      revision: z.number().int().nonnegative(),
      source: z.enum(["user", "agent"]).nullable(),
      fitOwnerId: z.string().nullable(),
    })
    .strict(),
);
export const browserViewportStateSchema = lazySchema(() =>
  browserViewportStateV28Schema.extend({ touch: z.boolean() }),
);
export type BrowserViewportState = z.infer<typeof browserViewportStateSchema>;

type ReadingPlaceOptions =
  | { readonly desktop: true }
  | {
      readonly desktop: false;
      readonly moves: boolean;
      readonly changesLayout: boolean;
      readonly apart: boolean;
      readonly timeoutMs: number;
    };

/**
 * Answers with a function that puts the page, and all in it that is scrolled,
 * back where the reader was: at the text or picture that stands at its top now,
 * as far down in it. The text can wrap anew, so the distance in pixels only counts
 * for a box whose text is gone by then, as in a list that draws only what shows.
 * A box other than the page that stands at its end goes to its end. The function
 * answers whether the page stands at its text.
 *
 * Until then all goes back at each new size too: Chrome lays the page out at sizes
 * that aren't its own on the way, and each would move it a little further.
 *
 * With `moves` the window changes screens, which loses the page's own place, and
 * without `changesLayout` those of its panels. The rest only goes back from its
 * start, from its old distance in pixels, or from near its text, where Chrome
 * leaves it: anywhere else the page has put it itself. Where there is nothing to
 * put back it answers with nothing, so that a busy page isn't asked a second
 * time.
 *
 * Desktop supplies the scrollers from the guest preload, limits the work on
 * each and restores only the vertical position at the final layout. The hosted browser also restores
 * on intermediate layouts.
 *
 * In the hosted browser it runs in `HELD_PLACE_WORLD`, out of reach of the page's own code, where a
 * listener older than any of the page's calls `onNewSize`. A page that has lost
 * that listener only gets back what stands near its text. So does one that has
 * not answered for that world yet: there it runs among the page's own code,
 * not `apart`, and leaves nothing on its globals.
 */
export function holdPlaceScript(options: ReadingPlaceOptions): string {
  const desktop = options.desktop;
  return `${desktop ? "(boxes, valid) => {" : "(() => {"}
  const page = document.scrollingElement;
  const edgeOf = (box) => {
    if (box === page) return visualViewport.offsetTop;
    return box === box.ownerDocument.scrollingElement ? 0 : box.getBoundingClientRect().top;
  };
${
  desktop
    ? ""
    : `  const leftOf = (box) => box.scrollLeft + (box === page ? visualViewport.offsetLeft : 0);
`
}  const range = document.createRange();
  const rectOf = ({ node, from, to }) => {
    if (node.nodeType === 1) return node.getBoundingClientRect();
    range.setStart(node, from);
    range.setEnd(node, to);
    return range.getBoundingClientRect();
  };
  // Searched by halves: a log can be one text of many thousand lines, and Chrome
  // goes through all of them for each rect.
  const lineAt = (node, edge) => {
    const starts = [0, ...[...node.data.matchAll(/\\n/g)].map(({ index }) => index + 1), node.length];
    let low = 0;
    for (let high = starts.length - 2; low < high; ) {
      const middle = (low + high) >> 1;
      if (rectOf({ node, from: starts[middle], to: starts[middle + 1] }).bottom > edge) high = middle;
      else low = middle + 1;
    }
    return { node, from: starts[low], to: starts[low + 1] };
  };
  const topPart = (box) => {
    const edge = edgeOf(box);
    const foot = edge + box.clientHeight;
    let nearest = null;
    let gap = box.clientHeight;
    const offer = (part) => {
      const { top, bottom, height } = rectOf(part);
      if (height === 0 || bottom <= edge || top >= foot) return false;
      if (Math.max(0, top - edge) < gap) {
        nearest = part;
        gap = Math.max(0, top - edge);
      }
      return true;
    };
${
  desktop
    ? `    let remaining = 256;
    let characters = 16384;
`
    : ""
}    const visit = (parent) => {
      let shows = false;
      const slotted = ${desktop ? "[]" : 'parent.localName === "slot" ? parent.assignedNodes() : []'};
      for (const node of slotted.length > 0 ? slotted : (parent.shadowRoot ?? parent).childNodes) {
${
  desktop
    ? `        if (--remaining < 0) return true;
`
    : ""
}        if (gap === 0) return true;
        if (node.nodeType === 3) {
${
  desktop
    ? `          if (node.length > characters) continue;
          characters -= node.length;
`
    : ""
}          const whole = { node, from: 0, to: node.length };
          const { top, bottom, height } = rectOf(whole);
          if (height === 0 || bottom <= edge || top >= foot) continue;
          shows = true;
          offer(getComputedStyle(parent).whiteSpace.startsWith("pre") ? lineAt(node, edge) : whole);
        }
        if (node.nodeType !== 1) continue;
        const { top, bottom, height } = node.getBoundingClientRect();
        const reaches = height > 0 && bottom > edge;
        if (top >= foot || (height > 0 && !reaches && !(node.scrollHeight > node.offsetHeight))) continue;
        const { display, position, overflowY } = getComputedStyle(node);
        if (display === "none" || position === "fixed" || position === "sticky") continue;
        // What a box without its own height holds shows only if it isn't cut off.
        if (!reaches && display !== "contents" && overflowY !== "visible" && node !== node.ownerDocument.body) continue;
        if ((node.scrollTop === 0 && visit(node)) || offer({ node })) shows = true;
      }
      return shows;
    };
    visit(box);
${
  desktop
    ? `    // An ordinary article may have thousands of siblings before the
    // paragraph touching the top edge. Try that paragraph directly.
    if (remaining < 0 && !nearest) {
      const bounds = box === page ? { left: 0, right: innerWidth } : box.getBoundingClientRect();
      const x = (Math.max(0, bounds.left) + Math.min(innerWidth, bounds.right)) / 2;
      const hit = document.elementFromPoint(x, Math.max(0, edge) + 1);
      let item = hit;
      for (let i = 0; item && item !== box && i < 16; i++) {
        const position = getComputedStyle(item).position;
        if (position === "fixed" || position === "sticky" || item.scrollTop !== 0) return null;
        item = item.parentElement;
      }
      if (item === box && hit !== box) {
        remaining = 16;
        visit(hit);
      }
    }
`
    : ""
}    return nearest;
  };
  const blockOf = (node) => {
${
  desktop
    ? `    let depth = 256;
    while (depth-- > 0 && (node.nodeType !== 1 || /inline|contents/.test(getComputedStyle(node).display))) node = node.parentNode ?? node.host;
    if (node.nodeType !== 1) return page;`
    : `    while (node.nodeType !== 1 || /inline|contents/.test(getComputedStyle(node).display)) node = node.parentNode ?? node.host;`
}
    return node;
  };
${
  desktop
    ? `  const places = boxes
`
    : `  // Web components and frames of the same site hold panels too.
  const allIn = (root) => [...root.querySelectorAll("*")].flatMap((element) => {
    const inner = element.shadowRoot ?? element.contentDocument;
    return inner ? [element, ...allIn(inner)] : [element];
  });
  const places = allIn(document)
`
}    .filter((box) => ${desktop ? "" : `box.scrollLeft !== 0 || `}box.scrollTop !== 0)
    .map((box) => {
      const part = topPart(box);
      const at = part && rectOf(part);
      return {
        box,
${
  desktop
    ? ""
    : `        left: leftOf(box),
`
}        top: box.scrollTop,
        atEnd: box !== page && box.scrollTop > 0 && box.scrollTop + box.clientHeight >= box.scrollHeight - 1,
        part,
        block: part && blockOf(part.node),
        text: part?.node.data,
        above: at && edgeOf(box) - at.top,
        height: at?.height,
        shape: at && at.height / at.width,
        stands: box.scrollTop,
        found: null,
        theirs: false,
      };
    });
  if (places.length === 0) return;
  const sizeNow = () => [innerWidth, innerHeight, devicePixelRatio].join();
  let heard = sizeNow();
  const rectNow = ({ part, text }) => part?.node.isConnected && part.node.data === text ? rectOf(part) : null;
  const putBack = (again) => {
    const size = sizeNow();
    let pageHeld = false;
    for (const place of places) {
      const { box, ${desktop ? "" : "left, "}top, atEnd, part, block, text, above, height, shape, stands, found } = place;
      const now = box.scrollTop;
      const end = box.scrollHeight - box.clientHeight;
      const rect = rectNow(place);
      const at = rect?.height > 0 ? rect : null;
      // Text wraps anew and a picture keeps its shape. A box that follows the
      // screen's height does neither.
      const grown = at !== null && above > 0 && (text !== undefined || Math.abs(at.height / at.width - shape) < 0.01) ? at.height / height : 1;
      const line = at === null ? top : now + at.top - edgeOf(box) + above * grown;
      const goal = atEnd ? end : line;
      const near = (place) => at !== null && Math.abs(now - place) <= Math.min(2 * block.getBoundingClientRect().height, box.clientHeight);
      const kept = Math.abs(now - Math.min(stands, end)) < 1;
      // What a panel stood at before the page's code heard of the size is
      // Chrome's doing. One that has moved since is the page's from then on.
      if (found !== null && Math.abs(now - Math.min(found, end)) >= 1) place.theirs = true;
      place.found = null;
      const ours = (now === 0 && box.scrollLeft === 0) || (box === page ? ${desktop || options.moves} : ${!desktop && !options.changesLayout});
      const chromes = (at !== null && (kept || (!place.theirs && (again || found !== null || size !== heard)) || (atEnd && now >= line - 1 && now <= end + 1))) || near(line) || near(goal);
      if (box === page) pageHeld = at !== null;
      if (!ours && (!chromes || (!again && !kept && place.size === size))) continue;
${
  desktop
    ? `      if (place.theirs || (!at && !atEnd) || !valid(box)) continue;
`
    : ""
}      box.scroll({
${
  desktop
    ? ""
    : `        left: ours ? box.scrollLeft + left - leftOf(box) : box.scrollLeft,
`
}        top: goal,
        behavior: "instant",
      });
      place.size = size;
      place.stands = box.scrollTop;
      // More than a screen away the page's own code answered the scroll.
      if (box === page) pageHeld &&= Math.abs(place.stands - Math.min(goal, end)) <= box.clientHeight;
    }
    return pageHeld;
  };
${
  desktop
    ? `  return {
    resized() {
      // Retain the position from before the page's first resize listener.
      // A later resize must not turn that listener's scroll into our baseline.
      for (const place of places) {
        if (place.found !== null) continue;
        place.found = place.box.scrollTop;
      }
    },
    restore() { putBack(true); },
  };
}`
    : `  let switching = true;
  // The listener that calls this heard of the size before any of the page's.
  const onNewSize = () => {
    for (const place of places) place.found = place.box.scrollTop;
  };
  // From here to the end of the frame a panel is moved by the page's own code:
  // later listeners, frame callbacks, size observers. Chrome calls observers in
  // the order they were made, so this one comes last. Chrome itself then moves
  // a panel only to hold its text where it is, when lines above it grow.
  const watch = (place) => {
    const { box } = place;
    const { defaultView, documentElement } = box.ownerDocument;
    // Its frame can have gone meanwhile.
    if (defaultView === null) return;
    const stood = box.scrollTop;
    const lineOf = () => (rectNow(place)?.top ?? NaN) - edgeOf(box);
    const line = lineOf();
    place.observer?.disconnect();
    place.observer = new defaultView.ResizeObserver(() => {
      place.observer.disconnect();
      if (Math.abs(box.scrollTop - stood) >= 1 && Math.abs(lineOf() - line) >= 1) place.theirs = true;
    });
    place.observer.observe(documentElement);
  };
  const onResize = () => {
    if (!switching) return;
    heard = sizeNow();
    putBack(false);
    places.forEach(watch);
  };
  const stop = () => {
    switching = false;
    for (const { observer } of places) observer?.disconnect();
    if (globalThis.onNewSize === onNewSize) globalThis.onNewSize = null;
    removeEventListener("resize", onResize);
  };
  if (${options.apart}) globalThis.onNewSize = onNewSize;
  addEventListener("resize", onResize);
  // A switch that is given up never asks for the places back.
  setTimeout(stop, ${options.timeoutMs});
  return Object.assign((again) => {
    stop();
    return again === null ? false : putBack(again);
  }, { putPlacesBackMidway: () => void putBack(false) });
})()`
}`;
}
