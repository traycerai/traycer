import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import type { PreviewChatRoleChangeResponse } from "@traycer/protocol/host/epic/chat-role-change";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import {
  asBot,
  asWorkerOf,
  changedAnswer,
  closeLessonWindow,
  findSentence,
  makeRoleChangeRig,
  openRoleChangeWindow,
  openTaskChatsWindow,
  openWorkers,
  previewChange,
  renderTaskWindow,
  roleChangeChat,
  ROLE_CHANGE_HOST_ID,
  taskTab,
  type RoleChangeRig,
} from "./role-change-rig";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

const assistantTask = vi.hoisted(() => ({ active: false }));
let runFrame: () => void;
let pressedPointerType = "mouse";
vi.mock("@/hooks/epic/use-is-assistant-task", () => ({
  useIsAssistantTask: () => assistantTask.active,
}));
vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientBindingFor: (entry: { readonly hostId: string } | null) =>
    entry === null
      ? null
      : (globalThis.__roleChangeAvailability?.get(entry.hostId) ?? null),
}));
vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => null,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string) =>
    globalThis.__roleChangeBinding?.hostClients.get(hostId) ?? null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => globalThis.__roleChangeBinding?.binding ?? null,
}));
vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "light", themePreset: "default" }),
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string) => ({
    ...mockLocalHostEntry,
    hostId,
    label: "Studio Mac",
  }),
}));

const bot = roleChangeChat("bot", { chatKind: "bot", createdAt: 1 });
const worker = roleChangeChat("worker", {
  chatKind: "agent",
  parentChatId: "bot",
  parentKind: "chat",
  createdAt: 2,
});
const secondWorker = roleChangeChat("second worker", {
  chatKind: "agent",
  parentChatId: "bot",
  parentKind: "chat",
  createdAt: 3,
});
const thread = roleChangeChat("thread", {
  chatKind: "thread",
  parentChatId: "bot",
  parentKind: "chat",
  threadOf: "bot",
  createdAt: 4,
});
const workerWithTitle = roleChangeChat("worker-id", {
  chatKind: "agent",
  parentChatId: "bot",
  parentKind: "chat",
  title: "Friendly name",
  createdAt: 3,
});
const orphanWorker = roleChangeChat("orphan", {
  chatKind: "agent",
  parentChatId: "missing parent",
  parentKind: "chat",
  createdAt: 4,
});

function updateRunningAnswer(epicId: string): PreviewChatRoleChangeResponse {
  return {
    kind: "change",
    epicId,
    mark: "role-change-mark",
    maxChats: 200,
    stopped: null,
    chats: [
      {
        chatId: "worker",
        status: "refused",
        reason: "update-running",
        connections: [],
      },
    ],
  };
}

afterEach(() => {
  fireEvent.pointerCancel(document, { pointerId: 1 });
  cleanup();
  Reflect.deleteProperty(document, "elementFromPoint");
  assistantTask.active = false;
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  vi.unstubAllGlobals();
});

