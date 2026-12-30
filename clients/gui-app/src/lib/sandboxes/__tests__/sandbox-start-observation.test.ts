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
