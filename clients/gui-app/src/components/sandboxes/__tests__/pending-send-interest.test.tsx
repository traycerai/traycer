import {
  SURFACE,
  SEND_ID,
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
import { PendingSandboxSendsDriver } from "../pending-sandbox-sends-driver";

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
  return { waiting, refresh, wanted, answer, fail };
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

it("drops dial demand while the window is hidden", async () => {
  const { wanted } = await mountWaitingSend();
  onTestFinished(() => setDesktopWindowOnScreen(true));
  act(() => setDesktopWindowOnScreen(false));
  expect(wanted()).toBe(false);
  act(() => setDesktopWindowOnScreen(true));
  expect(wanted()).toBe(true);
});

it("identifies which waiting Send wants the computer", async () => {
  const { result } = renderHook(useHostBinding);
  const directory = result.current?.directory;
  if (!directory) throw new Error("missing directory");
  const held = vi.spyOn(waitingSends(directory), "hold");
  onTestFinished(() => held.mockRestore());
  await mountWaitingSend();
  expect(held).toHaveBeenCalledWith(
    directory,
    expect.objectContaining({
      sendId: SEND_ID,
      hostId: SANDBOX_HOST,
      userId: "user-1",
    }),
  );
});
