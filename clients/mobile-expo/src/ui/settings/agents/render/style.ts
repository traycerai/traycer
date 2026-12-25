import { StyleSheet, type TextStyle, type ViewStyle } from "react-native";

export interface Palette {
  readonly dark: boolean;
  readonly colors: Readonly<Record<string, string>>;
}

/** What the utility classes of one element come to, for native views. */
export interface Resolved {
  readonly box: ViewStyle;
  readonly text: TextStyle;
  readonly lines: number | undefined;
  readonly hidden: boolean;
  readonly flex: boolean;
  readonly divided: boolean;
  /** Drawn as an outlined block, which a grouped list draws as a card. */
  readonly card: boolean;
  /** The columns of a grid that has more than one, or that uses its parent's. */
  readonly tracks: readonly Track[] | "parent" | null;
  /** Hides itself while nothing in it shows. */
  readonly collapses: boolean;
  /** What its `li` children start with. */
  readonly marker: "disc" | "decimal" | null;
  /** Stays in view at the foot of the page while the page scrolls under it. */
  readonly foot: boolean;
}

/** One grid column: a share of the width, a fixed width, or its content's. */
export interface Track {
  readonly grow: number;
  readonly width: number | undefined;
}

export interface ElementState {
  readonly disabled: boolean;
  /** The element sits on the page itself, whose own margin is enough. */
  readonly onPage: boolean;
}

const mono = "Menlo";

const TYPE: Readonly<Record<string, TextStyle>> = {
  micro: { fontSize: 11, lineHeight: 14 },
  overline: { fontSize: 12, lineHeight: 16, fontWeight: "600" },
  badge: { fontSize: 12, lineHeight: 16, fontWeight: "600" },
  "ui-xs": { fontSize: 13, lineHeight: 18 },
  xs: { fontSize: 13, lineHeight: 18 },
  "ui-sm": { fontSize: 15, lineHeight: 20 },
  sm: { fontSize: 15, lineHeight: 20 },
  "ui-md": { fontSize: 16, lineHeight: 21 },
  ui: { fontSize: 17, lineHeight: 22 },
  "ui-base": { fontSize: 17, lineHeight: 22 },
  base: { fontSize: 17, lineHeight: 22 },
  "ui-lg": { fontSize: 18, lineHeight: 24 },
  lg: { fontSize: 18, lineHeight: 24 },
  "title-xs": { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  "title-sm": { fontSize: 17, lineHeight: 22, fontWeight: "600" },
  "title-md": { fontSize: 20, lineHeight: 25, fontWeight: "600" },
  "title-lg": { fontSize: 22, lineHeight: 28, fontWeight: "700" },
  "code-xs": { fontSize: 12, lineHeight: 17, fontFamily: mono },
  "code-sm": { fontSize: 13, lineHeight: 19, fontFamily: mono },
  code: { fontSize: 13, lineHeight: 19, fontFamily: mono },
};

const COLORS: Readonly<Record<string, string>> = {
  foreground: "text",
  "muted-foreground": "muted",
  "accent-foreground": "text",
  "card-foreground": "text",
  "popover-foreground": "text",
  "secondary-foreground": "text",
  primary: "text",
  "primary-foreground": "onPrimary",
  destructive: "error",
  "destructive-foreground": "onAccent",
  warning: "notice",
  "warning-foreground": "notice",
  success: "success",
  "success-foreground": "success",
  info: "accent",
  "info-foreground": "accent",
  border: "border",
  input: "border",
  card: "card",
  popover: "sheet",
  background: "background",
  canvas: "background",
  muted: "surface",
  secondary: "surface",
  accent: "selected",
};

const HUES: Readonly<Record<string, string>> = {
  sky: "#0a84d6",
  blue: "#2f6fed",
  violet: "#7c5cdb",
  emerald: "#1f9d61",
  green: "#2f9e44",
  amber: "#b7791f",
  red: "#d6453d",
};

/** `#rrggbb` or `#rrggbbaa` with its opacity scaled by `alpha`. */
export function withAlpha(color: string, alpha: number): string {
  const match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color);
  if (match === null) return color;
  const own = match[2] === undefined ? 1 : parseInt(match[2], 16) / 255;
  const byte = Math.round(own * alpha * 255);
  return `#${match[1]}${byte.toString(16).padStart(2, "0")}`;
}

