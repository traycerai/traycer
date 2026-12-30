import {
  SURFACE,
  SANDBOX_HOST,
  SANDBOX_ID,
  SEEDED,
  answerSandboxRows,
  mocks,
  mountWithoutTask,
  notifyAnswerListeners,
  sandboxListState,
  seed,
} from "./pending-sandbox-send-fixture";
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useHostBinding } from "@/lib/host";
import { waitingSends } from "@/lib/host/send-interest";
import { readStagedSandbox } from "@/stores/composer/staged-sandbox-store";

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
  mountWithoutTask();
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
