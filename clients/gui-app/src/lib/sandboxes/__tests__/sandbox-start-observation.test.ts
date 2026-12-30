import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { appLogger, sanitizeLogValue } from "@/lib/logger";
import { beginDialTiming, dialDemanded } from "@traycer/protocol/host-transport/remote/connection-timing";
import { finishSandboxDelivery, markSandboxDelivery } from "@/lib/sandboxes/sandbox-delivery-timing";
import { directoryAnswer, noteDirectoryPins, noteMappedDirectory } from "@/lib/host/directory-timing";
import { expect, it, onTestFinished, vi } from "vitest";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import * as setup from "@/hooks/sandboxes/use-sandbox-setup-held";
import { SandboxStartObservation } from "@/lib/sandboxes/sandbox-start-observation";
import { sandboxHostEntry } from "./sandbox-host-directory-fixture";
import { listingDirectory } from "./sandbox-listing-fixture";
import {
  harness,
  NEW_HOST_ID,
  row,
  SANDBOX_ID,
} from "./staged-sandbox-run-harness";

const READY = row({ state: "awake", guestConfigured: true, phase: "ready" });

/** Publishes one list answer to the setup guards, as a read does. */
function publish(summary: SandboxSummary): void {
  setup.recordSetupRead([summary], setup.nextListRead());
}

/** A newer ready report of the same sandbox. */
function readyAgain(step: number): SandboxSummary {
  return { ...READY, lastTransitionAt: READY.lastTransitionAt + step };
}

it("keeps the first matching stamp and times only the one still standing", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
    setup.resetSandboxSetupOwner();
  });
  // No endpoint throughout: a stamp is timed whether or not one is listed.
  const base = harness({ entries: [null] }, true, 0);
  onTestFinished(() => base.directory.dispose());
  const observation = new SandboxStartObservation();
  onTestFinished(() => observation.finish());

  vi.setSystemTime(900);
  publish(READY);
  const preExisting = setup.setupFor(NEW_HOST_ID)?.stamp;
  expect(preExisting).toBeDefined();

  vi.setSystemTime(1_000);
  observation.begin(base.deps, NEW_HOST_ID, SANDBOX_ID);
  expect(observation.data).toMatchObject({
    firstStampMs: 0,
    stampMs: 0,
    invalidated: 0,
  });

  vi.setSystemTime(1_010);
  publish(readyAgain(1));
  expect(setup.setupFor(NEW_HOST_ID)?.stamp).not.toBe(preExisting);
  expect(observation.data).toMatchObject({
    firstStampMs: 0,
    stampMs: 10,
    invalidated: 1,
  });

  vi.setSystemTime(1_020);
  publish(row({ state: "awake", guestConfigured: null, phase: "attaching" }));
  expect(observation.data).not.toHaveProperty("stampMs");
  expect(observation.data).toMatchObject({ firstStampMs: 0, invalidated: 2 });

  vi.setSystemTime(1_030);
  publish(readyAgain(2));
  expect(base.deps.directory.findById(NEW_HOST_ID)).toBeNull();
  expect(observation.data).toMatchObject({
    firstStampMs: 0,
    stampMs: 30,
    invalidated: 2,
  });

  // Another sandbox's report on this host is no stamp for this start.
  vi.setSystemTime(1_040);
  publish({ ...readyAgain(3), id: "sbx_other" });
  expect(observation.data).not.toHaveProperty("stampMs");
  expect(observation.data).toMatchObject({ firstStampMs: 0, invalidated: 3 });

  observation.finish();
  const finished = { ...observation.data };
  vi.setSystemTime(1_050);
  publish(readyAgain(4));
  expect(setup.setupFor(NEW_HOST_ID)?.report?.id).toBe(SANDBOX_ID);
  expect(observation.data).toEqual(finished);
});

it("times an entry the directory can already dial at the start itself", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(1_000);
  onTestFinished(() => {
    vi.useRealTimers();
    setup.resetSandboxSetupOwner();
  });
  const { directory } = listingDirectory(() =>
    sandboxHostEntry(NEW_HOST_ID, null),
  );
  await directory.start();
  const base = harness({}, true, 0);
  onTestFinished(() => base.directory.dispose());
  const observation = new SandboxStartObservation();
  onTestFinished(() => observation.finish());

  observation.begin({ ...base.deps, directory }, NEW_HOST_ID, SANDBOX_ID);

  expect(observation.data).toMatchObject({ entryMs: 0, dialableMs: 0 });
  expect(observation.data).not.toHaveProperty("rejection");
  expect(observation.data).not.toHaveProperty("firstStampMs");
});