function colorOf(name: string, palette: Palette): string | null {
  const [token, percent] = name.split("/");
  if (token === undefined) return null;
  if (token === "transparent") return "transparent";
  if (token === "current") return null;
  if (token === "white") return "#ffffff";
  if (token === "black") return "#000000";
  const slot = COLORS[token];
  const color =
    slot === undefined
      ? HUES[/^([a-z]+)-\d+$/.exec(token)?.[1] ?? ""]
      : palette.colors[slot];
  if (color === undefined) return null;
  const alpha = percent === undefined ? 1 : Number(percent) / 100;
  return Number.isFinite(alpha) ? withAlpha(color, alpha) : color;
}

function length(raw: string): number | `${number}%` | null {
  if (raw === "px") return 1;
  if (raw === "full") return "100%";
  if (raw === "lh") return 20;
  const arbitrary = /^\[(-?[\d.]+)(px|rem|%|lh|em)?\]$/.exec(raw);
  if (arbitrary !== null) {
    const amount = Number(arbitrary[1]);
    if (arbitrary[2] === "%") return `${amount}%`;
    if (arbitrary[2] === "px" || arbitrary[2] === undefined) return amount;
    return amount * (arbitrary[2] === "lh" ? 20 : 16);
  }
  const fraction = /^(\d+)\/(\d+)$/.exec(raw);
  if (fraction !== null)
    return `${(Number(fraction[1]) / Number(fraction[2])) * 100}%`;
  return /^[\d.]+$/.test(raw) ? Number(raw) * 4 : null;
}

const APPLIED = new Set([
  "max-md",
  "max-sm",
  "max-lg",
  "pointer-coarse",
  "touch",
  "first",
]);

/** Whether a phone, in this state, is where a variant applies. */
function applies(
  variant: string,
  palette: Palette,
  state: ElementState,
): boolean {
  if (APPLIED.has(variant)) return true;
  if (variant === "dark") return palette.dark;
  if (/^(?:disabled|aria-disabled|data-disabled)$/.test(variant))
    return state.disabled;
  const narrow = /^@max-\[([\d.]+)(px|rem)\]/.exec(variant);
  if (narrow !== null)
    return Number(narrow[1]) * (narrow[2] === "rem" ? 16 : 1) >= 390;
  return false;
}

/** Splits `a:b:c` outside brackets. */
function variantsOf(name: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let part = "";
  for (const char of name) {
    if (char === "[" || char === "(") depth += 1;
    if (char === "]" || char === ")") depth -= 1;
    if (char === ":" && depth === 0) {
      parts.push(part);
      part = "";
    } else part += char;
  }
  parts.push(part);
  return parts;
}

interface Draft {
  box: Record<string, unknown>;
  text: Record<string, unknown>;
  lines: number | undefined;
  hidden: boolean;
  flex: boolean;
  divided: boolean;
  outlined: boolean;
  marker: Resolved["marker"];
  sticky: boolean;
  foot: boolean;
  tracks: Resolved["tracks"];
  /** Its fill only sets it off from the page, as a card's own white does. */
  quiet: boolean;
  /** Side paddings a page's own margin replaces, unless this is a card. */
  sides: Record<string, unknown>;
}

