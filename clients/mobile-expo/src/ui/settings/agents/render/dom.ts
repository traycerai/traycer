import { AppState, Dimensions } from "react-native";
import { ElementHandle, resized } from "./handle";

/** The page's elements are handles, so a test for one of its kinds asks for those. */
export {
  ElementHandle as Element,
  ElementHandle as HTMLElement,
  ElementHandle as Node,
};

class Absent {}
export {
  Absent as HTMLButtonElement,
  Absent as HTMLDivElement,
  Absent as HTMLInputElement,
  Absent as HTMLSelectElement,
  Absent as HTMLTextAreaElement,
  Absent as SVGElement,
};

/** Native views never change under a page's feet, so there is nothing to tell. */
export class MutationObserver {
  observe(): void {}
  disconnect(): void {}
  takeRecords(): readonly never[] {
    return [];
  }
}

export class ResizeObserver {
  private readonly stops = new Map<ElementHandle, () => void>();
  constructor(
    private readonly changed: (
      entries: readonly {
        readonly target: ElementHandle;
        readonly contentRect: {
          readonly width: number;
          readonly height: number;
        };
      }[],
    ) => void,
  ) {}
  observe(target: ElementHandle): void {
    this.unobserve(target);
    const tell = () =>
      this.changed([{ target, contentRect: target.getBoundingClientRect() }]);
    this.stops.set(target, resized(target, tell));
    if (target.clientWidth > 0) tell();
  }
  unobserve(target: ElementHandle): void {
    this.stops.get(target)?.();
    this.stops.delete(target);
  }
  disconnect(): void {
    for (const stop of this.stops.values()) stop();
    this.stops.clear();
  }
}

/** Says at once that a watched element is in view: these pages are short. */
export class IntersectionObserver {
  constructor(
    private readonly changed: (
      entries: readonly {
        readonly target: ElementHandle;
        readonly isIntersecting: boolean;
        readonly intersectionRatio: number;
      }[],
    ) => void,
  ) {}
  observe(target: ElementHandle): void {
    this.changed([{ target, isIntersecting: true, intersectionRatio: 1 }]);
  }
  unobserve(): void {}
  disconnect(): void {}
}

export function getComputedStyle(): {
  readonly getPropertyValue: () => string;
} {
  return { getPropertyValue: () => "" };
}

const pixels = (raw: string): number =>
  Number.parseFloat(raw) * (raw.endsWith("em") ? 16 : 1);

/** One `(feature)` of a query, as `max-width: 40rem` or `width < 40rem`. */
function holds(feature: string): boolean {
  const window = Dimensions.get("window");
  const range = /^(width|height)\s*([<>]=?)\s*(\S+)$/.exec(feature);
  if (range !== null) {
    const size = range[1] === "width" ? window.width : window.height;
    const bound = pixels(range[3] ?? "");
    if (size === bound) return range[2]?.endsWith("=") === true;
    return range[2]?.startsWith("<") === true ? size < bound : size > bound;
  }
  const colon = feature.indexOf(":");
  const name = feature.slice(0, colon).trim();
  const raw = feature.slice(colon + 1).trim();
  switch (name) {
    case "max-width":
      return window.width <= pixels(raw);
    case "min-width":
      return window.width >= pixels(raw);
    case "max-height":
      return window.height <= pixels(raw);
    case "min-height":
      return window.height >= pixels(raw);
    case "pointer":
    case "any-pointer":
      return raw === "coarse";
    case "hover":
    case "any-hover":
      return raw === "none";
    case "orientation":
      return raw === (window.width > window.height ? "landscape" : "portrait");
    default:
      return false;
  }
}

const matches = (query: string): boolean =>
  query.split(",").some((part) => {
    const features = [...part.matchAll(/\(([^)]+)\)/g)];
    return (
      features.length > 0 &&
      features.every(([, feature]) => holds(feature?.trim() ?? ""))
    );
  });

export function matchMedia(media: string) {
  const stops = new Map<() => void, () => void>();
  const listen = (listener: () => void): void => {
    if (stops.has(listener)) return;
    const held = Dimensions.addEventListener("change", listener);
    stops.set(listener, () => held.remove());
  };
  const stop = (listener: () => void): void => {
    stops.get(listener)?.();
    stops.delete(listener);
  };
  return {
    media,
    get matches() {
      return matches(media);
    },
    addEventListener: (_: string, listener: () => void) => listen(listener),
    removeEventListener: (_: string, listener: () => void) => stop(listener),
    addListener: listen,
    removeListener: stop,
  };
}

const page = new ElementHandle(
  { current: null },
  () => {},
  () => "",
);
const watching = new Map<() => void, () => void>();

export const document = {
  activeElement: null,
  body: page,
  documentElement: page,
  get hidden() {
    return AppState.currentState === "background";
  },
  get visibilityState() {
    return AppState.currentState === "background" ? "hidden" : "visible";
  },
  hasFocus: () => AppState.currentState === "active",
  addEventListener(name: string, listener: () => void): void {
    if (name !== "visibilitychange" || watching.has(listener)) return;
    const held = AppState.addEventListener("change", listener);
    watching.set(listener, () => held.remove());
  },
  removeEventListener(name: string, listener: () => void): void {
    if (name !== "visibilitychange") return;
    watching.get(listener)?.();
    watching.delete(listener);
  },
  contains: () => false,
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: (): readonly never[] => [],
};
