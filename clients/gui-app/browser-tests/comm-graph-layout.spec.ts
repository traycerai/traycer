import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  isCut,
  meet,
  readGraphTile,
  type Edges,
  type GraphTile,
  type TileControl,
} from "./support/comm-graph-tile.ts";
import { fixture } from "./support/fixtures.ts";

/**
 * The graph's tile at each size a split canvas or a phone gives it, in each
 * text size and two interface fonts, with each of its panels: every control is
 * whole, in reach and clear of the others.
 */

const WIDTHS = [240, 280, 320, 540, 560];
const HEIGHTS = [195, 500];
const SIZES = WIDTHS.flatMap((width) =>
  HEIGHTS.map((height) => ({ width, height })),
);
const TEXT_SIZES = [15, 16, 20];

type Mode = "office" | "graph";
type PanelKind = "closed" | "agent" | "message";

test.use({ locale: "en-US", timezoneId: "UTC" });

/** Resizes the tile as a person does, and waits until its layout stands still. */
async function resize(
  page: Page,
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  await page.getByTestId("tile").evaluate(async (tile, next) => {
    tile.style.width = `${String(next.width)}px`;
    tile.style.height = `${String(next.height)}px`;
    // The canvas's nodes are its picture, which a camera may still be moving.
    const layout = (): string =>
      JSON.stringify(
        [...tile.querySelectorAll("*")]
          .filter((element) => !element.closest(".react-flow__viewport"))
          .map((element) => element.getBoundingClientRect()),
      );
    const isMoving = (): boolean =>
      document
        .getAnimations()
        .some(
          (animation) =>
            animation.playState === "running" &&
            animation.effect?.getComputedTiming().iterations !== Infinity,
        );
    let previous = "";
    let still = 0;
    // A measured layout answers within a few frames; this many is a fault.
    for (let frame = 0; frame < 300; frame += 1) {
      await new Promise((done) => requestAnimationFrame(done));
      const current = layout();
      still = current === previous && !isMoving() ? still + 1 : 0;
      if (still === 3) return;
      previous = current;
    }
    throw new Error("the tile's layout never stood still");
  }, size);
}

const panel = (page: Page) => page.locator("[data-comm-graph-detail-panel]");

/** Opens a panel by key from `opener`, and leaves nothing with the focus. */
async function openFrom(page: Page, opener: Locator): Promise<void> {
  await opener.focus();
  await page.keyboard.press("Enter");
  await expect(panel(page)).toBeVisible();
  // A focused control shows a label over its neighbours.
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  });
  // A card of the opener or a label of Close may still be up, over the tile.
  await expect(
    page.locator('[data-slot="hover-card-content"], [role="tooltip"]'),
  ).toHaveCount(0);
}

async function closePanel(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Close details" }).focus();
  await page.keyboard.press("Enter");
  await expect(panel(page)).toHaveCount(0);
}

/** A control as a fault names it: a long label is cut. */
const called = ({ name }: TileControl): string =>
  name.length > 40 ? `${name.slice(0, 37)}...` : name;

/** The part of a control that shows: the list hides what is scrolled away. */
function showing(control: TileControl): Edges | null {
  const { box, list } = control;
  if (list === null) return box;
  const top = Math.max(box.top, list.top);
  const bottom = Math.min(box.bottom, list.bottom);
  return bottom - top > 1 ? { ...box, top, bottom } : null;
}

function isCutFromSide(inner: Edges, outer: Edges): boolean {
  return inner.left < outer.left - 0.5 || inner.right > outer.right + 0.5;
}

/** What is wrong with where one control lies, of itself. */
function ownFaults(
  control: TileControl,
  { notice, tile }: GraphTile,
): string[] {
  const name = called(control);
  const { icon, list, reached } = control;
  const faults: string[] = [];
  if (!control.hitAtCentre) faults.push(`${name}: not hit at its centre`);
  if (isCut(reached, tile)) faults.push(`${name}: outside the tile`);
  if (list !== null && isCutFromSide(reached, list)) {
    faults.push(`${name}: cut off at the side of the list`);
  }
  if (
    icon !== null &&
    (reached.right - reached.left < icon.width - 0.5 ||
      reached.bottom - reached.top < icon.height - 0.5)
  ) {
    faults.push(`${name}: smaller than its icon`);
  }
  const box = showing(control);
  if (
    box !== null &&
    notice !== null &&
    !control.inNotice &&
    meet(box, notice)
  ) {
    faults.push(`${name}: over the notice`);
  }
  return faults;
}

