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
import {
  DndContext,
  PointerSensor,
  useDraggable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import type { ReactNode } from "react";
import type { PreviewChatRoleChangeResponse } from "@traycer/protocol/host/epic/chat-role-change";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import {
  asBot,
  asWorkerOf,
  changedAnswer,
  findSentence,
  makeRoleChangeRig,
  openRoleChangeWindow,
  openTaskChats,
  openTaskChatsInRig,
  openWorkers,
  previewChange,
  roleChangeChat,
  ROLE_CHANGE_HOST_ID,
} from "./role-change-rig";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

const assistantTask = vi.hoisted(() => ({ active: false }));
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
const workerWithTitle = roleChangeChat("worker-id", {
  chatKind: "agent",
  parentChatId: "bot",
  parentKind: "chat",
  title: "Friendly name",
  createdAt: 3,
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
  assistantTask.active = false;
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  vi.unstubAllGlobals();
});

beforeEach(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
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

function OuterDragArea(props: {
  readonly children: ReactNode;
  readonly onDragStart: () => void;
}): ReactNode {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );
  return (
    <DndContext sensors={sensors} onDragStart={props.onDragStart}>
      <OuterDraggable>{props.children}</OuterDraggable>
    </DndContext>
  );
}

function OuterDraggable(props: { readonly children: ReactNode }): ReactNode {
  const { setNodeRef, listeners } = useDraggable({ id: "outer-app-window" });
  return (
    <div ref={setNodeRef} {...listeners}>
      {props.children}
    </div>
  );
}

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

function move(x: number, y: number, buttons: number): void {
  fireEvent.pointerMove(document, {
    pointerId: 1,
    pointerType: "mouse",
    buttons,
    clientX: x,
    clientY: y,
  });
}

function up(x: number, y: number): void {
  fireEvent.pointerUp(document, {
    pointerId: 1,
    pointerType: "mouse",
    button: 0,
    buttons: 0,
    clientX: x,
    clientY: y,
  });
}

function overStrip(): void {
  const strip = screen.getByText("Drop here to make it a bot");
  vi.spyOn(strip, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 300, 80),
  );
  move(120, 30, 1);
}

function downMouse(target: HTMLElement): void {
  down(target, "mouse", 0);
}

function moveMouse(): void {
  move(20, 20, 1);
}

function upMouse(): void {
  up(20, 20);
}

