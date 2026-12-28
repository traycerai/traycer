import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  asBot,
  changedAnswer,
  openRoleChangeWindow,
  findSentence,
  openWorkers,
  previewChange,
  roleChangeChat,
  ROLE_CHANGE_HOST_ID,
  ROLE_CHANGE_VIEWER,
  type RoleChangeRig,
} from "./role-change-rig";
import { readSupportedChanges } from "@/lib/chat-role-change/supported-changes";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";

const viewport = vi.hoisted(() => ({
  phone: false,
  listeners: new Set<() => void>(),
}));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>();
  const mobileApp = await import("@/lib/mobile-app");
  const react = await import("react");
  return {
    ...original,
    useIsMobileViewport: () =>
      react.useSyncExternalStore(
        (listener) => {
          viewport.listeners.add(listener);
          return () => {
            viewport.listeners.delete(listener);
          };
        },
        () => viewport.phone || mobileApp.isPhoneLayoutOnly(),
      ),
  };
});
vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "light", themePreset: "default" }),
}));

const parent = roleChangeChat("parent", { chatKind: "bot", createdAt: 1 });
const worker = roleChangeChat("worker", {
  chatKind: "agent",
  parentChatId: "parent",
  parentKind: "chat",
  createdAt: 2,
});

function setPhone(width: number, installed: boolean): void {
  act(() => {
    viewport.phone = !installed && width < 768;
    setPhoneLayoutOnly(installed);
    for (const listener of viewport.listeners) listener();
  });
}

async function showNow(): Promise<void> {
  const now = await screen.findByRole("tab", { name: /^Now/ });
  fireEvent.mouseDown(now);
  await waitFor(() => expect(now.getAttribute("aria-selected")).toBe("true"));
}

function tapWorker(): void {
  const rows = screen.getAllByRole("button", { name: /^worker(?:\s|$)/ });
  const row = rows.at(-1);
  if (row === undefined) throw new Error("Now worker row was not found");
  fireEvent.click(row);
}

function panelOf(tab: HTMLElement): HTMLElement {
  const id = tab.getAttribute("aria-controls");
  if (id === null) throw new Error("tab has no panel id");
  const panel = document.getElementById(id);
  if (panel === null) throw new Error("tab panel is missing");
  return panel;
}

function resizeWindow(width: number, height: number): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
  });
  Object.defineProperty(window, "innerHeight", {
    configurable: true,
    value: height,
  });
  fireEvent.resize(window);
}

async function waitForSupportedAnswer(rig: RoleChangeRig): Promise<void> {
  await waitFor(() =>
    expect(
      readSupportedChanges(
        rig.queryClient,
        ROLE_CHANGE_VIEWER,
        rig.epicId,
        ROLE_CHANGE_HOST_ID,
      )?.kind,
    ).toBe("supported"),
  );
}

async function finishChange(rig: RoleChangeRig): Promise<void> {
  await waitFor(() => expect(rig.host.asked).toHaveLength(1));
  rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
  await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
  rig.host.setListChats([parent, asBot(worker)]);
  rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
}

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  viewport.phone = false;
  setPhoneLayoutOnly(false);
});