function liesOver(control: TileControl, other: TileControl): boolean {
  if (control.isResizeHandle || other.isResizeHandle) return false;
  // Two of the list's lie in it as they do, scrolled to or not.
  if (control.list !== null && other.list !== null) {
    return meet(control.box, other.box);
  }
  const [mine, theirs] = [showing(control), showing(other)];
  return mine !== null && theirs !== null && meet(mine, theirs);
}

/** What is wrong with each control, and between each two. */
function controlFaults(read: GraphTile): string[] {
  const faults = read.notice === null ? ["no notice"] : [];
  for (const [index, control] of read.controls.entries()) {
    faults.push(...ownFaults(control, read));
    for (const other of read.controls.slice(index + 1)) {
      if (liesOver(control, other)) {
        faults.push(`${called(control)}: over ${called(other)}`);
      }
    }
  }
  return faults;
}

/** What is wrong with the messages of an open panel. */
async function rowFaults(
  page: Page,
  panelKind: Exclude<PanelKind, "closed">,
): Promise<string[]> {
  // A message without its receiver is in an agent's list, not in that of the
  // messages between two agents.
  const held = [
    "open link",
    "scroll link",
    ...(panelKind === "agent" ? ["plain end"] : []),
  ];
  return page.getByTestId("tile").evaluate((tile, held) => {
    const list = tile.querySelector(
      '[data-comm-graph-detail-panel] [data-testid$="-events"]',
    );
    if (list === null) return ["no list of messages"];
    const faults: string[] = [];
    if (list.scrollWidth > list.clientWidth) {
      faults.push(
        `the list scrolls sideways by ${String(list.scrollWidth - list.clientWidth)}px`,
      );
    }
    const rows = [...list.querySelectorAll("[data-kind][data-collapsible]")];
    if (rows.length === 0) faults.push("no message rows");
    const context = document.createElement("canvas").getContext("2d");
    if (context === null) throw new Error("no canvas to measure with");
    const outside = (element: Element): boolean => {
      const box = element.getBoundingClientRect();
      const holder = list.getBoundingClientRect();
      return (
        box.width === 0 ||
        box.left < holder.left - 0.5 ||
        box.right > holder.right + 0.5
      );
    };
    /** How wide `name` is drawn: of its box, what nothing around it clips. */
    const drawnWidth = (name: Element): number => {
      let { left, right } = name.getBoundingClientRect();
      for (
        let around: Element | null = name;
        around !== null && around !== list.parentElement;
        around = around.parentElement
      ) {
        if (getComputedStyle(around).overflowX === "visible") continue;
        const box = around.getBoundingClientRect();
        left = Math.max(left, box.left);
        right = Math.min(right, box.right);
      }
      return Math.max(0, right - left);
    };
    /** What is wrong with the name of a message's sender or receiver. */
    const nameFault = (name: Element): string | null => {
      if (!name.checkVisibility({ visibilityProperty: true })) {
        return "name not displayed";
      }
      if (name.getBoundingClientRect().width === 0) return "name has no width";
      if (outside(name)) return "name not in the list";
      const style = getComputedStyle(name);
      context.font = style.font;
      context.letterSpacing =
        style.letterSpacing === "normal" ? "0px" : style.letterSpacing;
      const widthOf = (text: string): number => context.measureText(text).width;
      const natural = widthOf(name.textContent);
      const drawn = drawnWidth(name);
      if (natural <= drawn + 0.5) return null;
      const letters = Array.from(name.textContent);
      const needed =
        letters.length <= 2
          ? natural
          : widthOf(`${letters.slice(0, 2).join("")}\u2026`);
      if (drawn >= Math.floor(needed)) return null;
      return `${String(Math.floor(drawn))}px for its first two letters, which take ${String(Math.ceil(needed))}px`;
    };
    /** The element of an end that holds the text of its name. */
    const nameOf = (end: Element): Element | null =>
      [end, ...end.querySelectorAll("*")].find(
        (element) =>
          element.closest("[aria-hidden]") === null &&
          [...element.childNodes].some(
            (node) =>
              node.nodeType === Node.TEXT_NODE &&
              node.textContent?.trim() !== "",
          ),
      ) ?? null;
    /** The kinds of ends the rows hold. */
    const kinds = new Set<string>();
    const kindOf = (end: Element): string => {
      if (end.tagName !== "BUTTON") return "plain end";
      return end.querySelector("svg") === null ? "scroll link" : "open link";
    };
    const endFaults = (end: Element | null): string[] => {
      if (end === null) return ["none"];
      kinds.add(kindOf(end));
      const name = nameOf(end);
      if (name === null) return ["no name"];
      const fault = nameFault(name);
      const found = fault === null ? [] : [fault];
      if (end.tagName !== "BUTTON") return found;
      end.scrollIntoView({ block: "center" });
      const box = end.getBoundingClientRect();
      const hit = document.elementFromPoint(
        box.left + box.width / 2,
        box.top + box.height / 2,
      );
      return end.contains(hit) ? found : [...found, "link cannot be clicked"];
    };
    // The arrow stands between the two ends, or at the start of the
    // receiver's.
    const senderOf = (arrow: Element | undefined): Element | null =>
      arrow?.previousElementSibling ??
      arrow?.parentElement?.previousElementSibling?.firstElementChild ??
      null;
    const scrolled = list.scrollTop;
    for (const [index, row] of rows.entries()) {
      const at = `row ${String(index + 1)}`;
      const arrow = [...row.querySelectorAll("span[aria-hidden]")].find(
        (span) => span.textContent === "→",
      );
      for (const [side, end] of [
        ["sender", senderOf(arrow)],
        ["receiver", arrow?.nextElementSibling ?? null],
      ] as const) {
        faults.push(
          ...endFaults(end).map((fault) => `${at} ${side}: ${fault}`),
        );
      }
      for (const [what, element] of [
        ["clock", row.querySelector("time")],
        ["badge", row.querySelector('[data-testid*="-kind-"]')],
      ] as const) {
        if (element === null || outside(element)) {
          faults.push(`${at}: ${what} not wholly in the list`);
        }
      }
    }
    list.scrollTop = scrolled;
    const lacking = held.filter((kind) => !kinds.has(kind));
    return [...faults, ...lacking.map((kind) => `no ${kind} in the list`)];
  }, held);
}