const EXACT: Readonly<Record<string, (draft: Draft) => void>> = {
  block: (d) => (d.hidden = false),
  "inline-block": (d) => (d.hidden = false),
  inline: (d) => (d.hidden = false),
  contents: (d) => (d.hidden = false),
  flex: (d) => {
    d.hidden = false;
    d.flex = true;
    d.box.flexDirection ??= "row";
  },
  "inline-flex": (d) => {
    d.hidden = false;
    d.flex = true;
    d.box.flexDirection ??= "row";
  },
  grid: (d) => {
    d.hidden = false;
    d.flex = true;
  },
  "flex-col": (d) => (d.box.flexDirection = "column"),
  "flex-col-reverse": (d) => (d.box.flexDirection = "column-reverse"),
  "flex-row": (d) => (d.box.flexDirection = "row"),
  "flex-row-reverse": (d) => (d.box.flexDirection = "row-reverse"),
  "flex-wrap": (d) => (d.box.flexWrap = "wrap"),
  "flex-1": (d) => Object.assign(d.box, { flexGrow: 1, flexBasis: 0 }),
  "flex-auto": (d) => Object.assign(d.box, { flexGrow: 1 }),
  "flex-none": (d) => Object.assign(d.box, { flexShrink: 0 }),
  grow: (d) => (d.box.flexGrow = 1),
  "shrink-0": (d) => (d.box.flexShrink = 0),
  "items-center": (d) => (d.box.alignItems = "center"),
  "items-start": (d) => (d.box.alignItems = "flex-start"),
  "items-end": (d) => (d.box.alignItems = "flex-end"),
  "items-baseline": (d) => (d.box.alignItems = "baseline"),
  "items-stretch": (d) => (d.box.alignItems = "stretch"),
  "justify-between": (d) => (d.box.justifyContent = "space-between"),
  "justify-center": (d) => (d.box.justifyContent = "center"),
  "justify-end": (d) => (d.box.justifyContent = "flex-end"),
  "justify-start": (d) => (d.box.justifyContent = "flex-start"),
  "self-start": (d) => (d.box.alignSelf = "flex-start"),
  "self-end": (d) => (d.box.alignSelf = "flex-end"),
  "self-center": (d) => (d.box.alignSelf = "center"),
  "self-stretch": (d) => (d.box.alignSelf = "stretch"),
  hidden: (d) => (d.hidden = true),
  "sr-only": (d) => (d.hidden = true),
  "not-sr-only": (d) => (d.hidden = false),
  relative: (d) => (d.box.position = "relative"),
  absolute: (d) => (d.box.position = "absolute"),
  sticky: (d) => (d.sticky = true),
  "overflow-hidden": (d) => (d.box.overflow = "hidden"),
  "overflow-clip": (d) => (d.box.overflow = "hidden"),
  "list-disc": (d) => (d.marker = "disc"),
  "list-decimal": (d) => (d.marker = "decimal"),
  "ml-auto": (d) => (d.box.marginLeft = "auto"),
  "ms-auto": (d) => (d.box.marginLeft = "auto"),
  "mr-auto": (d) => (d.box.marginRight = "auto"),
  "mx-auto": (d) => (d.box.alignSelf = "center"),
  "whitespace-nowrap": (d) => (d.lines = 1),
  "pointer-events-none": (d) => (d.box.pointerEvents = "none"),
  truncate: (d) => (d.lines = 1),
  "text-left": (d) => (d.text.textAlign = "left"),
  "text-center": (d) => (d.text.textAlign = "center"),
  "text-right": (d) => (d.text.textAlign = "right"),
  "text-end": (d) => (d.text.textAlign = "right"),
  "font-mono": (d) => (d.text.fontFamily = mono),
  "font-medium": (d) => (d.text.fontWeight = "500"),
  "font-semibold": (d) => (d.text.fontWeight = "600"),
  "font-bold": (d) => (d.text.fontWeight = "700"),
  "font-normal": (d) => (d.text.fontWeight = "400"),
  italic: (d) => (d.text.fontStyle = "italic"),
  underline: (d) => (d.text.textDecorationLine = "underline"),
  "line-through": (d) => (d.text.textDecorationLine = "line-through"),
  uppercase: (d) => (d.text.textTransform = "uppercase"),
  capitalize: (d) => (d.text.textTransform = "capitalize"),
  "tabular-nums": (d) => (d.text.fontVariant = ["tabular-nums"]),
};

const SIDES: Readonly<Record<string, readonly string[]>> = {
  "": [""],
  x: ["Horizontal"],
  y: ["Vertical"],
  t: ["Top"],
  b: ["Bottom"],
  l: ["Left"],
  r: ["Right"],
  s: ["Left"],
  e: ["Right"],
};

const LOGICAL: Readonly<Record<string, string>> = {
  start: "left",
  end: "right",
};

const RADIUS: Readonly<Record<string, number>> = {
  none: 0,
  sm: 7,
  "": 7,
  md: 10,
  lg: 12,
  xl: 16,
  "2xl": 20,
  full: 999,
};

