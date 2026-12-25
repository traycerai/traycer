import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { recordNegotiatedStreamMethodVersions } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTaskBotOrder } from "../organization/bot-orders";
import { fakeComputer } from "./support";

// The stores read `localStorage` as they load.
await vi.hoisted(() => import("./support"));
vi.mock("react-native", async () => (await import("./support")).reactNative);

beforeEach(() => vi.useFakeTimers({ now: 1_000 }));
afterEach(() => vi.useRealTimers());

const OLD = ["t:one", "t:two"];
const NEW = ["t:two", "t:one"];

function view(version: string, entries: string[]): OrganizationView {
  return {
    catalog: [],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels: {},
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures: [],
    botOrders: [{ taskId: "task", version, entries }],
  };
}

async function order() {
  const computer = fakeComputer();
  const minor = (value: number) => ({ major: 1, minor: value });
  recordNegotiatedHostManifest(computer.hostId, {
    "organization.read": minor(2),
    "organization.refresh": minor(2),
    "organization.command": minor(1),
  });
  recordNegotiatedStreamMethodVersions(
    computer.hostId,
    new Map([["organization.subscribe", minor(2)]]),
  );
  let served = view("1", OLD);
  computer.answer("organization.refresh", () => served);
  const settle: { take(): void; refuse(message: string): void } = {
    take: () => undefined,
    refuse: () => undefined,
  };
  computer.answer(
    "organization.command",
    () =>
      new Promise((resolve, reject) => {
        settle.take = () => {
          served = view("2", NEW);
          resolve({ commandId: "command", disposition: "durably-accepted" });
        };
        settle.refuse = (message) => reject(new Error(message));
      }),
  );
  const plane = createTaskBotOrder(computer.computer, "task");
  plane.subscribe(() => undefined);
  await vi.advanceTimersByTimeAsync(10);
  const shown = plane.get().editable;
  if (shown === null) throw new Error("The order can be dragged.");
  return {
    ...computer,
    plane,
    shown,
    settle,
    stream() {
      for (const session of computer.open("organization.subscribe"))
        session.emit(
          { kind: "snapshot", hasBinaryPayload: false, view: served },
          null,
        );
    },
  };
}

describe("a task's bot order", () => {
  it("shows the dropped order while it is being saved", async () => {
    const { plane, shown, asked } = await order();
    void plane.save(shown, NEW);
    expect(plane.get()).toEqual({ entries: NEW, editable: null });
    await expect(plane.save(shown, OLD)).rejects.toThrow(
      "The last order is still being saved.",
    );
    expect(asked("organization.command")).toHaveLength(1);
  });

  it("keeps it once saved and served", async () => {
    const { plane, shown, settle, stream } = await order();
    const saved = plane.save(shown, NEW);
    settle.take();
    await saved;
    stream();
    expect(plane.get().entries).toEqual(NEW);
    expect(plane.get().editable).toMatchObject({ version: "2", entries: NEW });
  });

  it("puts the old order back when refused", async () => {
    const { plane, shown, settle } = await order();
    const saved = plane.save(shown, NEW);
    settle.refuse("Not allowed.");
    await expect(saved).rejects.toThrow("Not allowed.");
    expect(plane.get().entries).toEqual(OLD);
    expect(plane.get().editable).toMatchObject({ version: "1", entries: OLD });
  });
});