/**
 * The transport bar, the zoom buttons and the legend's button are each there
 * whole or not at all.
 */
async function groupFaults(page: Page, mode: Mode): Promise<string[]> {
  const groups = [
    {
      group: "bar",
      parts: [
        "comm-graph-transport-play",
        "comm-graph-transport-speed",
        "comm-graph-transport-track",
        "comm-graph-transport-follow-live",
      ].map((id) => `[data-testid="${id}"]`),
      holder: '[data-testid="comm-graph-transport"]',
    },
    mode === "office"
      ? {
          group: "zoom buttons",
          parts: ["Zoom in", "Zoom out", "Fit the office floor"].map(
            (label) => `[aria-label="${label}"]`,
          ),
          holder: '[data-testid="comm-graph-office-canvas"]',
        }
      : {
          group: "zoom buttons",
          parts: ["Zoom In", "Zoom Out", "Fit View"].map(
            (label) => `[aria-label="${label}"]`,
          ),
          holder: '[data-testid="comm-graph-canvas"]',
        },
    ...(mode === "office"
      ? [
          {
            group: "legend button",
            parts: ['[data-testid="comm-graph-office-legend-toggle"]'],
            holder: '[data-testid="comm-graph-office-canvas"]',
          },
        ]
      : []),
  ];
  return page.getByTestId("tile").evaluate((tile, wanted) => {
    const faults: string[] = [];
    const isWithin = (box: DOMRect, outer: DOMRect): boolean =>
      box.left >= outer.left - 0.5 &&
      box.right <= outer.right + 0.5 &&
      box.top >= outer.top - 0.5 &&
      box.bottom <= outer.bottom + 0.5;
    for (const { group, parts, holder } of wanted) {
      const around = tile.querySelector(holder)?.getBoundingClientRect();
      const boxes = parts.map((part) => {
        const element = tile.querySelector(part);
        if (!element?.checkVisibility({ visibilityProperty: true })) {
          return null;
        }
        const box = element.getBoundingClientRect();
        return box.width === 0 || box.height === 0 ? null : box;
      });
      const shown = boxes.filter((box) => box !== null);
      if (shown.length === 0) continue;
      const bounds = tile.getBoundingClientRect();
      if (
        shown.length !== parts.length ||
        around === undefined ||
        !isWithin(around, bounds) ||
        !shown.every((box) => isWithin(box, around))
      ) {
        faults.push(`${group}: there in part`);
      }
    }
    return faults;
  }, groups);
}