describe("chat role changes on a phone", () => {
  it.each([
    { name: "a narrow window", installed: false },
    { name: "the installed app at 1024 pixels", installed: true },
  ])("changes a tapped worker from its row in $name", async ({ installed }) => {
    setPhone(installed ? 1024 : 390, installed);
    const rig = await openRoleChangeWindow([parent, worker]);
    await waitForSupportedAnswer(rig);
    expect(screen.queryByRole("button", { name: /Change to/ })).toBeNull();

    await showNow();
    await openWorkers(1);
    tapWorker();
    const sheet = await screen.findByRole("dialog", {
      name: /^Change ?worker ?to$/,
    });
    expect(sheet).not.toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "A bot of its own" }));
    await finishChange(rig);
    expect(await findSentence("worker is a bot now")).not.toBeNull();
    expect(rig.host.asked).toHaveLength(1);
    expect(rig.host.changeRequests).toHaveLength(1);
  });

  it("lights a bot without opening a list or asking the computer, while a worker opens the list", async () => {
    setPhone(390, false);
    const bot = roleChangeChat("another bot", {
      chatKind: "bot",
      createdAt: 3,
    });
    const rig = await openRoleChangeWindow([parent, bot, worker]);
    await waitForSupportedAnswer(rig);
    await showNow();
    await openWorkers(1);
    const botRows = screen.getAllByRole("button", { name: "another bot" });
    const botRow = botRows.at(-1);
    if (botRow === undefined) throw new Error("Now bot row was not found");
    fireEvent.click(botRow);
    expect(
      screen.queryByRole("dialog", { name: /^Change ?another bot ?to$/ }),
    ).toBeNull();
    expect(botRow.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(botRow);
    expect(botRow.getAttribute("aria-pressed")).toBe("false");

    expect(rig.host.asked).toHaveLength(0);

    tapWorker();
    expect(
      await screen.findByRole("dialog", { name: /^Change ?worker ?to$/ }),
    ).not.toBeNull();
  });

  it("only lights a teammate's chat and sends no request", async () => {
    setPhone(390, false);
    const teammate = roleChangeChat("teammate", {
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
      ownerUserId: "teammate-owner",
      createdAt: 3,
    });
    const rig = await openRoleChangeWindow([parent, worker, teammate]);
    const { result } = renderHook(() => useOpenEpicHandle(), {
      wrapper: rig.wrapper,
    });
    act(() =>
      result.current.store.setState(({ chats }) => ({
        chats: {
          ...chats,
          byId: {
            ...chats.byId,
            teammate: { ...chats.byId.teammate, ownedByViewer: false },
          },
        },
      })),
    );
    await waitForSupportedAnswer(rig);
    await showNow();
    await openWorkers(2);
    tapWorker();
    await screen.findByRole("dialog", { name: /^Change ?worker ?to$/ });
    await userEvent.setup().keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: /^Change/ })).toBeNull(),
    );
    const row = screen.getByRole("button", { name: "teammate" });
    fireEvent.click(row);
    expect(row.getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("dialog", { name: /^Change/ })).toBeNull();
    expect(rig.host.asked).toHaveLength(0);
    expect(rig.host.changeRequests).toHaveLength(0);
  });

  it("closes the list when the computer can do less after a new connection, and opens none after it", async () => {
    setPhone(390, false);
    const rig = await openRoleChangeWindow([parent, worker]);
    await waitForSupportedAnswer(rig);
    await showNow();
    await openWorkers(1);
    tapWorker();
    await screen.findByRole("dialog", { name: /^Change ?worker ?to$/ });

    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [{ from: "bot", to: "agent" }],
      undo: true,
    });
    act(() => rig.host.reconnect());
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: /^Change/ })).toBeNull(),
    );
    await waitForSupportedAnswer(rig);
    tapWorker();
    expect(screen.queryByRole("dialog", { name: /^Change/ })).toBeNull();
    expect(rig.host.asked).toHaveLength(0);
  });

  it("shows the offline reason without sending and opens the list after reconnect", async () => {
    setPhone(390, false);
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.turnComputerOff();
    await showNow();
    await openWorkers(1);
    tapWorker();
    expect(
      await screen.findByText("Couldn't change: Studio Mac is offline"),
    ).not.toBeNull();
    expect(rig.host.asked).toHaveLength(0);
    expect(rig.host.changeRequests).toHaveLength(0);

    rig.turnComputerOn();
    await waitForSupportedAnswer(rig);
    tapWorker();
    expect(
      await screen.findByRole("dialog", { name: /^Change ?worker ?to$/ }),
    ).not.toBeNull();
  });

  it("keeps an in-flight worker lit and does not open another list", async () => {
    setPhone(390, false);
    const rig = await openRoleChangeWindow([parent, worker]);
    await waitForSupportedAnswer(rig);
    await showNow();
    await openWorkers(1);
    tapWorker();
    fireEvent.click(
      await screen.findByRole("option", { name: "A bot of its own" }),
    );
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));

    const lit = screen
      .getAllByRole("button", { name: /^worker(?:\s|$)/ })
      .at(-1);
    if (lit === undefined) throw new Error("Now worker row was not found");
    fireEvent.click(lit);
    expect(lit.getAttribute("aria-pressed")).toBe("false");
    tapWorker();
    expect(
      screen.queryByRole("dialog", { name: /^Change ?worker ?to$/ }),
    ).toBeNull();
    const rows = screen.getAllByRole("button", { name: /^worker(?:\s|$)/ });
    expect(rows.at(-1)?.getAttribute("aria-pressed")).toBe("true");
    expect(rig.host.asked).toHaveLength(1);
    expect(rig.host.changeRequests).toHaveLength(1);
  });

  it("repeats the same phone-list request after its answer is lost", async () => {
    setPhone(390, false);
    const rig = await openRoleChangeWindow([parent, worker]);
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    rig.host.failNext("arrived");
    await showNow();
    await openWorkers(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    tapWorker();
    fireEvent.click(
      await screen.findByRole("option", { name: "A bot of its own" }),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    const firstRequest = rig.host.changeRequests[0];
    rig.host.setListChats([parent, asBot(worker)]);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(await findSentence("worker is a bot now")).not.toBeNull();
    expect(rig.host.changeRequests[1]).toEqual(firstRequest);
  });

  it("Escape closes the phone list first, then closes the lesson", async () => {
    setPhone(390, false);
    await openRoleChangeWindow([parent, worker]);
    await showNow();
    await openWorkers(1);
    tapWorker();
    await screen.findByRole("dialog", { name: /^Change ?worker ?to$/ });
    const user = userEvent.setup();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: /^Change/ })).toBeNull(),
    );
    expect(
      screen.getByRole("dialog", { name: "What changed in this task" }),
    ).not.toBeNull();

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "What changed in this task" }),
      ).toBeNull(),
    );
  });

  it("closes the list at a wide width and keeps the worker lit", async () => {
    setPhone(390, false);
    const rig = await openRoleChangeWindow([parent, worker]);
    await waitForSupportedAnswer(rig);
    await showNow();
    await openWorkers(1);
    const workerRow = screen
      .getAllByRole("button", { name: /^worker(?:\s|$)/ })
      .at(-1);
    if (workerRow === undefined)
      throw new Error("Now worker row was not found");
    fireEvent.click(workerRow);
    await screen.findByRole("dialog", { name: /^Change ?worker ?to$/ });
    expect(workerRow.getAttribute("aria-pressed")).toBe("true");

    setPhone(1024, false);

    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: /^Change ?worker ?to$/ }),
      ).toBeNull(),
    );
    const wideWorkerRow = screen
      .getAllByRole("button", { name: /^worker(?:\s|$)/ })
      .at(-1);
    if (wideWorkerRow === undefined)
      throw new Error("wide Now worker row was not found");
    expect(wideWorkerRow.getAttribute("aria-pressed")).toBe("true");
    const [parentRow] = screen.getAllByRole("button", { name: "parent" });
    fireEvent.click(parentRow);
    expect(parentRow.getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps a change and its refusal under Now after resizing from Before", async () => {
    setPhone(390, false);
    const rig = await openRoleChangeWindow([parent, worker]);
    await waitForSupportedAnswer(rig);
    await showNow();
    await openWorkers(1);
    const before = screen.getByRole("tab", { name: /^Before/ });
    fireEvent.mouseDown(before);
    await waitFor(() =>
      expect(before.getAttribute("aria-selected")).toBe("true"),
    );

    setPhone(1024, false);
    fireEvent.click(screen.getByRole("button", { name: "Change to… worker" }));
    fireEvent.click(
      await screen.findByRole("option", { name: "A bot of its own" }),
    );
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));

    setPhone(390, false);
    const now = screen.getByRole("tab", { name: /^Now/ });
    await waitFor(() => expect(now.getAttribute("aria-selected")).toBe("true"));
    expect(within(panelOf(now)).getByText("Changing")).toBeTruthy();

    rig.host.respondNext({
      kind: "change",
      epicId: rig.epicId,
      mark: "role-change-mark",
      maxChats: 200,
      stopped: null,
      chats: [
        {
          chatId: "worker",
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
    });
    expect(
      await within(panelOf(now)).findByText("Couldn't change: it is busy", {
        exact: true,
      }),
    ).toBeTruthy();
    within(panelOf(now)).getByRole("button", { name: "Try again: worker" });
  });

  it("keeps Before selected when a wide Now row is lit and the phone narrows", async () => {
    setPhone(390, false);
    const rig = await openRoleChangeWindow([parent, worker]);
    await waitForSupportedAnswer(rig);
    await showNow();
    await openWorkers(1);
    const before = screen.getByRole("tab", { name: /^Before/ });
    fireEvent.mouseDown(before);
    await waitFor(() =>
      expect(before.getAttribute("aria-selected")).toBe("true"),
    );

    setPhone(1024, false);
    const workerRow = screen.getAllByRole("button", { name: "worker" }).at(-1);
    if (workerRow === undefined)
      throw new Error("wide worker row was not found");
    fireEvent.click(workerRow);
    expect(workerRow.getAttribute("aria-pressed")).toBe("true");

    setPhone(390, false);
    const beforeAgain = screen.getByRole("tab", { name: /^Before/ });
    expect(beforeAgain.getAttribute("aria-selected")).toBe("true");
  });

  it("shows an offline refusal under Now after pressing its wide row from Before", async () => {
    setPhone(390, false);
    const rig = await openRoleChangeWindow([parent, worker]);
    await waitForSupportedAnswer(rig);
    await showNow();
    await openWorkers(1);
    const before = screen.getByRole("tab", { name: /^Before/ });
    fireEvent.mouseDown(before);
    await waitFor(() =>
      expect(before.getAttribute("aria-selected")).toBe("true"),
    );

    setPhone(1024, false);
    act(() => rig.turnComputerOff());
    fireEvent.click(screen.getByRole("button", { name: "Change to… worker" }));
    expect(rig.host.asked).toHaveLength(0);

    setPhone(390, false);
    const now = screen.getByRole("tab", { name: /^Now/ });
    await waitFor(() => expect(now.getAttribute("aria-selected")).toBe("true"));
    await within(panelOf(now)).findByText(
      "Couldn't change: Studio Mac is offline",
      { exact: true },
    );
  });

  it("keeps the installed choice through a height resize and closes it on a width resize", async () => {
    const oldWidth = window.innerWidth;
    const oldHeight = window.innerHeight;
    try {
      resizeWindow(390, 844);
      setPhone(390, true);
      const rig = await openRoleChangeWindow([parent, worker]);
      await waitForSupportedAnswer(rig);
      await showNow();
      await openWorkers(1);
      tapWorker();
      const sheet = await screen.findByRole("dialog", {
        name: /^Change ?worker ?to$/,
      });

      resizeWindow(390, 390);
      expect(screen.getByRole("dialog", { name: /^Change ?worker ?to$/ })).toBe(
        sheet,
      );
      resizeWindow(844, 390);
      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", { name: /^Change ?worker ?to$/ }),
        ).toBeNull(),
      );
      const row = screen
        .getAllByRole("button", { name: /^worker(?:\s|$)/ })
        .at(-1);
      if (row === undefined) throw new Error("Now worker row was not found");
      expect(row.getAttribute("aria-pressed")).toBe("true");
    } finally {
      resizeWindow(oldWidth, oldHeight);
    }
  });

  it("puts a busy refusal under the worker and retries the same place", async () => {
    setPhone(390, false);
    const rig = await openRoleChangeWindow([parent, worker]);
    await waitForSupportedAnswer(rig);
    await showNow();
    await openWorkers(1);
    tapWorker();
    fireEvent.click(
      await screen.findByRole("option", { name: "A bot of its own" }),
    );
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext({
      kind: "change",
      epicId: rig.epicId,
      mark: "role-change-mark",
      maxChats: 200,
      stopped: null,
      chats: [
        {
          chatId: "worker",
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
    });
    expect(
      await screen.findByText("Couldn't change: it is busy", { exact: true }),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again: worker" }));
    await waitFor(() => expect(rig.host.asked).toHaveLength(2));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    expect(rig.host.asked[1]).toMatchObject({ place: { kind: "bot" } });
    rig.host.setListChats([parent, asBot(worker)]);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    expect(await findSentence("worker is a bot now")).not.toBeNull();
  });
});