beforeEach(() => {
  runFrame = holdFrames();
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

function row(name: string): HTMLElement {
  const rows = screen.getAllByRole("button", { name });
  const found = rows.at(-1);
  if (found === undefined) throw new Error(`missing row: ${name}`);
  return found;
}

function pullableRow(name: string): HTMLElement {
  const choices = screen.getAllByRole("button", { name });
  const found = choices.find(
    (button) => button.querySelector("[data-pull]") !== null,
  );
  if (found === undefined) throw new Error(`no pull grip in row: ${name}`);
  return found;
}

function pullLabel(name: string): HTMLElement {
  const found = screen.queryByText(name, {
    selector: "div.fixed span.max-w-52",
  });
  if (found === null) throw new Error(`${name} pull label is missing`);
  return found;
}

function down(target: HTMLElement, pointerType: string, button: number): void {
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

function upOn(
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

function move(x: number, y: number, buttons: number): void {
  fireEvent.pointerMove(document, {
    pointerId: 1,
    pointerType: pressedPointerType,
    buttons,
    clientX: x,
    clientY: y,
  });
}

function up(x: number, y: number): void {
  fireEvent.pointerUp(document, {
    pointerId: 1,
    pointerType: pressedPointerType,
    button: 0,
    buttons: 0,
    clientX: x,
    clientY: y,
  });
}

function inOneFrame(run: () => void): void {
  act(run);
}

function dispatchPointer(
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

function expectNoChangeAsked(rig: RoleChangeRig): void {
  expectNothingSent(rig);
  expect(
    screen.queryByRole("dialog", { name: /^Make “.+” a bot\?$/ }),
  ).toBeNull();
}

function expectNothingSent(rig: RoleChangeRig): void {
  expect(rig.host.asked).toHaveLength(0);
  expect(rig.host.changeRequests).toHaveLength(0);
}

async function confirmBot(name: string): Promise<void> {
  const question = await screen.findByRole("dialog", {
    name: `Make “${name}” a bot?`,
  });
  await userEvent
    .setup()
    .click(within(question).getByRole("button", { name: "Make bot" }));
}

function expectPullGone(name: string): void {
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

function overStrip(): void {
  move(120, 30, 1);
  expect(screen.getByText("becomes a bot")).toBeTruthy();
  runFrame();
  runFrame();
}

function downMouse(target: HTMLElement): void {
  down(target, "mouse", 0);
}

function moveMouse(): void {
  move(20, 20, 1);
}

function pullOverStrip(button: HTMLElement): void {
  beginPull(button);
  overStrip();
}

function beginPull(button: HTMLElement): void {
  downMouse(button);
  moveMouse();
  expect(screen.getByText("Drop here to make it a bot")).toBeTruthy();
}

/** Makes the window as narrow as a phone, or wide again. */
function setNarrow(isNarrow: boolean): void {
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

describe("pulling a worker onto the bot strip", () => {
  it.each(["lesson", "task"] as const)(
    "%s window asks after a release on the strip, then sends one bot change",
    async (windowKind) => {
      const rig =
        windowKind === "lesson"
          ? await openRoleChangeWindow([bot, worker])
          : await openTaskChatsWindow([bot, worker]);
      rig.host.setListChats([bot, worker]);
      act(() =>
        invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID),
      );
      await openWorkers(1);
      await waitFor(() => expect(row("worker")).toBeTruthy());
      const change = rig.host.changeRequests;
      const button = pullableRow("worker");
      expect(button.querySelector("[data-pull]")).toBeTruthy();
      rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
      beginPull(button);
      overStrip();
      up(120, 30);
      await screen.findByRole("dialog", { name: "Make “worker” a bot?" });
      expectNothingSent(rig);
      await confirmBot("worker");

      await waitFor(() => expect(change).toHaveLength(1));
      expect(change[0]).toMatchObject({
        kind: "change",
        epicId: rig.epicId,
        chatIds: ["worker"],
        place: { kind: "bot" },
      });
      rig.host.respondNext({
        results: [{ chatId: "worker", status: "changed" }],
        stopped: null,
        undo: null,
      });
      rig.host.setListChats([bot, asBot(worker)]);
      act(() =>
        invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID),
      );
      await findSentence("worker is a bot now");
    },
  );

  it.each([
    ...[
      { edge: "left", at: { x: -1, y: 30 } },
      { edge: "right", at: { x: 300, y: 30 } },
      { edge: "top", at: { x: 120, y: -1 } },
      { edge: "bottom", at: { x: 120, y: 80 } },
      { edge: "cut-out corner", at: { x: 0, y: 0 } },
    ].flatMap(({ edge, at }) => [
      { edge, how: "move then release", moveTo: at, releaseAt: at },
      {
        edge,
        how: "release without another move",
        moveTo: null,
        releaseAt: at,
      },
    ]),
  ])(
    "rejects a drop at the $edge strip boundary: $how",
    async ({ moveTo, releaseAt }) => {
      const rig = await openTaskChatsWindow([bot, worker]);
      await openWorkers(1);
      pullOverStrip(pullableRow("worker"));
      inOneFrame(() => {
        if (moveTo !== null)
          dispatchPointer("pointermove", 1, { ...moveTo, buttons: 1 });
        dispatchPointer("pointerup", 1, {
          ...releaseAt,
          buttons: 0,
        });
      });
      expectNoChangeAsked(rig);
      expectPullGone("worker");
    },
  );

  it("ends the first pull when a new worker is pressed", async () => {
    const rig = await openTaskChatsWindow([bot, worker, secondWorker]);
    await openWorkers(2);
    pullOverStrip(pullableRow("worker"));
    downMouse(pullableRow("second worker"));
    expectPullGone("worker");
    up(120, 30);
    expectNoChangeAsked(rig);
  });

  it.each([0, 1, 2] as const)(
    "accepts a lit strip release only after two frames (%s)",
    async (framesAfterEntry) => {
      const rig = await openTaskChatsWindow([bot, worker]);
      await openWorkers(1);
      beginPull(pullableRow("worker"));
      move(120, 30, 1);
      expect(screen.getByText("becomes a bot")).toBeTruthy();
      for (let frame = 0; frame < framesAfterEntry; frame += 1) runFrame();
      up(120, 30);
      expect(
        screen.queryAllByRole("dialog", { name: "Make “worker” a bot?" }),
      ).toHaveLength(framesAfterEntry === 2 ? 1 : 0);
      expectNothingSent(rig);
    },
  );

  it("does not drop after leaving and returning before the strip paints", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    beginPull(pullableRow("worker"));
    move(120, 30, 1);
    runFrame();
    move(120, 81, 1);
    move(120, 30, 1);
    runFrame();
    up(120, 30);
    expectNoChangeAsked(rig);
  });

  it("rejects a same-frame leave and return to the strip", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    pullOverStrip(pullableRow("worker"));
    inOneFrame(() => {
      dispatchPointer("pointermove", 1, { x: 120, y: 81, buttons: 1 });
      dispatchPointer("pointermove", 1, { x: 120, y: 30, buttons: 1 });
      dispatchPointer("pointerup", 1, { x: 120, y: 30, buttons: 0 });
    });
    expectNoChangeAsked(rig);
    expectPullGone("worker");
  });

  it("cancels the question and lets the worker be pulled again", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    pullOverStrip(pullableRow("worker"));
    up(120, 30);
    const question = await screen.findByRole("dialog", {
      name: "Make “worker” a bot?",
    });
    expectNothingSent(rig);
    await userEvent
      .setup()
      .click(within(question).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expectNoChangeAsked(rig));
    expect(pullableRow("worker")).toBeTruthy();

    pullOverStrip(pullableRow("worker"));
    up(120, 30);
    expect(
      await screen.findByRole("dialog", { name: "Make “worker” a bot?" }),
    ).toBeTruthy();
    expectNothingSent(rig);
  });

  it("closes a drop question when its worker disappears and does not reopen it", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    pullOverStrip(pullableRow("worker"));
    up(120, 30);
    expect(
      await screen.findByRole("dialog", { name: "Make “worker” a bot?" }),
    ).toBeTruthy();
    expectNothingSent(rig);

    rig.host.setListChats([bot]);
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Make “worker” a bot?" }),
      ).toBeNull(),
    );
    expectNoChangeAsked(rig);

    rig.host.setListChats([bot, worker]);
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() => {
      expectNoChangeAsked(rig);
      expect(pullableRow("worker")).toBeTruthy();
    });
  });

  it("does not draw a quick pull when 9 pixels and release arrive in one frame", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    downMouse(pullableRow("worker"));
    inOneFrame(() => {
      dispatchPointer("pointermove", 1, { x: 19, y: 10, buttons: 1 });
      dispatchPointer("pointerup", 1, { x: 19, y: 10, buttons: 0 });
    });
    expectNoChangeAsked(rig);
    expectPullGone("worker");
  });

  it("starts after 5 pixels but not at the 5 pixel edge", async () => {
    await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    const button = pullableRow("worker");
    downMouse(button);
    move(15, 10, 1);
    expect(screen.queryByText("Drop here to make it a bot")).toBeNull();
    move(16, 10, 1);
    await screen.findByText("Drop here to make it a bot");
    expect(pullLabel("worker")).toBeTruthy();
  });

  it("ignores a mouse click after a pull but accepts key and fresh press clicks", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    const button = pullableRow("worker");
    beginPull(button);
    fireEvent.keyDown(window, { key: "Escape" });
    upOn(button, 1, "mouse");
    fireEvent.click(button, { detail: 1, pointerId: 1 });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button, { detail: 0 });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button, { detail: 0 });
    expect(button.getAttribute("aria-pressed")).toBe("false");

    downMouse(button);
    upOn(button, 1, "mouse");
    fireEvent.click(button, { detail: 1, pointerId: 1 });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expectNoChangeAsked(rig);
  });

  it("ignores the pulled mouse click while preserving another pointer's click", async () => {
    const rig = await openTaskChatsWindow([bot, worker, secondWorker]);
    await openWorkers(2);
    const pulled = pullableRow("worker");
    const touched = pullableRow("second worker");
    beginPull(pulled);
    fireEvent.pointerDown(touched, {
      isPrimary: true,
      button: 0,
      buttons: 1,
      pointerType: "touch",
      pointerId: 2,
      clientX: 10,
      clientY: 10,
    });
    await userEvent.setup().keyboard("{Escape}");

    upOn(pulled, 1, "mouse");
    fireEvent.click(pulled, { detail: 1, pointerId: 1 });
    expect(pulled.getAttribute("aria-pressed")).toBe("false");

    upOn(touched, 2, "touch");
    fireEvent.click(touched, { detail: 1, pointerId: 2 });
    expect(touched.getAttribute("aria-pressed")).toBe("true");
    expectNoChangeAsked(rig);
  });

  it("ignores a second pointer while the pressed mouse is over the strip", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    pullOverStrip(pullableRow("worker"));
    inOneFrame(() => {
      dispatchPointer("pointermove", 2, { x: 120, y: 30, buttons: 1 });
      dispatchPointer("pointerup", 2, { x: 120, y: 30, buttons: 0 });
      dispatchPointer("pointercancel", 2, { x: 120, y: 30, buttons: 0 });
    });
    expect(screen.getByText("Drop here to make it a bot")).toBeTruthy();
    expectNoChangeAsked(rig);
    up(120, 30);
    await confirmBot("worker");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    expect(rig.host.asked[0]?.chatIds).toEqual(["worker"]);
  });

  it("does not pull on touch or right click, and pulls with a pen", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    const button = pullableRow("worker");
    down(button, "touch", 0);
    moveMouse();
    expect(screen.queryByText("Drop here to make it a bot")).toBeNull();
    down(button, "mouse", 2);
    moveMouse();
    expect(screen.queryByText("Drop here to make it a bot")).toBeNull();
    down(button, "pen", 0);
    moveMouse();
    await screen.findByText("Drop here to make it a bot");
    expect(pullLabel("worker")).toBeTruthy();
    expectNoChangeAsked(rig);
  });

  it("does not pull a bot", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    expect(row("bot").querySelector("[data-pull]")).toBeNull();
    expect(pullableRow("worker")).toBeTruthy();
    downMouse(row("bot"));
    moveMouse();
    expect(screen.queryByText("Drop here to make it a bot")).toBeNull();
    expectNoChangeAsked(rig);
    beginPull(pullableRow("worker"));
    expect(pullLabel("worker")).toBeTruthy();
  });

  it("closes the task window on Escape before a pull starts", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    downMouse(pullableRow("worker"));
    await userEvent.setup().keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Bots, threads and workers" }),
      ).toBeNull(),
    );
    expectNoChangeAsked(rig);
  });

  it("shows the hint for a worker whose upper chat is missing only when search finds it", async () => {
    await openTaskChatsWindow([orphanWorker]);
    expect(pullableRow("orphan")).toBeTruthy();
    expect(screen.getByText("Drag a worker to change it")).toBeTruthy();
    const search = screen.getByRole("searchbox", { name: "Find a chat" });
    fireEvent.change(search, { target: { value: "no match" } });
    await screen.findByText("No chat with that name.");
    expect(screen.queryByText("Drag a worker to change it")).toBeNull();
    fireEvent.change(search, { target: { value: "orphan" } });
    await screen.findByRole("button", { name: "orphan" });
    expect(screen.getByText("Drag a worker to change it")).toBeTruthy();
  });

  it("does not pull the worker's row under Before", async () => {
    const rig = await openRoleChangeWindow([bot, worker]);
    const before = screen.getByRole("group", { name: "Before" });
    const button = within(before).getByRole("button", { name: "worker" });
    expect(button.querySelector("[data-pull]")).toBeNull();
    downMouse(button);
    moveMouse();
    expect(screen.queryByText("Drop here to make it a bot")).toBeNull();
    expectNoChangeAsked(rig);
    await openWorkers(1);
    beginPull(pullableRow("worker"));
    expect(pullLabel("worker")).toBeTruthy();
  });

  it.each([
    "Escape",
    "blur",
    "pointercancel",
    "lostpointercapture",
    "main button up",
  ] as const)(
    "ends a lit pull on %s, then lets a fresh pull through",
    async (way) => {
      const rig = await openTaskChatsWindow([bot, worker]);
      await openWorkers(1);
      const button = pullableRow("worker");
      beginPull(button);
      overStrip();
      if (way === "Escape") {
        await userEvent.setup().keyboard("{Escape}");
      } else if (way === "blur") {
        fireEvent.blur(window);
      } else if (way === "pointercancel") {
        inOneFrame(() =>
          dispatchPointer("pointercancel", 1, { x: 120, y: 30, buttons: 0 }),
        );
      } else if (way === "lostpointercapture") {
        const area = row("worker").closest("div.contents");
        if (area === null) throw new Error("pull area is missing");
        inOneFrame(() =>
          area.dispatchEvent(
            new PointerEvent("lostpointercapture", {
              bubbles: true,
              pointerId: 1,
              pointerType: "mouse",
              isPrimary: true,
              button: 0,
              buttons: 0,
              clientX: 120,
              clientY: 30,
            }),
          ),
        );
      } else {
        inOneFrame(() =>
          dispatchPointer("pointermove", 1, { x: 120, y: 30, buttons: 0 }),
        );
      }
      await waitFor(() => expectPullGone("worker"));
      expect(
        screen.getByRole("dialog", { name: "Bots, threads and workers" }),
      ).toBeTruthy();
      expectNoChangeAsked(rig);
      up(120, 30);
      expectNoChangeAsked(rig);

      beginPull(button);
      overStrip();
      up(120, 30);
      await confirmBot("worker");
      await waitFor(() => expect(rig.host.asked).toHaveLength(1));
      expect(rig.host.asked[0]?.chatIds).toEqual(["worker"]);
    },
  );

  it("keeps a pen pull when the pressed row loses capture to the pull area", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    const button = pullableRow("worker");
    const area = button.closest("div.contents");
    if (area === null) throw new Error("pull area is missing");
    const capture = vi
      .spyOn(Element.prototype, "setPointerCapture")
      .mockImplementation(function (this: Element, pointerId: number) {
        if (this !== button)
          button.dispatchEvent(
            new PointerEvent("lostpointercapture", {
              bubbles: true,
              pointerId,
              pointerType: "pen",
              isPrimary: true,
              button: 0,
              buttons: 0,
              clientX: 20,
              clientY: 20,
            }),
          );
      });
    try {
      down(button, "pen", 0);
      move(20, 20, 1);
      expect(screen.getByText("Drop here to make it a bot")).toBeTruthy();
      expect(capture.mock.contexts).toContain(area);
      overStrip();
      up(120, 30);
      await confirmBot("worker");
      await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    } finally {
      capture.mockRestore();
    }
  });

  it.each(["blur", "main button up"] as const)(
    "ends a press before it pulls on %s and ignores later moves",
    async (way) => {
      const rig = await openTaskChatsWindow([bot, worker]);
      await openWorkers(1);
      downMouse(pullableRow("worker"));
      if (way === "blur") {
        fireEvent.blur(window);
      } else {
        inOneFrame(() =>
          dispatchPointer("pointermove", 1, { x: 40, y: 10, buttons: 0 }),
        );
      }
      inOneFrame(() =>
        dispatchPointer("pointermove", 1, { x: 80, y: 20, buttons: 1 }),
      );
      expectPullGone("worker");
      expectNoChangeAsked(rig);
    },
  );

  it("ends when the task window closes during a pull", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    const reachedDocument = vi.fn();
    document.addEventListener("keydown", reachedDocument);
    await openWorkers(1);
    beginPull(pullableRow("worker"));
    overStrip();
    inOneFrame(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }),
      );
    });
    expect(reachedDocument).not.toHaveBeenCalled();
    beginPull(pullableRow("worker"));
    overStrip();
    inOneFrame(() => {
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
      expect(
        screen.queryByRole("dialog", { name: "Bots, threads and workers" }),
      ).toBeNull();
    });
    document.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }),
    );
    expect(reachedDocument).toHaveBeenCalledTimes(1);
    up(120, 30);
    expectNoChangeAsked(rig);
    document.removeEventListener("keydown", reachedDocument);
  });

  it("ends when the chat disappears", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    beginPull(pullableRow("worker"));
    overStrip();
    rig.host.setListChats([bot]);
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() => expect(screen.queryByText("worker")).toBeNull());
    const listRequests = rig.host.listRequests;
    rig.host.setListChats([bot, worker]);
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(listRequests),
    );
    await waitFor(() => expect(pullableRow("worker")).toBeTruthy());
    dispatchPointer("pointermove", 1, { x: 120, y: 30, buttons: 1 });
    runFrame();
    runFrame();
    expectPullGone("worker");
    up(120, 30);
    expectNoChangeAsked(rig);
  });

  it("ends the pull when the task window starts migrating", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    pullOverStrip(pullableRow("worker"));
    await rig.startTaskMigration();
    await screen.findByText("Migrating your task");
    expectPullGone("worker");
    up(120, 30);
    expectNoChangeAsked(rig);
  });

  it("puts a refused worker back and says the computer is updating", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    expect(screen.getByText("Drag a worker to change it")).toBeTruthy();
    expect(pullableRow("worker")).toBeTruthy();
    beginPull(pullableRow("worker"));
    overStrip();
    up(120, 30);
    await confirmBot("worker");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    await waitFor(() =>
      expect(screen.queryByText("Drag a worker to change it")).toBeNull(),
    );
    expect(row("worker").querySelector("[data-pull]")).toBeNull();
    rig.host.respondNext(updateRunningAnswer(rig.epicId));
    await screen.findByText("Couldn't change: it is not updated yet");
    expect(rig.host.changeRequests).toHaveLength(0);
    await screen.findByText("Drag a worker to change it");
    expect(pullableRow("worker")).toBeTruthy();
    expect(screen.getByRole("button", { name: "1 worker" })).toBeTruthy();
    expect(row("worker")).toBeTruthy();
  });

  it("does not pull from Try again after an update-running refusal", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    rig.host.respondNext(updateRunningAnswer(rig.epicId));
    beginPull(pullableRow("worker"));
    expect(pullLabel("worker")).toBeTruthy();
    overStrip();
    up(120, 30);
    await confirmBot("worker");
    const retry = await screen.findByRole("button", {
      name: "Try again: worker",
    });
    downMouse(retry);
    moveMouse();
    expect(screen.queryByText("Drop here to make it a bot")).toBeNull();
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it("shows the offline reason without sending when a worker is dropped", async () => {
    const rig = await makeRoleChangeRig([bot, worker]);
    rig.turnComputerOff();
    await rig.renderWithoutSupported();
    await closeLessonWindow();
    await renderTaskWindow(rig, taskTab(rig));
    expect(screen.getByText("Drag a worker to change it")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "worker" })).toBeNull();
    await openWorkers(1);
    expect(pullableRow("worker")).toBeTruthy();
    beginPull(pullableRow("worker"));
    expect(pullLabel("worker")).toBeTruthy();
    overStrip();
    up(120, 30);
    await confirmBot("worker");
    await screen.findByText("Couldn't change: Studio Mac is offline");
    expectNoChangeAsked(rig);
  });

  it("shows the worker title beside the pointer", async () => {
    await openTaskChatsWindow([bot, workerWithTitle]);
    await openWorkers(1);
    beginPull(pullableRow("Friendly name"));
    expect(pullLabel("Friendly name").textContent).toBe("Friendly name");
  });

  it("ends when another change of the pulled chat starts", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    beginPull(pullableRow("worker"));
    overStrip();
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    const started = rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: "worker", kind: "agent" }],
      place: { kind: "bot" },
    });
    await waitFor(() =>
      expect(screen.queryByText("Drop here to make it a bot")).toBeNull(),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.failNext("refused");
    await started;
    await waitFor(() => expect(pullableRow("worker")).toBeTruthy());
    dispatchPointer("pointermove", 1, { x: 120, y: 30, buttons: 1 });
    runFrame();
    runFrame();
    expectPullGone("worker");
    up(120, 30);
    expect(rig.host.changeRequests).toHaveLength(1);
  });

  it("ends when a reconnect takes away the bot place", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    beginPull(pullableRow("worker"));
    overStrip();
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [{ from: "agent", to: "thread" }],
      undo: true,
    });
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    await waitFor(() =>
      expect(screen.queryByText("Drop here to make it a bot")).toBeNull(),
    );
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [{ from: "agent", to: "bot" }],
      undo: true,
    });
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    await waitFor(() => expect(pullableRow("worker")).toBeTruthy());
    dispatchPointer("pointermove", 1, { x: 120, y: 30, buttons: 1 });
    runFrame();
    runFrame();
    expectPullGone("worker");
    up(120, 30);
    expectNoChangeAsked(rig);
  });

  it("keeps the hint when the first worker is awaiting a preview", async () => {
    const rig = await openTaskChatsWindow([bot, worker, secondWorker]);
    await openWorkers(2);
    pullOverStrip(pullableRow("worker"));
    up(120, 30);
    await confirmBot("worker");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    expect(row("worker").querySelector("[data-pull]")).toBeNull();
    expect(row("second worker").querySelector("[data-pull]")).toBeTruthy();
    expect(screen.getByText("Drag a worker to change it")).toBeTruthy();
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it("offers no grip for thread only, then pulls the same worker after bot support reconnects", async () => {
    const rig = await makeRoleChangeRig([bot, worker]);
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [{ from: "agent", to: "thread" }],
      undo: true,
    });
    await rig.render();
    await closeLessonWindow();
    await renderTaskWindow(rig, taskTab(rig));
    await openWorkers(1);
    expect(row("worker").querySelector("[data-pull]")).toBeNull();
    expectNoChangeAsked(rig);

    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [{ from: "agent", to: "bot" }],
      undo: true,
    });
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    const button = await waitFor(() => pullableRow("worker"));
    beginPull(button);
    expect(pullLabel("worker")).toBeTruthy();
  });

  it("does not let a thread pull even when bot change is offered", async () => {
    const rig = await openTaskChatsWindow([bot, worker, thread]);
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [
        { from: "agent", to: "bot" },
        { from: "thread", to: "bot" },
      ],
      undo: true,
    });
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    await openWorkers(1);
    await screen.findByRole("button", { name: "Change to… thread" });
    const threadRow = row("thread");
    expect(threadRow.querySelector("[data-pull]")).toBeNull();
    expect(pullableRow("worker")).toBeTruthy();

    downMouse(threadRow);
    moveMouse();
    expectPullGone("thread");
    up(120, 30);
    expectNoChangeAsked(rig);
  });

  it("replaces and restores the lesson heading line around an Esc-cancelled pull", async () => {
    await openRoleChangeWindow([bot, worker]);
    await openWorkers(1);
    expect(screen.getByText("Drag a worker to change it")).toBeTruthy();
    beginPull(pullableRow("worker"));
    expect(pullLabel("worker").textContent).toBe("worker");
    const user = userEvent.setup();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByText("Drop here to make it a bot")).toBeNull(),
    );
    expect(screen.getByText("Drag a worker to change it")).toBeTruthy();
    expect(
      screen.getByRole("dialog", { name: "What changed in this task" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("dialog", { name: "Change to… worker" }),
    ).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "What changed in this task" }),
      ).toBeNull(),
    );
  });

  it("keeps the completed change in the heading when the next pull is cancelled", async () => {
    const rig = await openRoleChangeWindow([bot, worker, secondWorker]);
    await openWorkers(2);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    beginPull(pullableRow("worker"));
    overStrip();
    up(120, 30);
    await confirmBot("worker");
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    rig.host.setListChats([bot, asBot(worker), secondWorker]);
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await findSentence("worker is a bot now");

    beginPull(pullableRow("second worker"));
    fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
    await waitFor(() =>
      expect(screen.queryByText("Drop here to make it a bot")).toBeNull(),
    );
    expect(await findSentence("worker is a bot now")).toBeTruthy();
  });

  it("does not start a pull from Change to and opens its list", async () => {
    await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    expect(pullableRow("worker")).toBeTruthy();
    const change = screen.getByRole("button", { name: "Change to… worker" });
    downMouse(change);
    moveMouse();
    expect(screen.queryByText("Drop here to make it a bot")).toBeNull();
    fireEvent.pointerUp(document, { pointerId: 1, buttons: 0 });
    fireEvent.click(change);
    await screen.findByRole("dialog", { name: "Change to… worker" });
  });

  it("does not pull in phone layout", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    expect(pullableRow("worker")).toBeTruthy();
    expect(screen.getByText("Drag a worker to change it")).toBeTruthy();
    setNarrow(true);
    await waitFor(() =>
      expect(screen.queryByText("Drag a worker to change it")).toBeNull(),
    );
    const button = row("worker");
    expect(button.querySelector("[data-pull]")).toBeNull();
    downMouse(button);
    moveMouse();
    expect(screen.queryByText("Drop here to make it a bot")).toBeNull();
    expect(screen.queryByText("Drag a worker to change it")).toBeNull();
    expectNoChangeAsked(rig);
  });

  it("ends when the lesson gets as narrow as a phone during a pull", async () => {
    const rig = await openRoleChangeWindow([bot, worker]);
    await openWorkers(1);
    pullOverStrip(pullableRow("worker"));
    setNarrow(true);
    setNarrow(false);
    expectPullGone("worker");
    up(120, 30);
    expectNoChangeAsked(rig);
  });

  it("shows the change of a dropped worker under Now when the lesson narrows from Before", async () => {
    const rig = await openRoleChangeWindow([bot, worker]);
    await openWorkers(1);
    setNarrow(true);
    const before = screen.getByRole("tab", { name: /^Before/ });
    fireEvent.mouseDown(before);
    expect(before.getAttribute("aria-selected")).toBe("true");
    setNarrow(false);
    pullOverStrip(pullableRow("worker"));
    up(120, 30);
    await confirmBot("worker");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    setNarrow(true);
    const now = screen.getByRole("tab", { name: /^Now/ });
    expect(now.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Changing")).toBeTruthy();
  });

  it("hides the hint for a coarse pointer while leaving the worker pullable", async () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: query === "(pointer: coarse)",
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }),
    });
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    fireEvent(window, new Event("resize"));
    await waitFor(() =>
      expect(screen.queryByText("Drag a worker to change it")).toBeNull(),
    );
    expect(row("worker").querySelector("[data-pull]")).toBeTruthy();
    expectNoChangeAsked(rig);
  });

  it("shows no hint or grip when the computer offers no role change", async () => {
    const rig = await makeRoleChangeRig([bot, worker]);
    await rig.render();
    await closeLessonWindow();
    await renderTaskWindow(rig, taskTab(rig));
    await openWorkers(1);
    expect(pullableRow("worker")).toBeTruthy();
    rig.serveOnly([]);
    rig.reconnect(ROLE_CHANGE_HOST_ID);
    await waitFor(() =>
      expect(row("worker").querySelector("[data-pull]")).toBeNull(),
    );
    expect(screen.queryByText("Drag a worker to change it")).toBeNull();
  });

  it("ends when permission becomes unavailable during a pull", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    beginPull(pullableRow("worker"));
    overStrip();
    rig.setPermissionRole(null);
    await waitFor(() =>
      expect(screen.queryByText("Drop here to make it a bot")).toBeNull(),
    );
    rig.setPermissionRole("owner");
    await waitFor(() => expect(pullableRow("worker")).toBeTruthy());
    dispatchPointer("pointermove", 1, { x: 120, y: 30, buttons: 1 });
    expectPullGone("worker");
    up(120, 30);
    expectNoChangeAsked(rig);
  });

  it("pulls without selecting or scrolling the Before row, and only pales its own worker", async () => {
    const child = roleChangeChat("child", {
      chatKind: "agent",
      parentChatId: "worker",
      parentKind: "chat",
      createdAt: 3,
    });
    await openRoleChangeWindow([bot, worker, child]);
    await openWorkers(2);
    const now = screen.getAllByRole("group", { name: "Now" })[0];
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    beginPull(pullableRow("worker"));
    const before = screen.getByRole("group", { name: "Before" });
    expect(
      within(before)
        .getAllByRole("button")
        .every((button) => button.getAttribute("aria-pressed") === "false"),
    ).toBe(true);
    expect(scrollIntoView).not.toHaveBeenCalled();
    const workerNow = within(now).getByRole("button", { name: "worker" });
    const childNow = within(now).getByRole("button", { name: "child" });
    expect(workerNow.parentElement?.classList.contains("bg-info/14")).toBe(
      true,
    );
    expect(childNow.parentElement?.classList.contains("opacity-40")).toBe(true);
    expect(childNow.parentElement?.classList.contains("bg-info/14")).toBe(
      false,
    );
    await userEvent.setup().keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByText("Drop here to make it a bot")).toBeNull(),
    );
    expect(workerNow.parentElement?.classList.contains("bg-info/14")).toBe(
      false,
    );
  });

  it("keeps pulling a child when its worker becomes a bot above it", async () => {
    const child = roleChangeChat("child", {
      chatKind: "agent",
      parentChatId: "worker",
      parentKind: "chat",
      createdAt: 3,
    });
    const rig = await openTaskChatsWindow([bot, worker, child]);
    await openWorkers(2);
    beginPull(pullableRow("child"));
    rig.host.setListChats([bot, asBot(worker), asWorkerOf(child, "worker")]);
    const listRequests = rig.host.listRequests;
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() =>
      expect(rig.host.listRequests).toBeGreaterThan(listRequests),
    );
    await waitFor(() => expect(rig.chatRecord("worker")?.chatKind).toBe("bot"));
    await openWorkers(1);
    await waitFor(() =>
      expect(
        screen
          .getAllByRole("button", { name: "child" })
          .some(
            (candidate) =>
              candidate.querySelector("span[hidden]")?.textContent ===
              "a worker for worker",
          ),
      ).toBe(true),
    );
    expect(pullLabel("child").textContent).toBe("child");
    overStrip();
    up(120, 30);
    await confirmBot("child");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    expect(rig.host.asked[0]).toMatchObject({
      kind: "change",
      chatIds: ["child"],
    });
  });
});