/** What the tile must show whatever its size. */
function missing(
  { controls }: GraphTile,
  kind: PanelKind,
): ReadonlyArray<string> {
  const wanted = {
    closed: [
      "comm-graph-mode-office",
      "comm-graph-mode-graph",
      "Try again",
      "Play timeline",
      "comm-graph-transport-follow-live",
    ],
    agent: ["Close details", "Open agent"],
    message: ["Close details"],
  }[kind];
  // Some are named by their label and some by their test id.
  const shown = new Set(
    controls
      .filter(({ box }) => box.right > box.left && box.bottom > box.top)
      .map(({ name }) => name),
  );
  return wanted.filter((name) => !shown.has(name));
}

/**
 * The selector of what a person presses or drags in the tile. A control named
 * by its words or its test id is found by these too.
 */
const CONTROLS = 'button, [role="slider"], [role="separator"]';

/**
 * The bar's time is shown whole or not at all. A live graph has none to show:
 * the room held for one is measured, which is as wide as any. With no room it
 * wraps below its line, which cuts it off whole. A bar that is shown has that
 * room.
 */
async function timeFaults(page: Page): Promise<string[]> {
  return page.getByTestId("tile").evaluate((tile) => {
    const bar = tile.querySelector('[data-testid="comm-graph-transport"]');
    if (!bar?.checkVisibility({ visibilityProperty: true })) return [];
    const room = tile.querySelector(
      '[data-testid="comm-graph-transport-cursor-time-reserve"]',
    );
    const line = room?.parentElement?.parentElement;
    if (!room || !line) return ["no room for a time"];
    if (!line.checkVisibility({ visibilityProperty: true })) return [];
    const box = room.getBoundingClientRect();
    const around = line.getBoundingClientRect();
    const isSeen =
      around.width > 0 && box.top < around.bottom && box.bottom > around.top;
    const isWhole =
      box.left >= around.left - 0.5 &&
      box.right <= around.right + 0.5 &&
      box.top >= around.top - 0.5 &&
      box.bottom <= around.bottom + 0.5;
    return isSeen && !isWhole ? ["time: there in part"] : [];
  });
}

async function cellFaults(
  page: Page,
  mode: Mode,
  kind: PanelKind,
): Promise<string[]> {
  const read = await readGraphTile(page, CONTROLS);
  return [
    ...missing(read, kind).map((name) => `${name}: not there`),
    ...controlFaults(read),
    ...(kind === "closed" ? [] : await rowFaults(page, kind)),
    ...(await groupFaults(page, mode)),
    ...(await timeFaults(page)),
  ];
}

for (const mode of ["office", "graph"] as const) {
  for (const text of TEXT_SIZES) {
    for (const family of ["default", "mono"] as const) {
      test(`the ${mode} with ${String(text)}px text in the ${family} font keeps every control whole at every size`, async ({
        page,
      }) => {
        await page.goto(
          `${fixture("comm-graph-notice")}?mode=${mode}&width=560&height=500&font=${String(text)}&view=mission-control&bar&messages&names=pair${family === "mono" ? "&family=mono" : ""}`,
        );
        await expect(page.getByTestId("comm-graph-notice")).toBeVisible();
        await expect(page.locator("html")).toHaveCSS(
          "font-size",
          `${String(text)}px`,
        );
        if (family === "mono") {
          await expect(page.locator("body")).toHaveCSS(
            "font-family",
            /Wide Mono/,
          );
        }

        const faults: Record<string, string[]> = {};
        const walk = async (kind: PanelKind): Promise<void> => {
          for (const size of SIZES) {
            let found: string[];
            // One reading of the layout that stands still. A reading that
            // fails is a fault of its cell.
            try {
              await resize(page, size);
              found = await cellFaults(page, mode, kind);
            } catch (error) {
              found = [`could not be read: ${String(error).split("\n")[0]}`];
            }
            if (found.length === 0) continue;
            const open = kind === "closed" ? "panel closed" : `${kind} panel`;
            faults[
              `${mode} ${String(size.width)}x${String(size.height)} ${String(text)}px ${family}, ${open}`
            ] = found;
          }
        };

        await walk("closed");
        await resize(page, { width: 560, height: 500 });
        await openFrom(
          page,
          page.getByTestId(
            `comm-graph-${mode === "office" ? "office-agent" : "node"}-a`,
          ),
        );
        await walk("agent");
        if (mode === "graph") {
          await resize(page, { width: 560, height: 500 });
          await closePanel(page);
          await openFrom(page, page.locator(".react-flow__edge"));
          await walk("message");
        }

        expect(faults).toEqual({});
      });
    }
  }
}
