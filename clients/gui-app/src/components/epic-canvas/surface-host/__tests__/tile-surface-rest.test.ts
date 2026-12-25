import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import {
  hostTileSurface,
  restTileSurface,
} from "@/components/epic-canvas/surface-host/tile-surface-rest";

let front: HTMLElement;
let record: HTMLElement;
let other: HTMLElement;
let stops: Array<() => void>;

function addRecord(text: string): HTMLElement {
  const element = document.body.appendChild(document.createElement("div"));
  hostTileSurface(element);
  element.innerHTML = `<p>${text}</p><button>Copy</button><div></div>`;
  const island = element.querySelector("div")?.attachShadow({ mode: "open" });
  if (island !== undefined)
    island.innerHTML = "<p>diff</p><button>Open</button>";
  return element;
}

function rest(element: HTMLElement): () => void {
  const stop = restTileSurface(element);
  stops.push(stop);
  return stop;
}

function part(
  element: ParentNode | null | undefined,
  name: string,
): HTMLElement {
  const found = element?.querySelector(name);
  if (!(found instanceof HTMLElement)) throw new Error(`no ${name}`);
  return found;
}

function island(element: HTMLElement): ShadowRoot | null {
  return part(element, "div").shadowRoot;
}

/** The records whose whole content is hidden. */
function closed(): HTMLElement[] {
  return [front, record, other].filter((each) =>
    each.hasAttribute("data-closed"),
  );
}

function select(from: Node, to: Node): void {
  document.getSelection()?.setBaseAndExtent(from, 0, to, to.childNodes.length);
  document.dispatchEvent(new Event("selectionchange"));
}

/** Presses a key and says where a Tab starts for it, if not where it would by itself. */
function startOfTab(init: KeyboardEventInit): string | null {
  const before = document.activeElement;
  (before ?? document.body).dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
      ...init,
    }),
  );
  const start = document.activeElement;
  if (start === null || start === before) return null;
  if (start.previousElementSibling === record) return "behind it";
  return start.nextElementSibling === record ? "before it" : "elsewhere";
}

beforeEach(() => {
  vi.useFakeTimers();
  stops = [];
  front = addRecord("In front");
  record = addRecord("At rest");
  other = addRecord("At rest too");
});

afterEach(() => {
  for (const stop of stops) stop();
  document.getSelection()?.removeAllRanges();
  for (const each of [front, record, other]) each.remove();
  vi.useRealTimers();
});

it("takes a record out of the Tab order while it rests, and hides none of it", async () => {
  const show = rest(record);
  await vi.runAllTimersAsync();
  expect(record.getAttribute("tabindex")).toBe("-1");
  expect(closed()).toEqual([]);
  show();
  expect(record.hasAttribute("tabindex")).toBe(false);
});

it("hands the focus back when code moves it into a record at rest", () => {
  const box = part(front, "button");
  rest(record);
  for (const target of [
    part(record, "button"),
    part(island(record), "button"),
  ]) {
    box.focus();
    target.focus();
    expect(document.activeElement).toBe(box);
  }
});

it("tells no other listener of a focus in a record at rest", () => {
  const seen: string[] = [];
  const note = (event: Event): void => {
    seen.push(event.type);
  };
  for (const type of ["focus", "focusin"]) {
    document.addEventListener(type, note, { capture: true });
    onTestFinished(() => {
      document.removeEventListener(type, note, { capture: true });
    });
  }
  rest(record);
  part(record, "button").focus();
  part(island(record), "button").focus();
  expect(seen).toEqual([]);
  part(front, "button").focus();
  expect(seen.sort()).toEqual(["focus", "focusin"]);
});

it("leaves the focus nowhere when nothing had it, or something in a shadow root", () => {
  rest(record);
  part(record, "button").focus();
  expect(document.activeElement).toBe(document.body);
  part(island(front), "button").focus();
  part(record, "button").focus();
  expect(record.contains(document.activeElement)).toBe(false);
});

it("lets the focus into a record that is shown again", () => {
  rest(other);
  rest(record)();
  part(record, "button").focus();
  expect(document.activeElement).toBe(part(record, "button"));
});

it.each([
  { shiftKey: false, start: "behind it" },
  { shiftKey: true, start: "before it" },
])(
  "starts a Tab beside the record the focus was in last (shift $shiftKey)",
  async ({ shiftKey, start }) => {
    const button = part(record, "button");
    button.focus();
    rest(record);
    button.blur();
    // The window comes to the front again. Its own event moves no focus.
    window.dispatchEvent(new FocusEvent("focus"));
    const places = document.body.childElementCount;
    expect(startOfTab({ shiftKey })).toBe(start);
    await vi.runAllTimersAsync();
    expect(document.body.childElementCount).toBe(places);
  },
);

it("leaves a Tab alone that starts elsewhere, or that the app takes", () => {
  const button = part(record, "button");
  const leave = (): void => {
    stops.pop()?.();
    button.focus();
    rest(record);
    button.blur();
  };
  leave();
  document.body.dispatchEvent(new Event("pointerdown"));
  expect(startOfTab({})).toBeNull();
  leave();
  part(front, "button").focus();
  part(front, "button").blur();
  expect(startOfTab({})).toBeNull();
  leave();
  document.body.addEventListener("keydown", (event) => event.preventDefault(), {
    once: true,
  });
  expect(startOfTab({})).toBeNull();
  leave();
  expect(startOfTab({ key: "a" })).toBeNull();
});

it("closes a record a selection reaches into, and no other", () => {
  rest(record);
  rest(other);
  select(part(front, "p"), part(record, "p"));
  expect(closed()).toEqual([record]);
});

it("closes a record a selection lies in", () => {
  rest(record);
  rest(other);
  select(part(record, "p"), part(record, "p"));
  expect(closed()).toEqual([record]);
});

it("leaves the records covered for a caret and for a selection in front", () => {
  rest(record);
  document.getSelection()?.collapse(part(record, "p"), 0);
  document.dispatchEvent(new Event("selectionchange"));
  select(part(front, "p"), part(front, "p"));
  expect(closed()).toEqual([]);
});

it("closes a record that comes to rest with text selected in it, and opens it when it is shown", async () => {
  select(part(record, "p"), part(record, "p"));
  const show = rest(record);
  rest(other);
  await vi.runAllTimersAsync();
  expect(closed()).toEqual([record]);
  show();
  expect(closed()).toEqual([]);
});

it("hears nothing once no record is at rest", () => {
  part(record, "button").focus();
  rest(record)();
  select(part(front, "p"), part(other, "p"));
  expect(startOfTab({})).toBeNull();
  expect(closed()).toEqual([]);
});

it("names no declaration on a whole record that its content would inherit", () => {
  const css = readFileSync(
    path.resolve(import.meta.dirname, "../tile-surface-rest.css"),
    "utf8",
  );
  const cover = /^\[data-resting\] \{([^}]*)\}/m.exec(css)?.[1] ?? "";
  expect(
    [...cover.matchAll(/([a-z-]+):/g)].map(([, property]) => property),
  ).toEqual(["opacity", "clip-path"]);
});
