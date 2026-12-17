// The harness installs the desktop bridge before the stores load: keep it first.
import {
  CODEX_READY,
  SANDBOX_HOST,
  SANDBOX_ID,
  answerHost,
  createChatCalls,
  main,
  mocks,
  mountWithPendingSandboxProbe,
  pendingSendSurfaceKey,
  readStagedSandbox,
  receiptRecordedFor,
  recoveryDraftIdOf,
  seedRefusedMarkedRow,
  seedRefusedMarkedRowWithMount,
  syncCount,
  untilBoundaryPassed,
  type MarkedRow,
} from "./marked-pending-send-harness";
import { afterEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import {
  defaultScheduler,
  notifyManager,
  QueryClient,
} from "@tanstack/react-query";
import { useSandboxDestroy } from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  labelSandboxSummary,
  useSandboxPressLabels,
} from "@/hooks/sandboxes/sandbox-press-labels";
import { sandboxStatePill } from "@/lib/sandboxes/sandbox-status-row";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import type { SandboxVerbFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";

function DestroyProbe(props: { readonly failed: (error: Error) => void }) {
  const list = useSandboxList();
  const summary = useSandboxPressLabels(
    list.data?.sandboxes ?? [],
    labelSandboxSummary,
  ).at(0);
  const destroy = useSandboxDestroy({
    id: SANDBOX_ID,
    hostId: SANDBOX_HOST,
    displayName: "sandbox",
  });
  return (
    <>
      <button onClick={() => void destroy.mutateAsync().catch(props.failed)}>
        Destroy test sandbox
      </button>
      <output data-testid="listed-sandbox-state">
        {list.data?.sandboxes[0]?.state}
      </output>
      <output data-testid="shown-sandbox-state">
        {summary === undefined ? null : sandboxStatePill(summary).word}
      </output>
    </>
  );
}

/** The row's sandbox as the next list read shows it. */
function sandboxNow(state: "suspended" | "destroyed"): void {
  mocks.sandboxes = mocks.sandboxes.map((sandbox) => ({ ...sandbox, state }));
  answerHost(SANDBOX_HOST, CODEX_READY);
}

/** Main recorded one return for `reason` and finished it into the recovery draft; nothing was sent again. */
async function givenBack(
  row: MarkedRow,
  reason: string,
  creates: number,
): Promise<unknown> {
  await waitFor(() => {
    expect(main.commits).toBe(1);
  });
  expect(main.returnReasons).toEqual([reason]);
  expect(syncCount("return-driver")).toBe(1);
  expect(main.raw(row.pendingKey)).toBe("null");
  expect(createChatCalls()).toHaveLength(creates);
  const draftId = recoveryDraftIdOf(row.id);
  const draft = main.drafts.get(draftId);
  expect(draft).toMatchObject({ draftId, text: "fix the login bug" });
  return draft?.destination;
}

describe("a marked row given back on its own, where legacy's watched return gives one back", () => {
  afterEach(() => notifyManager.setScheduler(defaultScheduler));

  it("keeps the send held when a fresh list lands during a refused Destroy", async () => {
    notifyManager.setScheduler(queueMicrotask);
    mocks.realSandboxList = true;
    mocks.listSandboxes.mockImplementation(() =>
      Promise.resolve({ kind: "ok", response: { sandboxes: mocks.sandboxes } }),
    );
    const sent = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<SandboxVerbFetchResult>();
    const failed = Promise.withResolvers<Error>();
    mocks.destroySandbox.mockImplementationOnce(() => {
      sent.resolve();
      return answer.promise;
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const row = await seedRefusedMarkedRowWithMount(() => {
      mountWithPendingSandboxProbe(
        client,
        <DestroyProbe failed={failed.resolve} />,
      );
    });

    await act(async () => {
      fireEvent.click(screen.getByText("Destroy test sandbox"));
      await sent.promise;
    });
    await untilBoundaryPassed(row);
    await act(() =>
      client.refetchQueries({ queryKey: sandboxQueryKeys.listAll() }),
    );
    expect(screen.getByTestId("listed-sandbox-state").textContent).toBe(
      "awake",
    );
    expect(screen.getByTestId("shown-sandbox-state").textContent).toBe(
      "Destroying",
    );

    await act(async () => {
      answer.resolve(refusal(409, "sandbox_busy"));
      await failed.promise;
    });
    expect(main.commits).toBe(0);
    expect(main.raw(row.pendingKey)).not.toBe("null");
    expect(createChatCalls()).toHaveLength(1);
    expect(screen.getByTestId("listed-sandbox-state").textContent).toBe(
      "awake",
    );
    expect(screen.getByTestId("shown-sandbox-state").textContent).toBe("Awake");
  });

  it("goes back on its sandbox once the sandbox rests, with the rested receipt", async () => {
    const row = await seedRefusedMarkedRow();

    sandboxNow("suspended");

    const destination = await givenBack(row, "cancel", 1);
    expect(destination).toMatchObject({
      target: { kind: "existing", sandboxId: SANDBOX_ID },
    });
    await waitFor(() => {
      expect(receiptRecordedFor(row.id)).toMatchObject({
        kind: "rested",
        sandboxId: SANDBOX_ID,
        returned: { kind: "landing-draft", draftId: recoveryDraftIdOf(row.id) },
      });
    });
  });

  it("goes back once its sandbox ended, asking for that sandbox afresh, with the ended receipt", async () => {
    const row = await seedRefusedMarkedRow();
    const target = readStagedSandbox(pendingSendSurfaceKey(row.id))?.target;

    sandboxNow("destroyed");

    expect(await givenBack(row, "cancel", 1)).toMatchObject({
      target: { kind: target?.kind },
    });
    await waitFor(() => {
      expect(receiptRecordedFor(row.id)).toMatchObject({
        kind: "ended",
        sandboxId: SANDBOX_ID,
      });
    });
  });
});
