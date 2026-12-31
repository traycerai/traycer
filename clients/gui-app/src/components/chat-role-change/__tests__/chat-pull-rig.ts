import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import {
  roleChangeChat,
  ROLE_CHANGE_HOST_ID,
  type RoleChangeRig,
} from "./role-change-rig";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "light", themePreset: "default" }),
}));

let runHeldFrames: () => void;
let pressedPointerType = "mouse";

export const bot = roleChangeChat("bot", { chatKind: "bot", createdAt: 1 });
export const worker = roleChangeChat("worker", {
  chatKind: "agent",
  parentChatId: "bot",
  parentKind: "chat",
  createdAt: 2,
});
export const secondWorker = roleChangeChat("second worker", {
  chatKind: "agent",
  parentChatId: "bot",
  parentKind: "chat",
  createdAt: 3,
});

afterEach(() => {
  fireEvent.pointerCancel(document, { pointerId: 1 });
  cleanup();
  Reflect.deleteProperty(document, "elementFromPoint");
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  vi.unstubAllGlobals();
});

beforeEach(() => {
  runHeldFrames = holdFrames();
  pressedPointerType = "mouse";
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: (x: number, y: number): Element => {
      const strip = screen.queryByText("Drop here to make it a bot");
      const parent = strip?.parentElement;
      if (strip === null || parent === null || parent === undefined)
        return document.body;
      if (x >= 0 && x < 300 && y >= 0 && y < 80 && !(x < 3 && y < 3))
        return strip;
      if (x >= -12 && x < 312 && y >= -6 && y < 86) return parent;
      return document.body;
    },
  });
  class TestPointerEvent extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    readonly isPrimary: boolean;

    constructor(type: string, init: PointerEventInit) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? "mouse";
      this.isPrimary = init.isPrimary ?? true;
    }
  }
  vi.stubGlobal("PointerEvent", TestPointerEvent);
});

export function row(name: string): HTMLElement {
  const rows = screen.getAllByRole("button", { name });
  const found = rows.at(-1);
  if (found === undefined) throw new Error(`missing row: ${name}`);
  return found;
}

/** Looks only at the rows with a grip: to name every button is slow. */
export function pullableRow(name: string): HTMLElement {
  for (const grip of document.querySelectorAll("[data-pull]")) {
    const line = grip.closest("button")?.parentElement ?? null;
    if (line === null) continue;
    const button = within(line).queryByRole("button", { name });
    if (button !== null && button.contains(grip)) return button;
  }
  throw new Error(`no pull grip in row: ${name}`);
}

export function pullLabel(name: string): HTMLElement {
  const found = screen.queryByText(name, {
    selector: "div.fixed span.max-w-52",
  });
  if (found === null) throw new Error(`${name} pull label is missing`);
  return found;
}

export function down(
  target: HTMLElement,
  pointerType: string,
  button: number,
): void {
  pressedPointerType = pointerType;
  fireEvent.pointerDown(target, {
    isPrimary: true,
    button,
    buttons: 1,
    pointerType,
    pointerId: 1,
    clientX: 10,
    clientY: 10,
  });
}

export function upOn(
  target: HTMLElement,
  pointerId: number,
  pointerType: string,
): void {
  fireEvent.pointerUp(target, {
    isPrimary: true,
    pointerId,
    pointerType,
    button: 0,
    buttons: 0,
    clientX: 20,
    clientY: 20,
  });
}

export function move(x: number, y: number, buttons: number): void {
  fireEvent.pointerMove(document, {
    pointerId: 1,
    pointerType: pressedPointerType,
    buttons,
    clientX: x,
    clientY: y,
  });
}

export function up(x: number, y: number): void {
  fireEvent.pointerUp(document, {
    pointerId: 1,
    pointerType: pressedPointerType,
    button: 0,
    buttons: 0,
    clientX: x,
    clientY: y,
  });
}

export function inOneFrame(run: () => void): void {
  act(run);
}

export function dispatchPointer(
  type: "pointermove" | "pointerup" | "pointercancel",
  pointerId: number,
  position: {
    readonly x: number;
    readonly y: number;
    readonly buttons: number;
  },
): void {
  const { x, y, buttons } = position;
  document.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      pointerId,
      pointerType: pointerId === 1 ? pressedPointerType : "touch",
      isPrimary: true,
      button: 0,
      buttons,
      clientX: x,
      clientY: y,
    }),
  );
}

export function expectNoChangeAsked(rig: RoleChangeRig): void {
  expectNothingSent(rig);
  expect(
    screen.queryByRole("dialog", { name: /^Make “.+” a bot\?$/ }),
  ).toBeNull();
}

export function expectNothingSent(rig: RoleChangeRig): void {
  expect(rig.host.asked).toHaveLength(0);
  expect(rig.host.changeRequests).toHaveLength(0);
}

export async function confirmBot(name: string): Promise<void> {
  const question = await screen.findByRole("dialog", {
    name: `Make “${name}” a bot?`,
  });
  await userEvent
    .setup()
    .click(within(question).getByRole("button", { name: "Make bot" }));
}

export function expectPullGone(name: string): void {
  expect(screen.queryByText("Drop here to make it a bot")).toBeNull();
  expect(
    screen.queryByText(name, { selector: "div.fixed span.max-w-52" }),
  ).toBeNull();
}

function holdFrames(): () => void {
  let frameId = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frameId += 1;
    frames.set(frameId, callback);
    return frameId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames.delete(id);
  });
  return () => {
    const callbacks = [...frames.values()];
    frames.clear();
    act(() => callbacks.forEach((callback) => callback(0)));
  };
}

/** Paints one frame. */
export function runFrame(): void {
  runHeldFrames();
}

/** The computer lists these chats from now on, and the task reads the list. */
export function listNow(
  rig: RoleChangeRig,
  chats: readonly ChatRecordSummaryV116[],
): void {
  rig.host.setListChats(chats);
  act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
}

export function overStrip(): void {
  move(120, 30, 1);
  expect(screen.getByText("becomes a bot")).toBeTruthy();
  runFrame();
  runFrame();
}

export function downMouse(target: HTMLElement): void {
  down(target, "mouse", 0);
}

export function moveMouse(): void {
  move(20, 20, 1);
}

export function pullOverStrip(button: HTMLElement): void {
  beginPull(button);
  overStrip();
}

export function beginPull(button: HTMLElement): void {
  downMouse(button);
  moveMouse();
  expect(screen.getByText("Drop here to make it a bot")).toBeTruthy();
}

/** Makes the window as narrow as a phone, or wide again. */
export function setNarrow(isNarrow: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: isNarrow && query === "(width < 768px)",
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
  fireEvent(window, new Event("resize"));
}
