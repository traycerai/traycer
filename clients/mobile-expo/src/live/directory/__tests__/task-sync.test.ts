import { NO_CLOUD_SYNC_DURABILITY } from "@traycer-clients/shared/epic/epic-status";
import type { EpicArtifactSync } from "@traycer/protocol/host/epic/status-subscribe";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openTask, type TaskLive } from "../task";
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

const STATUS = "epic.status.subscribe";
const refused = { id: "r1", name: "Plan", commentText: null };

let made: FakeComputer;
beforeEach(() => {
  made = fakeComputer();
});

function follow() {
  const task = openTask(made.computer, "task");
  const seen: TaskLive[] = [];
  const stop = task.subscribe(() => seen.push(task.get()));
  return { task, seen, stop, sync: () => task.get().sync };
}

const lane = () => made.open(STATUS)[0];

function say(frame: { readonly kind: string; [field: string]: unknown }): void {
  lane().emit({ ...frame, hasBinaryPayload: false }, null);
}

function snapshot(more: object): void {
  say({
    kind: "snapshot",
    authorityEpoch: "e1",
    securityEpoch: 1,
    permissionRole: "owner",
    cloudSyncStatus: "connected",
    dirty: false,
    migration: null,
    deletion: { state: "none" },
    ...more,
  });
}

function cloud(status: string, more: object): void {
  say({ kind: "cloudSyncStatus", authorityEpoch: "e1", status, ...more });
}

const rooms = (state: EpicArtifactSync["rooms"], waiting: number) => ({
  artifactSync: { rooms: state, waitingNewArtifacts: waiting },
});

describe("a task's sync", () => {
  it("says nothing before the computer does", () => {
    const { task, sync } = follow();
    expect(sync()).toEqual({
      connection: "connecting",
      connectedOnce: false,
      cloud: null,
      dirty: null,
      refusedChanges: [],
    });
    expect(task.get().artifactSync).toBeNull();
  });

  it("holds each frame whole, so a field it leaves out is unknown", () => {
    const { sync } = follow();
    lane().emitStatus("open");
    snapshot({
      dirty: true,
      liveUpdatesDelayed: true,
      ...rooms("retrying", 1),
    });
    cloud("reconnecting", {});

    expect(sync()).toMatchObject({
      connection: "open",
      connectedOnce: true,
      cloud: { status: "reconnecting", durability: NO_CLOUD_SYNC_DURABILITY },
      dirty: true,
    });
  });

  it("takes whether anything is unsaved only from a computer that knows", () => {
    const { sync } = follow();
    lane().emitStatus("open");
    snapshot({ dirty: null });
    expect(sync().dirty).toBeNull();
    say({ kind: "dirtyChanged", authorityEpoch: "e1", dirty: true });
    expect(sync().dirty).toBe(true);
    snapshot({ dirty: null });
    expect(sync().dirty).toBe(true);
  });

  it("forgets what the last connection said, but not a refused change", () => {
    const { task, sync } = follow();
    lane().emitStatus("open");
    snapshot({ refusedChanges: [refused], ...rooms("stopped", 0) });
    expect(task.get().artifactSync).toMatchObject({ rooms: "stopped" });

    lane().emitStatus("reconnecting");
    lane().emitStatus("open");
    expect(sync()).toEqual({
      connection: "open",
      connectedOnce: true,
      cloud: null,
      dirty: null,
      refusedChanges: [refused],
    });
    expect(task.get().artifactSync).toBeNull();

    snapshot({});
    expect(sync().refusedChanges).toEqual([]);
  });

  it("keeps what was said through a connection the computer held", () => {
    const { sync } = follow();
    lane().emitStatus("open");
    snapshot({ dirty: true });
    const { cloud: said } = sync();
    lane().emitContinuityStatus("reconnecting", "held");
    lane().emitContinuityStatus("open", "continued");
    expect(sync()).toMatchObject({ connection: "open", dirty: true });
    expect(sync().cloud).toBe(said);
  });

  it("starts over for the next reader", () => {
    const { task, sync, stop } = follow();
    lane().emitStatus("open");
    snapshot({});
    stop();
    const again = task.subscribe(() => undefined);
    expect(sync()).toMatchObject({
      connection: "connecting",
      connectedOnce: true,
      cloud: null,
      dirty: null,
    });
    again();
  });

  it("draws nothing again for a frame that changes nothing", () => {
    const { task, seen } = follow();
    lane().emitStatus("open");
    snapshot({ refusedChanges: [refused], ...rooms("retrying", 2) });
    const { sync, artifactSync } = task.get();
    expect(artifactSync).toMatchObject({ waitingNewArtifacts: 2 });
    const drawn = seen.length;
    cloud("connected", {
      refusedChanges: [{ ...refused }],
      ...rooms("retrying", 2),
    });

    expect(seen).toHaveLength(drawn);
    expect(task.get().sync).toBe(sync);
    expect(task.get().artifactSync).toBe(artifactSync);
  });

  it("tells a stopped artifact apart from a lost cloud", () => {
    const { task } = follow();
    lane().emitStatus("open");
    snapshot(rooms("stopped", 1));
    expect(task.get().artifactSync).toEqual({
      rooms: "stopped",
      waitingNewArtifacts: 1,
      pillState: "hostPending",
    });
    cloud("reconnecting", rooms("stopped", 1));
    expect(task.get().artifactSync?.pillState).toBe("reconnecting");
  });
});