function applyClass(
  name: string,
  draft: Draft,
  palette: Palette,
  state: ElementState,
): void {
  const exact = EXACT[name];
  if (exact !== undefined) {
    exact(draft);
    return;
  }
  const { box, text } = draft;
  const negative = name.startsWith("-");
  const bare = negative ? name.slice(1) : name;

  const spacing = /^(p|m)([xytblrse]?)-(.+)$/.exec(bare);
  if (spacing !== null) {
    const amount = length(spacing[3] ?? "");
    const kind = spacing[1] === "p" ? "padding" : "margin";
    if (amount === null) return;
    const value = negative && typeof amount === "number" ? -amount : amount;
    const side = spacing[2] ?? "";
    const onPage = kind === "padding" && state.onPage;
    if (onPage && side === "") {
      box.paddingVertical = value;
      draft.sides.paddingHorizontal = value;
      return;
    }
    const target = onPage && /^[xlrse]$/.test(side) ? draft.sides : box;
    for (const key of SIDES[side] ?? []) target[kind + key] = value;
    return;
  }
  const gap = /^(?:gap|space)(-[xy])?-(.+)$/.exec(bare);
  if (gap !== null) {
    const amount = length(gap[2] ?? "");
    if (amount === null) return;
    const axis = gap[1];
    box[axis === "-x" ? "columnGap" : axis === "-y" ? "rowGap" : "gap"] =
      amount;
    return;
  }
  const size = /^(size|w|h|min-w|min-h|max-w|max-h|basis)-(.+)$/.exec(bare);
  if (size !== null) {
    const amount = length(size[2] ?? "");
    if (amount === null) {
      if (size[2] === "fit" || size[2] === "max")
        box.alignSelf ??= "flex-start";
      return;
    }
    const percent = typeof amount === "string";
    switch (size[1]) {
      case "size":
        box.width = amount;
        box.height = amount;
        return;
      case "w":
        // A desktop column width would leave a gap on a phone.
        if (percent || amount <= 64) box.width = amount;
        return;
      case "h":
        if (!percent) box.minHeight = amount;
        return;
      case "min-w":
        if (percent || amount <= 64) box.minWidth = amount;
        return;
      case "min-h":
        if (!percent && amount <= 200) box.minHeight = amount;
        return;
      case "basis":
        if (percent) Object.assign(box, { flexBasis: amount, width: amount });
        return;
      default:
        return;
    }
  }
  const inset =
    /^(inset|top|right|bottom|left|start|end)(?:-([xy]))?-(.+)$/.exec(bare);
  if (inset !== null) {
    if (draft.sticky) {
      draft.foot ||= inset[1] === "bottom";
      return;
    }
    const amount = length(inset[3] ?? "");
    if (amount === null) return;
    const value = negative && typeof amount === "number" ? -amount : amount;
    const keys =
      inset[1] !== "inset"
        ? [LOGICAL[inset[1] ?? ""] ?? inset[1]]
        : inset[2] === "x"
          ? ["left", "right"]
          : inset[2] === "y"
            ? ["top", "bottom"]
            : ["top", "right", "bottom", "left"];
    for (const key of keys) if (key !== undefined) box[key] = value;
    return;
  }
  const shift = /^translate-([xy])-(.+)$/.exec(bare);
  if (shift !== null) {
    const amount = length(shift[2] ?? "");
    if (amount === null || amount === 0) return;
    const far =
      typeof amount === "number"
        ? negative
          ? -amount
          : amount
        : negative
          ? `-${amount}`
          : amount;
    const held = Array.isArray(box.transform) ? box.transform : [];
    box.transform = [
      ...held,
      shift[1] === "x" ? { translateX: far } : { translateY: far },
    ];
    return;
  }
  if (bare.startsWith("rounded")) {
    const radius = RADIUS[bare.replace(/^rounded-?/, "")];
    if (radius !== undefined)
      Object.assign(box, { borderRadius: radius, borderCurve: "continuous" });
    return;
  }
  const border = /^border(?:-([xytblr]))?(?:-(0|2|4|dashed))?$/.exec(bare);
  if (border !== null) {
    if (border[2] === "dashed") {
      box.borderStyle = "dashed";
      return;
    }
    const width =
      border[2] === undefined ? StyleSheet.hairlineWidth : Number(border[2]);
    const side = border[1];
    if (side === undefined) {
      box.borderWidth = width;
      draft.outlined = width > 0;
    } else {
      const edges =
        side === "x"
          ? ["Left", "Right"]
          : side === "y"
            ? ["Top", "Bottom"]
            : (SIDES[side] ?? []);
      for (const edge of edges) box[`border${edge}Width`] = width;
    }
    box.borderColor ??= palette.colors.border;
    return;
  }
  if (bare.startsWith("divide-y")) {
    draft.divided = true;
    return;
  }
  const paint = /^(text|bg|border|fill)-(.+)$/.exec(bare);
  if (paint !== null) {
    const token = paint[2] ?? "";
    const type = paint[1] === "text" ? TYPE[token] : undefined;
    if (type !== undefined) {
      Object.assign(text, type);
      return;
    }
    const sized = /^\[([\d.]+)(px|rem)\](?:\/([\d.]+))?$/.exec(token);
    if (paint[1] === "text" && sized !== null) {
      // A phone's smallest readable type stands in for a desktop's.
      const fontSize = Math.max(
        11,
        Number(sized[1]) * (sized[2] === "rem" ? 16 : 1),
      );
      Object.assign(text, {
        fontSize,
        lineHeight: Math.round(fontSize * 1.38),
      });
      return;
    }
    const color = colorOf(token, palette);
    if (color === null) return;
    if (paint[1] === "text") text.color = color;
    if (paint[1] === "bg") {
      box.backgroundColor = color;
      draft.quiet = /^(?:card|muted|background|canvas)(?:\/|$)/.test(token);
    }
    if (paint[1] === "border") box.borderColor = color;
    return;
  }
  const clamp = /^line-clamp-(\d+)$/.exec(bare);
  if (clamp !== null) {
    draft.lines = Number(clamp[1]);
    return;
  }
  const opacity = /^opacity-(\d+)$/.exec(bare);
  if (opacity !== null) {
    box.opacity = Number(opacity[1]) / 100;
    return;
  }
  const columns = /^grid-cols-(.+)$/.exec(bare);
  if (columns !== null) draft.tracks = tracksOf(columns[1] ?? "");
}

