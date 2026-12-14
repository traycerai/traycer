// Install the desktop bridge before loading the fixture's stores.
import {
  SANDBOX_HOST,
  SANDBOX_ID,
  answerHost,
  createChatCalls,
  deferred,
  main,
  mocks,
  mount,
  pendingSendSurfaceKey,
  publishAccountBinding,
  readStagedSandbox,
  recoveryDraftIdOf,
  reloadFromMain,
  seedMarkedClaim,
  seedRefusedMarkedRow,
  servedPending,
  servedStage,
  syncCount,
  untilBoundaryPassed,
  usePendingSandboxSendStore,
  useStagedSandboxStore,
} from "./marked-pending-send-harness";
import {
  CODEX_DOWNLOADING,
  answerSandboxRows,
  listAnswers,
} from "./pending-sandbox-send-fixture";
import { expect, it, onTestFinished, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { appliedSettings } from "@/lib/sandboxes/__tests__/applied-settings";
import * as runner from "@/lib/sandboxes/staged-sandbox-run";
import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import type { SandboxVerbOutcome } from "@/hooks/sandboxes/use-sandbox-verb-mutation";

it("returns a marked Stop during Applying once when a fresh read proves rest after reload", async () => {
  const row = await seedRefusedMarkedRow();
  const surface = pendingSendSurfaceKey(row.id);
  answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
  await act(async () => {
    useStagedSandboxStore.getState().report(surface, {
      step: "applying",
      failure: { kind: "settings", code: "SBX-0520" },
    });
    await usePendingSandboxSendStore.persist.rehydrate();
    await useStagedSandboxStore.persist.rehydrate();
  });
  expect(readStagedSandbox(surface)?.step).toBe("applying");
  const stop = await screen.findByTestId("sandbox-setup-stop");
  await untilBoundaryPassed(row);
  const answer = deferred<SandboxVerbOutcome>();
  mocks.verbAnswer = answer.promise;
  fireEvent.click(stop);
  await waitFor(() => {
    expect(mocks.stopSandbox).toHaveBeenCalledWith("stop");
  });
  const intent = servedPending(row);
  expect(intent?.stopStage).toMatchObject({ step: "applying" });
  const boundary = intent?.stopRequestedAt;
  if (typeof boundary !== "number") throw new Error("Missing Stop boundary");

  await reloadFromMain();
  const restored = usePendingSandboxSendStore.getState().sends[row.id];
  expect(restored.stopStage).toEqual(intent?.stopStage);
  const resting = sandboxSummaryFixture({
    id: SANDBOX_ID,
    hostId: SANDBOX_HOST,
    state: "stopped",
  });
  mocks.listSandboxes.mockResolvedValue(listAnswers([resting]));
  mount();
  mocks.listReadSentAt = boundary + 1;
  answerSandboxRows([resting], mocks.listReadAt + 1);
  await waitFor(() => {
    expect(main.drafts.get(recoveryDraftIdOf(row.id))?.text).toBe(
      "fix the login bug",
    );
  });
  await act(async () => {
    answer.resolve({ kind: "settled", state: "stopped" });
    await answer.promise;
  });
  expect(main.commits).toBe(1);
  expect(syncCount("stop-driver")).toBe(1);
  expect(main.raw(row.pendingKey)).toBe("null");
  expect(createChatCalls()).toHaveLength(1);
});

it("shows a marked New as Applying only after a live settings reply confirms its saved step", async () => {
  publishAccountBinding();
  const row = await seedMarkedClaim("sending", false);
  const surface = pendingSendSurfaceKey(row.id);
  const saved = JSON.stringify({
    ...servedStage(row),
    phase: "creating",
    step: "applying",
  });
  main.setRaw(row.stageKey, saved);
  main.setRaw(
    row.pendingKey,
    JSON.stringify({
      ...servedPending(row),
      dispatch: null,
      createdSandbox: { sandboxId: SANDBOX_ID, rowSeen: true },
    }),
  );
  await reloadFromMain();

  // Run the resumed stage through its real polling loop, holding only the
  // settings read so the stored and live reports have the very same step.
  const answer = deferred<EnvironmentStatusResponseV11>();
  const readSettings = vi.fn(() => answer.promise);
  const run = runner.runStagedSandbox;
  const spy = vi
    .spyOn(runner, "runStagedSandbox")
    .mockImplementation((key, fresh, request, deps) =>
      run(key, fresh, request, { ...deps, readSettings }),
    );
  onTestFinished(() => {
    spy.mockRestore();
  });
  mocks.listSandboxes.mockResolvedValue(listAnswers(mocks.sandboxes));
  answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
  mount();
  await waitFor(() => {
    expect(readSettings).toHaveBeenCalledWith(SANDBOX_HOST);
  });

  const heading = screen.getByTestId("sandbox-setup-line-toggle");
  expect(heading.textContent).toContain("Waiting for the sandbox…");
  fireEvent.click(heading);
  expect(screen.getByTestId("sandbox-setup-step-woken").textContent).toContain(
    "Waiting for the sandbox…",
  );
  expect(screen.queryByTestId("sandbox-setup-step-applying")).toBeNull();
  expect(readStagedSandbox(surface)?.step).toBe("applying");
  expect(main.raw(row.stageKey)).toBe(saved);

  await act(async () => {
    answer.resolve({
      ...appliedSettings,
      setup: { stage: "applying", state: "running" },
    });
    await answer.promise;
  });
  const step = await screen.findByTestId("sandbox-setup-step-applying");
  expect(step.textContent).toContain("Applying");
  expect(screen.getByTestId("sandbox-setup-line-toggle").textContent).toContain(
    "Applying settings…",
  );
  expect(main.raw(row.stageKey)).toBe(saved);
  expect(mocks.createSandbox).not.toHaveBeenCalled();
});
