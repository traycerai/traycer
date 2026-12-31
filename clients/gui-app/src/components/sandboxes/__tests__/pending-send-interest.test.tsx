import {
  SURFACE,
  SANDBOX_HOST,
  SANDBOX_ID,
  SEEDED,
  answerSandboxRows,
  mocks,
  RUNNER_HOST,
  notifyAnswerListeners,
  sandboxListState,
  seed,
} from "./pending-sandbox-send-fixture";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useHostBinding } from "@/lib/host";
import { waitingSends } from "@/lib/host/send-interest";
import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import { readStagedSandbox } from "@/stores/composer/staged-sandbox-store";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { PendingSandboxSendsDriver } from "../pending-sandbox-sends";
import { ringHoldsFor } from "@/hooks/host/use-cloud-recovery-ring";
import * as remote from "@traycer-clients/shared/host-transport/remote/index";

async function mountWaitingSend() {
  const { result } = renderHook(useHostBinding);
  const directory = result.current?.directory;
  if (!directory) throw new Error("missing directory");
  const refresh = vi.spyOn(directory, "refresh").mockResolvedValue([]);
  onTestFinished(() => refresh.mockRestore());
  mocks.findById.mockReturnValue(null);
  const waiting = sandboxSummaryFixture({
    id: SANDBOX_ID,
    hostId: SANDBOX_HOST,
    state: "creating",
    phase: "attaching",
  });
  seed({ ...SEEDED, phase: "creating" });
  const pending = Promise.withResolvers<void>();
  onTestFinished(() => pending.resolve());
  mocks.getSandbox.mockImplementation(async () => {
    await pending.promise;
    return { kind: "ok", sandbox: waiting };
  });
  mocks.listSandboxes.mockResolvedValue({
    kind: "ok",
    response: { sandboxes: [waiting] },
  });
  const answer = () => {
    sandboxListState.failed = false;
    act(() => answerSandboxRows([waiting], Date.now() + 60_000));
  };
  const fail = () => {
    sandboxListState.failed = true;
    notifyAnswerListeners();
  };
  const wanted = () => {
    const hosts = new Set<string>();
    waitingSends(directory).addWanted("user-1", hosts, new Set());
    return hosts.has(SANDBOX_HOST);
  };
  answer();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <RunnerHostContext.Provider value={RUNNER_HOST}>
      <QueryClientProvider client={client}>
        <PendingSandboxSendsDriver />
      </QueryClientProvider>
    </RunnerHostContext.Provider>,
  );
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(wanted()).toBe(true);
  expect(refresh).toHaveBeenCalledOnce();
  await refresh.mock.results[0]?.value;
  return { client, waiting, refresh, wanted, answer, fail };
}

it("keeps the spent read and deadline when a waiting send loses and regains its row", async () => {
  const { refresh, wanted, answer, fail } = await mountWaitingSend();
  act(() => {
    vi.advanceTimersByTime(60_000);
  });
  fail();
  expect(wanted()).toBe(false);
  answer();
  fail();
  answer();
  expect(wanted()).toBe(true);
  expect(refresh).toHaveBeenCalledOnce();
  act(() => {
    vi.advanceTimersByTime(300_000);
  });
  expect(wanted()).toBe(false);
  fail();
  answer();
  expect(wanted()).toBe(false);
  expect(refresh).toHaveBeenCalledOnce();
});

it("drops demand on a freeze and leaves the credits decision to the send after thaw", async () => {
  const { waiting, refresh, wanted } = await mountWaitingSend();
  act(() =>
    answerSandboxRows([{ ...waiting, frozen: true }], Date.now() + 60_001),
  );
  expect(wanted()).toBe(false);
  expect(readStagedSandbox(SURFACE)?.failure?.kind).toBe("credits");
  act(() => answerSandboxRows([waiting], Date.now() + 60_002));
  expect(readStagedSandbox(SURFACE)?.failure?.kind).toBe("credits");
  expect(wanted()).toBe(false);
  expect(refresh).toHaveBeenCalledOnce();
});

it("keeps the established doorbell when Awake is stale without demanding another dial", async () => {
  const session = vi
    .spyOn(remote, "hasReadyRemoteSession")
    .mockImplementation((id) => id === SANDBOX_HOST);
  onTestFinished(() => session.mockRestore());
  const { client, waiting, wanted, fail } = await mountWaitingSend();
  const holds = ringHoldsFor(client);
  expect(holds.getSnapshot()).toContain(SANDBOX_HOST);
  const change = vi.fn();
  onTestFinished(holds.subscribe(change));
  act(() =>
    answerSandboxRows(
      [
        {
          ...waiting,
          state: "awake",
          phase: "attaching",
          guestConfigured: true,
        },
      ],
      Date.now() + 60_001,
    ),
  );
  fail();
  expect(wanted()).toBe(false);
  expect(holds.getSnapshot()).toContain(SANDBOX_HOST);
  expect(change).not.toHaveBeenCalled();
});

it("listens during a waking handoff after the staged runner has left", async () => {
  const session = vi
    .spyOn(remote, "hasReadyRemoteSession")
    .mockImplementation((id) => id === SANDBOX_HOST);
  onTestFinished(() => session.mockRestore());
  const waking = sandboxSummaryFixture({
    id: SANDBOX_ID,
    hostId: SANDBOX_HOST,
    state: "resuming",
    wakeOperationId: "operation",
    phase: null,
  });
  seed({ ...SEEDED, phase: "handoff" });
  mocks.listSandboxes.mockResolvedValue({
    kind: "ok",
    response: { sandboxes: [waking] },
  });
  mocks.getSandbox.mockResolvedValue({ kind: "ok", sandbox: waking });
  answerSandboxRows([waking], Date.now() + 60_000);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const mounted = render(
    <RunnerHostContext.Provider value={RUNNER_HOST}>
      <QueryClientProvider client={client}>
        <PendingSandboxSendsDriver />
      </QueryClientProvider>
    </RunnerHostContext.Provider>,
  );
  const rings = ringHoldsFor(client);
  await waitFor(() => expect(rings.getSnapshot()).toContain(SANDBOX_HOST));
  const before = mocks.getSandbox.mock.calls.length;
  const lists = mocks.listSandboxes.mock.calls.length;
  act(() => {
    rings.ring(SANDBOX_HOST);
    rings.ring(SANDBOX_HOST);
  });
  await waitFor(() =>
    expect(mocks.getSandbox).toHaveBeenCalledTimes(before + 1),
  );
  expect(mocks.getSandbox).toHaveBeenLastCalledWith(SANDBOX_ID);
  expect(mocks.listSandboxes).toHaveBeenCalledTimes(lists);
  mounted.unmount();
  expect(rings.getSnapshot()).toEqual([]);
});

it("drops the connected listener and dial demand while the window is hidden", async () => {
  const session = vi
    .spyOn(remote, "hasReadyRemoteSession")
    .mockReturnValue(true);
  onTestFinished(() => session.mockRestore());
  const { client, wanted } = await mountWaitingSend();
  const holds = ringHoldsFor(client);
  expect(holds.getSnapshot()).toContain(SANDBOX_HOST);
  onTestFinished(() => setDesktopWindowOnScreen(true));
  act(() => setDesktopWindowOnScreen(false));
  expect.soft(holds.getSnapshot()).not.toContain(SANDBOX_HOST);
  expect(wanted()).toBe(false);
  act(() => setDesktopWindowOnScreen(true));
  expect(holds.getSnapshot()).toContain(SANDBOX_HOST);
  expect(wanted()).toBe(true);
});