// What a list has on a phone once its page and card have their margins.
const LIST_WIDTH = 329;

/** Splits `text` at `mark` outside brackets. */
function split(text: string, mark: string): string[] {
  const parts: string[] = [""];
  let depth = 0;
  for (const char of text) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === mark && depth === 0) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts;
}

const share = (grow: number): Track => ({ grow, width: undefined });
const inner = (call: string): string => call.slice(call.indexOf("(") + 1, -1);
const widthOf = (raw: string): number | undefined => {
  const amount = length(`[${raw}]`);
  return typeof amount === "number" ? amount : undefined;
};

function trackOf(raw: string): Track {
  const part = /^([\d.]+)fr$/.exec(raw);
  if (part !== null) return share(Number(part[1]));
  if (raw.startsWith("minmax("))
    return trackOf(split(inner(raw), ",")[1] ?? "auto");
  return { grow: 0, width: widthOf(raw) };
}

/** The columns `grid-cols-…` names; null for a single one. */
function tracksOf(raw: string): Resolved["tracks"] {
  if (raw === "subgrid") return "parent";
  const count = Number(raw);
  if (Number.isInteger(count))
    return count > 1 ? Array.from({ length: count }, () => share(1)) : null;
  if (!raw.startsWith("[")) return null;
  const tracks = split(raw.slice(1, -1), "_").flatMap((token): Track[] => {
    if (!token.startsWith("repeat(")) return [trackOf(token)];
    const [times = "", ...rest] = split(inner(token), ",");
    const each = trackOf(rest.join(","));
    if (Number.isInteger(Number(times)))
      return Array.from({ length: Number(times) }, () => each);
    const least = Math.max(
      ...[...rest.join(",").matchAll(/[\d.]+(?:px|rem)/g)].map(
        ([size]) => widthOf(size) ?? 0,
      ),
      1,
    );
    const fit = Math.max(1, Math.floor((LIST_WIDTH + 8) / (least + 8)));
    return Array.from({ length: fit }, () => each);
  });
  return tracks.length > 1 ? tracks : null;
}