describe("pulling a worker onto the bot strip", () => {
  it.each(["lesson", "task"] as const)(
    "%s window sends one bot change for the worker when released on the strip",
    async (windowKind) => {
      const opened =
        windowKind === "lesson"
          ? { rig: await openRoleChangeWindow([bot, worker]) }
          : await openTaskChats([bot, worker]);
      opened.rig.host.setListChats([bot, worker]);
      act(() =>
        invalidateEpicChatRecords(opened.rig.queryClient, ROLE_CHANGE_HOST_ID),
      );
      await openWorkers(1);
      await waitFor(() => expect(row("worker")).toBeTruthy());
      const change = opened.rig.host.changeRequests;
      const button = pullableRow("worker");
      expect(button.querySelector("[data-pull]")).toBeTruthy();
      opened.rig.host.respondNext(previewChange(opened.rig.epicId, ["worker"]));
      downMouse(button);
      moveMouse();
      await screen.findByText("Drop here to make it a bot");
      overStrip();
      await screen.findByText("becomes a bot");
      up(120, 30);

      await waitFor(() => expect(change).toHaveLength(1));
      expect(change[0]).toMatchObject({
        kind: "change",
        epicId: opened.rig.epicId,
        chatIds: ["worker"],
        place: { kind: "bot" },
      });
      opened.rig.host.respondNext({
        results: [{ chatId: "worker", status: "changed" }],
        stopped: null,
        undo: null,
      });
      opened.rig.host.setListChats([bot, asBot(worker)]);
      act(() =>
        invalidateEpicChatRecords(opened.rig.queryClient, ROLE_CHANGE_HOST_ID),
      );
      await findSentence("worker is a bot now");
    },
  );

  it.each([
    [
      "outside",
      (button: HTMLElement) => {
        downMouse(button);
        moveMouse();
        move(500, 500, 1);
        up(500, 500);
      },
    ],
    [
      "Escape",
      (button: HTMLElement) => {
        downMouse(button);
        moveMouse();
        fireEvent.keyDown(window, { key: "Escape" });
        upMouse();
      },
    ],
    [
      "cancel",
      (button: HTMLElement) => {
        downMouse(button);
        moveMouse();
        fireEvent.pointerCancel(document, { pointerId: 1 });
      },
    ],
  ])("ends a pull on %s without changing the row", async (name, finish) => {
    const { rig } = await openTaskChats([bot, worker]);
    await openWorkers(1);
    const button = pullableRow("worker");
    downMouse(button);
    moveMouse();
    await screen.findByText("Drop here to make it a bot");
    expect(pullLabel("worker")).toBeTruthy();
    finish(button);
    await waitFor(() =>
      expect(screen.queryByText("Drop here to make it a bot")).toBeNull(),
    );
    expect(
      screen.queryByText("worker", {
        selector: "div.fixed span.max-w-52",
      }),
    ).toBeNull();
    expect(rig.host.changeRequests).toHaveLength(0);
    expect(row("worker")).toBeTruthy();
    if (name === "Escape") {
      await userEvent.setup().keyboard("{Escape}");
      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", { name: "Bots, threads and workers" }),
        ).toBeNull(),
      );
    } else {
      expect(
        screen.getByRole("dialog", { name: "Bots, threads and workers" }),
      ).toBeTruthy();
    }
  });

  it("treats a four pixel movement as a press", async () => {
    await openTaskChats([bot, worker]);
    await openWorkers(1);
    const button = pullableRow("worker");
    downMouse(button);
    move(14, 10, 1);
    expect(screen.queryByText("Drop here to make it a bot")).toBeNull();
    up(14, 10);
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
  });

  it("ignores the click after a pull, then lets a later click pick the row", async () => {
    await openTaskChats([bot, worker]);
    await openWorkers(1);
    const button = pullableRow("worker");
    downMouse(button);
    move(30, 10, 1);
    await screen.findByText("Drop here to make it a bot");
    move(500, 500, 1);
    up(500, 500);
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => {
      fireEvent.click(button);
      expect(button.getAttribute("aria-pressed")).toBe("false");
    });
  });

  it("does not pull on touch or right click, and pulls with a pen", async () => {
    const { rig } = await openTaskChats([bot, worker]);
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
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it("does not pull a bot", async () => {
    const { rig } = await openTaskChats([bot, worker]);
    await openWorkers(1);
    downMouse(row("bot"));
    moveMouse();
    expect(screen.queryByText("Drop here to make it a bot")).toBeNull();
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it("does not pull the worker's row under Before", async () => {
    await openRoleChangeWindow([bot, worker]);
    const before = screen.getByRole("group", { name: "Before" });
    const button = within(before).getByRole("button", { name: "worker" });
    expect(button.querySelector("[data-pull]")).toBeNull();
    downMouse(button);
    moveMouse();
    expect(screen.queryByText("Drop here to make it a bot")).toBeNull();
  });

  it("ends on Escape while held, even if the pointer is later released over the strip", async () => {
    const { rig } = await openTaskChats([bot, worker]);
    await openWorkers(1);
    downMouse(pullableRow("worker"));
    moveMouse();
    await screen.findByText("Drop here to make it a bot");
    overStrip();
    fireEvent.keyDown(
      screen.getByRole("dialog", { name: "Bots, threads and workers" }),
      { key: "Escape", code: "Escape" },
    );
    up(120, 30);
    expect(rig.host.changeRequests).toHaveLength(0);
    expect(
      screen.getByRole("dialog", { name: "Bots, threads and workers" }),
    ).toBeTruthy();
  });

  it("ends on blur while over the strip before releasing there", async () => {
    const { rig } = await openTaskChats([bot, worker]);
    await openWorkers(1);
    downMouse(pullableRow("worker"));
    moveMouse();
    await screen.findByText("Drop here to make it a bot");
    overStrip();
    await screen.findByText("becomes a bot");
    fireEvent.blur(window);
    await waitFor(() =>
      expect(screen.queryByText("Drop here to make it a bot")).toBeNull(),
    );
    expect(
      screen.queryByText("worker", {
        selector: "div.fixed span.max-w-52",
      }),
    ).toBeNull();
    up(120, 30);
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it("ends when the task window closes during a pull", async () => {
    const { rig, onClose } = await openTaskChats([bot, worker]);
    await openWorkers(1);
    downMouse(pullableRow("worker"));
    moveMouse();
    await screen.findByText("Drop here to make it a bot");
    overStrip();
    onClose();
    expect(onClose).toHaveBeenCalledTimes(1);
    up(120, 30);
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it("ends when the chat disappears", async () => {
    const { rig } = await openTaskChats([bot, worker]);
    await openWorkers(1);
    downMouse(pullableRow("worker"));
    moveMouse();
    await screen.findByText("Drop here to make it a bot");
    overStrip();
    rig.host.setListChats([bot]);
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() => expect(screen.queryByText("worker")).toBeNull());
    up(120, 30);
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it.each(["lesson", "task"] as const)(
    "%s window ends the pull when the task starts migrating",
    async (windowKind) => {
      const rig = await openRoleChangeWindow([bot, worker]);
      if (windowKind === "task") await openTaskChatsInRig(rig, undefined);
      await openWorkers(1);
      downMouse(pullableRow("worker"));
      moveMouse();
      await screen.findByText("Drop here to make it a bot");
      overStrip();
      await screen.findByText("becomes a bot");
      await rig.startTaskMigration();
      await screen.findByText("Migrating your task");
      expect(screen.queryByText("Drop here to make it a bot")).toBeNull();
      up(120, 30);
      expect(rig.host.changeRequests).toHaveLength(0);
    },
  );

  it("puts a refused worker back and says the computer is updating", async () => {
    const { rig } = await openTaskChats([bot, worker]);
    await openWorkers(1);
    downMouse(pullableRow("worker"));
    moveMouse();
    await screen.findByText("Drop here to make it a bot");
    overStrip();
    rig.host.respondNext(updateRunningAnswer(rig.epicId));
    up(120, 30);
    await waitFor(() =>
      expect(
        rig.host.previewRequests.some((request) => request.kind === "change"),
      ).toBe(true),
    );
    await screen.findByText("Couldn't change: it is not updated yet");
    expect(rig.host.changeRequests).toHaveLength(0);
    expect(screen.getByRole("button", { name: "1 worker" })).toBeTruthy();
    expect(row("worker")).toBeTruthy();
  });

  it("does not pull from Try again after an update-running refusal", async () => {
    const { rig } = await openTaskChats([bot, worker]);
    await openWorkers(1);
    rig.host.respondNext(updateRunningAnswer(rig.epicId));
    downMouse(pullableRow("worker"));
    moveMouse();
    await screen.findByText("Drop here to make it a bot");
    expect(pullLabel("worker")).toBeTruthy();
    overStrip();
    await screen.findByText("becomes a bot");
    up(120, 30);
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
    await openTaskChatsInRig(rig, undefined);
    await openWorkers(1);
    downMouse(pullableRow("worker"));
    moveMouse();
    await screen.findByText("Drop here to make it a bot");
    expect(pullLabel("worker")).toBeTruthy();
    overStrip();
    await screen.findByText("becomes a bot");
    up(120, 30);
    await screen.findByText("Couldn't change: Studio Mac is offline");
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it("shows the worker title beside the pointer", async () => {
    await openTaskChats([bot, workerWithTitle]);
    await openWorkers(1);
    downMouse(pullableRow("Friendly name"));
    moveMouse();
    await screen.findByText("Drop here to make it a bot");
    expect(pullLabel("Friendly name").textContent).toBe("Friendly name");
  });

  it("ends when another change of the pulled chat starts", async () => {
    const { rig } = await openTaskChats([bot, worker]);
    await openWorkers(1);
    downMouse(pullableRow("worker"));
    moveMouse();
    await screen.findByText("Drop here to make it a bot");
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
    up(120, 30);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    rig.host.setListChats([bot, asBot(worker)]);
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await started;
    expect(rig.host.changeRequests).toHaveLength(1);
  });

  it("ends when a reconnect takes away the bot place", async () => {
    const { rig } = await openTaskChats([bot, worker]);
    await openWorkers(1);
    downMouse(pullableRow("worker"));
    moveMouse();
    await screen.findByText("Drop here to make it a bot");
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
    up(120, 30);
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it.each([
    { place: "thread", canPull: false },
    { place: "bot", canPull: true },
  ] as const)(
    "shows the same row's pull grip when bot is offered ($place)",
    async ({ place, canPull }) => {
      const rig = await makeRoleChangeRig([bot, worker]);
      rig.host.setSupported(rig.epicId, {
        kind: "supported",
        changes: [{ from: "agent", to: place }],
        undo: true,
      });
      await rig.render();
      await openTaskChatsInRig(rig, undefined);
      await openWorkers(1);
      const button = row("worker");
      expect(button.querySelector("[data-pull]") !== null).toBe(canPull);
      expect(screen.queryByText("Drop here to make it a bot")).toBeNull();
    },
  );

  it("says under the title that a worker can be dragged", async () => {
    await openTaskChats([bot, worker]);
    expect(screen.getByText("Drag a worker to change it")).toBeTruthy();
  });

  it("keeps the outer app drag quiet while a worker is pulled", async () => {
    const rig = await openRoleChangeWindow([bot, worker]);
    const outerStart = vi.fn();
    await openTaskChatsInRig(rig, (content) => (
      <OuterDragArea onDragStart={outerStart}>{content}</OuterDragArea>
    ));
    const title = screen.getByRole("heading", {
      name: "Bots, threads and workers",
    });
    downMouse(title);
    moveMouse();
    await waitFor(() => expect(outerStart).toHaveBeenCalledTimes(1));
    upMouse();

    const workers = await screen.findByRole("button", { name: "1 worker" });
    await waitFor(() => {
      fireEvent.click(workers);
      expect(row("worker")).toBeTruthy();
    });
    downMouse(pullableRow("worker"));
    moveMouse();
    await screen.findByText("Drop here to make it a bot");
    expect(pullLabel("worker").textContent).toBe("worker");
    expect(outerStart).toHaveBeenCalledTimes(1);
  });

  it("replaces and restores the lesson heading line around an Esc-cancelled pull", async () => {
    await openRoleChangeWindow([bot, worker]);
    await openWorkers(1);
    expect(screen.getByText("Drag a worker to change it")).toBeTruthy();
    downMouse(pullableRow("worker"));
    moveMouse();
    await screen.findByText("Drop here to make it a bot");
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
      screen.queryByRole("dialog", { name: "Change worker to" }),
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
    downMouse(pullableRow("worker"));
    moveMouse();
    await screen.findByText("Drop here to make it a bot");
    overStrip();
    up(120, 30);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    rig.host.setListChats([bot, asBot(worker), secondWorker]);
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    const completedHeading = await findSentence("worker is a bot now");

    downMouse(pullableRow("second worker"));
    moveMouse();
    await screen.findByText("Drop here to make it a bot");
    fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
    await waitFor(() =>
      expect(screen.queryByText("Drop here to make it a bot")).toBeNull(),
    );
    expect(completedHeading).toBeTruthy();
    expect(await findSentence("worker is a bot now")).toBeTruthy();
  });

  it("does not start a pull from Change to and opens its list", async () => {
    await openTaskChats([bot, worker]);
    await openWorkers(1);
    expect(pullableRow("worker")).toBeTruthy();
    const change = screen.getByRole("button", { name: "Change to… worker" });
    downMouse(change);
    moveMouse();
    expect(screen.queryByText("Drop here to make it a bot")).toBeNull();
    fireEvent.pointerUp(document, { pointerId: 1, buttons: 0 });
    fireEvent.click(change);
    await screen.findByRole("dialog", { name: "Change worker to" });
  });

  it("does not pull in phone layout", async () => {
    const { rig } = await openTaskChats([bot, worker]);
    await openWorkers(1);
    expect(pullableRow("worker")).toBeTruthy();
    expect(screen.getByText("Drag a worker to change it")).toBeTruthy();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: () => ({
        matches: true,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }),
    });
    fireEvent(window, new Event("resize"));
    await waitFor(() =>
      expect(screen.queryByText("Drag a worker to change it")).toBeNull(),
    );
    const button = row("worker");
    expect(button.querySelector("[data-pull]")).toBeNull();
    downMouse(button);
    moveMouse();
    expect(screen.queryByText("Drop here to make it a bot")).toBeNull();
    expect(screen.queryByText("Drag a worker to change it")).toBeNull();
    expect(rig.host.changeRequests).toHaveLength(0);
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
    const coarse = await openTaskChats([bot, worker]);
    await openWorkers(1);
    fireEvent(window, new Event("resize"));
    await waitFor(() =>
      expect(screen.queryByText("Drag a worker to change it")).toBeNull(),
    );
    expect(row("worker").querySelector("[data-pull]")).toBeTruthy();
    expect(coarse.rig.host.changeRequests).toHaveLength(0);
  });

  it("shows no hint or grip when the computer offers no role change", async () => {
    const rig = await makeRoleChangeRig([bot, worker]);
    await rig.render();
    await openTaskChatsInRig(rig, undefined);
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
    const { rig } = await openTaskChats([bot, worker]);
    await openWorkers(1);
    downMouse(pullableRow("worker"));
    moveMouse();
    await screen.findByText("Drop here to make it a bot");
    overStrip();
    rig.setPermissionRole(null);
    await waitFor(() =>
      expect(screen.queryByText("Drop here to make it a bot")).toBeNull(),
    );
    up(120, 30);
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it("keeps the worker and its own worker pale while pulling, without dimming another worker", async () => {
    const child = roleChangeChat("child", {
      chatKind: "agent",
      parentChatId: "worker",
      parentKind: "chat",
      createdAt: 3,
    });
    const sibling = roleChangeChat("sibling", {
      chatKind: "agent",
      parentChatId: "bot",
      parentKind: "chat",
      createdAt: 4,
    });
    await openTaskChats([bot, worker, child, sibling]);
    await openWorkers(3);
    downMouse(pullableRow("worker"));
    moveMouse();
    await screen.findByText("Drop here to make it a bot");
    expect(pullLabel("worker").textContent).toBe("worker");
    expect(row("worker").parentElement?.classList.contains("opacity-40")).toBe(
      true,
    );
    expect(row("child").parentElement?.classList.contains("opacity-40")).toBe(
      true,
    );
    expect(row("sibling").parentElement?.classList.contains("opacity-40")).toBe(
      false,
    );
    overStrip();
    await screen.findByText("becomes a bot");
  });

  it("pulls the same worker when its row moves under another chat", async () => {
    const other = roleChangeChat("other", { chatKind: "bot", createdAt: 3 });
    const { rig } = await openTaskChats([bot, worker, other]);
    await openWorkers(1);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    downMouse(pullableRow("worker"));
    moveMouse();
    await screen.findByText("Drop here to make it a bot");
    rig.host.setListChats([bot, other, asWorkerOf(worker, "other")]);
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "worker" })).toHaveLength(1),
    );
    overStrip();
    up(120, 30);
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    expect(rig.host.changeRequests[0]).toMatchObject({
      kind: "change",
      chatIds: ["worker"],
    });
  });
});
