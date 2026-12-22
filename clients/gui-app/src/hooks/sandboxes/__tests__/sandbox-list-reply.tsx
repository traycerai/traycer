import { Profiler, type ReactNode } from "react";
import { act, waitFor } from "@testing-library/react";
import { defaultScheduler, notifyManager } from "@tanstack/react-query";
import { expect, onTestFinished, vi } from "vitest";
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  sandboxListReadSequence,
  useSandboxList,
} from "../use-sandbox-list-query";
import type { FakeSandboxBinding } from "./sandbox-binding-fixture";

function notificationsDelivered(): Promise<void> {
  return new Promise((resolve) => notifyManager.schedule(resolve));
}

/** Refetch from a separate raw observer so its evidence cannot wake the measured subtree. */
export function sandboxReplyProbe(
  listSandboxes: FakeSandboxBinding["auth"]["listSandboxes"],
  rows: readonly SandboxSummary[],
) {
  // The real chat list uses a fake clock, so deliver query batches via microtasks.
  notifyManager.setScheduler(queueMicrotask);
  onTestFinished(() => notifyManager.setScheduler(defaultScheduler));
  const first = { sandboxes: rows };
  listSandboxes.mockResolvedValue({ kind: "ok", response: first });
  const raw = vi.fn<(answer: SandboxListResponse | null | undefined) => void>();
  const refresh = vi.fn<(refetch: () => Promise<unknown>) => void>();
  const commits = vi.fn();
  function RawList() {
    const { data, refetch } = useSandboxList();
    raw(data);
    refresh(refetch);
    return null;
  }

  function measure(children: ReactNode) {
    return (
      <>
        <Profiler id="surface" onRender={commits}>
          {children}
        </Profiler>
        <RawList />
      </>
    );
  }

  async function equalReply() {
    await waitFor(() => expect(raw.mock.lastCall?.[0]).toBe(first));
    await act(notificationsDelivered);
    const sequence = sandboxListReadSequence(first);
    const refetch = refresh.mock.lastCall?.[0];
    if (sequence === null || !refetch)
      throw new Error("Missing first list read");
    const held = Promise.withResolvers<SandboxListFetchResult>();
    listSandboxes.mockReturnValueOnce(held.promise);
    const before = listSandboxes.mock.calls.length;
    commits.mockClear();
    raw.mockClear();
    let done: Promise<unknown> | undefined;
    await act(async () => {
      done = refetch();
      await notificationsDelivered();
    });
    expect(listSandboxes).toHaveBeenCalledTimes(before + 1);
    const start = commits.mock.calls.length;
    const response = structuredClone(first);
    await act(async () => {
      held.resolve({ kind: "ok", response });
      await done;
      await notificationsDelivered();
    });
    expect(raw).toHaveBeenCalledTimes(1);
    expect(raw.mock.lastCall?.[0]).toBe(response);
    expect(sandboxListReadSequence(response)).toBeGreaterThan(sequence);
    const result = commits.mock.calls.length - start;
    await act(notificationsDelivered);
    const followUp = commits.mock.calls.length - start - result;
    expect({ start, result, followUp }).toEqual({
      start: 0,
      result: 0,
      followUp: 0,
    });
  }

  async function changeRows(sandboxes: readonly SandboxSummary[]) {
    const refetch = refresh.mock.lastCall?.[0];
    if (!refetch) throw new Error("Missing list observer");
    listSandboxes.mockResolvedValue({ kind: "ok", response: { sandboxes } });
    await act(async () => {
      await refetch();
      await notificationsDelivered();
    });
  }

  return { measure, equalReply, changeRows };
}