const EMPTY: Resolved = {
  box: {},
  text: {},
  lines: undefined,
  hidden: false,
  flex: false,
  divided: false,
  card: false,
  tracks: null,
  collapses: false,
  marker: null,
  foot: false,
};

// Class strings come from source, so they are few; the bound only keeps a
// theme change from holding every earlier palette.
const LIMIT = 4000;
let cachedFor: Palette["colors"] | null = null;
const cache = new Map<string, Resolved>();

export function resolveClasses(
  className: string | undefined,
  palette: Palette,
  state: ElementState,
): Resolved {
  if (className === undefined || className.length === 0) return EMPTY;
  if (cachedFor !== palette.colors || cache.size > LIMIT) {
    cache.clear();
    cachedFor = palette.colors;
  }
  const key = `${state.disabled ? 1 : 0}${state.onPage ? 1 : 0}${className}`;
  const held = cache.get(key);
  if (held !== undefined) return held;
  const draft: Draft = {
    box: {},
    text: {},
    lines: undefined,
    hidden: false,
    flex: false,
    divided: false,
    outlined: false,
    quiet: false,
    marker: null,
    sticky: false,
    foot: false,
    tracks: null,
    sides: {},
  };
  for (const name of className.split(/\s+/)) {
    if (name.length === 0) continue;
    const parts = variantsOf(name);
    const utility = parts.pop();
    if (utility === undefined) continue;
    if (parts.every((variant) => applies(variant, palette, state)))
      applyClass(utility.replace(/^!|!$/g, ""), draft, palette, state);
  }
  const { box } = draft;
  const plain =
    box.borderColor === palette.colors.border ||
    (typeof box.borderColor === "string" &&
      box.borderColor.startsWith(palette.colors.border ?? "?"));
  const card =
    draft.outlined &&
    plain &&
    typeof box.borderRadius === "number" &&
    box.borderRadius >= 10 &&
    box.borderRadius < 100 &&
    typeof box.width !== "number";
  if (card && draft.quiet && state.onPage) delete box.backgroundColor;
  if (card || box.backgroundColor !== undefined)
    Object.assign(box, draft.sides);
  else if (state.onPage) {
    for (const key of OUTDENTS)
      if (typeof box[key] === "number" && box[key] < 0) delete box[key];
    // A strip held above a page leaves the space under it to the page, which
    // has none of its own here.
    if (
      box.flexShrink === 0 &&
      draft.sides.paddingHorizontal !== undefined &&
      box.paddingTop !== undefined
    ) {
      box.paddingHorizontal = PAGE_INSET;
      box.paddingBottom ??= box.paddingTop;
    }
  }
  const resolved: Resolved = {
    box,
    text: draft.text,
    lines: draft.lines,
    hidden: draft.hidden,
    flex: draft.flex,
    divided: draft.divided,
    card,
    tracks: draft.tracks,
    collapses: /(?:^|\s)empty:hidden(?:\s|$)/.test(className),
    marker: draft.marker,
    foot: draft.foot,
  };
  cache.set(key, resolved);
  return resolved;
}

/** How far words on the page itself sit in, to line up with a card's words. */
export const PAGE_INSET = 16;

/** A page reaches past its margin only to make up for a side padding. */
const OUTDENTS = ["marginHorizontal", "marginLeft", "marginRight"] as const;

const LAYOUT =
  /^(?:flex|alignSelf|margin|width$|minWidth$|position$|top$|left$|right$|bottom$|zIndex$|transform$)/;

/** Where an element sits, without how it looks: what a page may ask of a control. */
export function layoutOf(box: ViewStyle): ViewStyle {
  return Object.fromEntries(
    Object.entries(box).filter(
      ([key, value]) =>
        LAYOUT.test(key) &&
        key !== "flexDirection" &&
        key !== "flexWrap" &&
        !(key === "width" && typeof value === "number"),
    ),
  );
}