it("keeps the wire observer past handoff and emits only timings once the attempt ends", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(1000);
  const base = harness({}, true, 0);
  const info = vi.spyOn(appLogger, "info").mockImplementation(() => undefined);
  const observation = new SandboxStartObservation();
  onTestFinished(() => {
    observation.finish();
    info.mockRestore();
    base.directory.dispose();
    vi.useRealTimers();
  });
  const id = "private-id";
  observation.request(id);
  observation.begin(base.deps, NEW_HOST_ID, SANDBOX_ID);
  finishSandboxDelivery(id, "withdrawn");
  observation.configured(base.directory);
  const response = { hosts: [] };
  const entries: never[] = [];
  noteDirectoryPins(response, { offered: [], kept: [], blocked: [{ hostId: NEW_HOST_ID }] }, 1002);
  noteMappedDirectory(response, entries);
  vi.setSystemTime(1003);
  directoryAnswer(base.directory, { read: 1, started: 1001 }, { kind: "hosts", entries }, true);
  directoryAnswer(base.directory, { read: 2, started: 1003 }, { kind: "hosts", entries: [] }, false);
  dialDemanded(NEW_HOST_ID, "host-stream", null);
  const trace = beginDialTiming(NEW_HOST_ID, "fresh", undefined);
  trace?.end("accepted");
  observation.handoff();
  observation.settle("superseded");
  vi.setSystemTime(1010);
  markSandboxDelivery(id, "hint1");
  vi.setSystemTime(1020);
  trace?.written("providers.list", { waitingProfileId: "private-profile" });
  finishSandboxDelivery(id, "delivered");
  expect(info).not.toHaveBeenCalled();
  await vi.runOnlyPendingTimersAsync();
  expect(info).toHaveBeenCalledWith("[awake-session] start",
    expect.objectContaining({ outcome: "delivered", demandMs: 3, caller: "host-stream" }));
  const start = info.mock.calls.find(([line]) => line === "[awake-session] start");
  expect(sanitizeLogValue(start?.[1], 0)).toMatchObject({
    listingInFlightAtConfig: false,
    outcome: "delivered",
  });
  expect(info).toHaveBeenCalledWith("[awake-session] directory",
    expect.objectContaining({ read: 1, receiptMs: 2, answerMs: 3, status: "keys-rejected", discarded: true }));
  expect(info).toHaveBeenCalledWith("[awake-session] directory",
    expect.objectContaining({ read: 2, status: "missing", discarded: false }));
  expect(info).toHaveBeenCalledWith("[awake-session] built", expect.objectContaining({ builtMs: 10 }));
  expect(info).toHaveBeenCalledWith("[awake-session] hint", expect.objectContaining({ wireMs: 20, dial: 1 }));
  expect(JSON.stringify(info.mock.calls)).not.toContain("private-");
  expect(JSON.stringify(info.mock.calls)).not.toContain(NEW_HOST_ID);
});

it("reports the superseded attempt separately and samples a listing already in flight", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const reply = Promise.withResolvers<RemoteHostDirectoryEntry>();
  const { directory } = listingDirectory(() => reply.promise);
  const base = harness({}, true, 0);
  const info = vi.spyOn(appLogger, "info").mockImplementation(() => undefined);
  const first = new SandboxStartObservation();
  const second = new SandboxStartObservation();
  onTestFinished(() => {
    first.finish();
    second.finish();
    directory.dispose();
    base.directory.dispose();
    info.mockRestore();
    vi.useRealTimers();
  });
  first.request("same-pending");
  first.begin({ ...base.deps, directory }, NEW_HOST_ID, SANDBOX_ID);
  await directory.startSeeded();
  const listing = directory.refresh();
  first.configured(directory);
  second.request("same-pending");
  first.settle("failed");
  second.settle("unavailable");
  reply.resolve(sandboxHostEntry(NEW_HOST_ID, null));
  await listing;
  await vi.runOnlyPendingTimersAsync();
  const starts = info.mock.calls.filter(([message]) => message === "[awake-session] start");
  expect(starts.map(([, fields]) => fields.outcome)).toEqual(["superseded", "unavailable"]);
  expect(starts[0][1].listingInFlightAtConfig).toBe(true);
  expect(starts[0][1].attempt).not.toBe(starts[1][1].attempt);
});
