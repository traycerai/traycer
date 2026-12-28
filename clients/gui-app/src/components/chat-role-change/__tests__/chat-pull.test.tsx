import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import {
  beginPull,
  bot,
  confirmBot,
  dispatchPointer,
  down,
  downMouse,
  expectNoChangeAsked,
  expectNothingSent,
  expectPullGone,
  inOneFrame,
  listNow,
  move,
  moveMouse,
  overStrip,
  pullLabel,
  pullOverStrip,
  pullableRow,
  row,
  runFrame,
  secondWorker,
  up,
  upOn,
  worker,
} from "./chat-pull-rig";
import {
  asBot,
  findSentence,
  openRoleChangeWindow,
  openTaskChatsWindow,
  openWorkers,
  previewChange,
  roleChangeChat,
} from "./role-change-rig";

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

describe("pulling a worker onto the bot strip", () => {
  it.each(["lesson", "task"] as const)(
    "%s window asks after a release on the strip, then sends one bot change",
    async (windowKind) => {
      const rig =
        windowKind === "lesson"
          ? await openRoleChangeWindow([bot, worker])
          : await openTaskChatsWindow([bot, worker]);
      listNow(rig, [bot, worker]);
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
      listNow(rig, [bot, asBot(worker)]);
      await findSentence("worker is a bot now");
    },
  );

  it.each([
    { edge: "left", at: { x: -1, y: 30 } },
    { edge: "right", at: { x: 300, y: 30 } },
    { edge: "top", at: { x: 120, y: -1 } },
    { edge: "bottom", at: { x: 120, y: 80 } },
    { edge: "cut-out corner", at: { x: 0, y: 0 } },
  ])("rejects a drop at the $edge strip boundary", async ({ at }) => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    pullOverStrip(pullableRow("worker"));
    inOneFrame(() => {
      dispatchPointer("pointermove", 1, { ...at, buttons: 1 });
      dispatchPointer("pointerup", 1, { ...at, buttons: 0 });
    });
    expectNoChangeAsked(rig);
    expectPullGone("worker");

    // The release alone, without a move that came before it.
    pullOverStrip(pullableRow("worker"));
    inOneFrame(() => dispatchPointer("pointerup", 1, { ...at, buttons: 0 }));
    expectNoChangeAsked(rig);
    expectPullGone("worker");
  });

  it("ends the first pull when a new worker is pressed", async () => {
    const rig = await openTaskChatsWindow([bot, worker, secondWorker]);
    await openWorkers(2);
    pullOverStrip(pullableRow("worker"));
    downMouse(pullableRow("second worker"));
    expectPullGone("worker");
    up(120, 30);
    expectNoChangeAsked(rig);
  });

  it("accepts a lit strip release only after two frames", async () => {
    const rig = await openTaskChatsWindow([bot, worker]);
    await openWorkers(1);
    for (const frames of [0, 1, 2]) {
      beginPull(pullableRow("worker"));
      move(120, 30, 1);
      expect(screen.getByText("becomes a bot")).toBeTruthy();
      for (let frame = 0; frame < frames; frame += 1) runFrame();
      up(120, 30);
      const questions = screen.queryAllByRole("dialog", {
        name: "Make “worker” a bot?",
      });
      expect({ frames, questions: questions.length }).toEqual({
        frames,
        questions: frames === 2 ? 1 : 0,
      });
      expectNothingSent(rig);
    }
  });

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

    listNow(rig, [bot]);
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Make “worker” a bot?" }),
      ).toBeNull(),
    );
    expectNoChangeAsked(rig);

    listNow(rig, [bot, worker]);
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

  it("shows the worker title beside the pointer", async () => {
    await openTaskChatsWindow([bot, workerWithTitle]);
    await openWorkers(1);
    beginPull(pullableRow("Friendly name"));
    expect(pullLabel("Friendly name").textContent).toBe("Friendly name");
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
});
