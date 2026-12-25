import { beforeEach, describe, expect, it, vi } from "vitest";
import { openTask } from "../task";
import { fakeComputer, type FakeComputer } from "./support";

// The stores read `localStorage` as they load.
await vi.hoisted(() => import("./support"));
vi.mock("react-native", async () => (await import("./support")).reactNative);
// Vitest finds no named export on the app's stub, so this loads the icons.
vi.mock(
  "lucide-react",
  () =>
    import(
      "../../../../../gui-app/node_modules/lucide-react/dist/esm/lucide-react.mjs" as string
    ),
);

let made: FakeComputer;
beforeEach(() => {
  made = fakeComputer();
});

const lanes = () => made.open("epic.status.subscribe");

function follow() {
  const task = openTask(made.computer, "task");
  task.subscribe(() => undefined);
  lanes()[0].emitStatus("open");
  return task;
}

function say(frame: { readonly kind: string; [field: string]: unknown }): void {
  lanes()[0].emit(
    { authorityEpoch: "e1", ...frame, hasBinaryPayload: false },
    null,
  );
}

function snapshot(more: object): void {
  say({
    kind: "snapshot",
    securityEpoch: 1,
    permissionRole: "owner",
    cloudSyncStatus: "connected",
    dirty: false,
    migration: null,
    deletion: { state: "none" },
    ...more,
  });
}

describe("a task the computer refuses", () => {
  it("says why, until the computer answers", () => {
    const task = follow();
    lanes()[0].emitFatalWithCode("ROOM_UNINITIALIZED", "room 7 has no head");
    expect(task.get().refusal).toMatchObject({
      code: "ROOM_UNINITIALIZED",
      message:
        "This task cannot be opened because its collaboration room was never initialized.",
    });

    task.refresh();
    expect(task.get()).toMatchObject({
      refusal: null,
      sync: { connection: "connecting" },
    });
    expect(lanes()).toHaveLength(1);
    lanes()[0].emitStatus("open");
    lanes()[0].emitFatalWithCode("FORBIDDEN", "Ask for access.");
    expect(task.get().refusal).toMatchObject({
      code: "FORBIDDEN",
      message: "Ask for access.",
    });
  });

  it("keeps an open stream when the task is read again", () => {
    const task = follow();
    snapshot({});
    const [lane] = lanes();
    task.refresh();
    expect(lanes()).toEqual([lane]);
  });
});

describe("a task that is lost", () => {
  it("names who deleted it", () => {
    const task = follow();
    snapshot({});
    say({
      kind: "epicDeleted",
      attribution: {
        deletedByDisplayName: "Sam",
        deletedByTraycerUserId: "sam",
      },
    });
    expect(task.get()).toMatchObject({ deleted: true, deletedBy: "Sam" });
  });

  it("tells access taken away from a role not known yet", () => {
    const task = follow();
    expect(task.get()).toMatchObject({ role: null, accessLost: false });
    snapshot({ permissionRole: "viewer" });
    expect(task.get()).toMatchObject({ role: "editor", accessLost: false });
    say({ kind: "permissionChanged", permissionRole: null, securityEpoch: 2 });
    expect(task.get()).toMatchObject({ role: null, accessLost: true });
    snapshot({ securityEpoch: 3 });
    expect(task.get()).toMatchObject({ role: "owner", accessLost: false });
  });
});
