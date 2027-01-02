// The harness installs the desktop bridge before the stores load: keep it first.
import {
  endLandingNeverIssued,
  answerHost,
  CODEX_READY,
  createChatCalls,
  deferred,
  main,
  mocks,
  NEW_TARGET,
  pendingSendSurfaceKey,
  SANDBOX_HOST,
  TEAM_TARGET,
  toast,
  useStagedSandboxStore,
  waitForCreateChats,
  mount,
  mountWithoutTask,
  receiptRecordedFor,
  seedUnconfirmedMarkedAt,
  publishAccountBinding,
  publishDeliveryBinding,
  endLanding,
  recoveryDraftIdOf,
  reloadFromMain,
  seedMarkedClaim,
  seedUnconfirmedMarked,
  syncCount,
  MESSAGE_CONTENT,
  SANDBOX_ID,
  usePendingSandboxSendStore,
  type MarkedRow,
} from "./marked-pending-send-harness";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { act, cleanup, waitFor } from "@testing-library/react";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { TaskEnvironmentAttachmentResult } from "@traycer-clients/shared/host-client/task-environment-attachment";
import { HELD_LANDING_SEND_DEADLINE_MS } from "@traycer-clients/shared/landing-send-operations";
import {
  SANDBOX_CANNOT_OPEN_TASK_COPY,
  STAGED_ATTACH_FAILED_COPY,
} from "@/hooks/epic/use-epic-attach-environment-mutation";
import { HOST_UNSUPPORTED_MESSAGE } from "@/lib/host-error-toast";
import { useLandingSendStamps } from "@/lib/persist/landing-sends-port";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import type { PendingSandboxSendDispatch } from "@/stores/sandboxes/pending-sandbox-send-store";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { HOST_OWNER_CHANGED_MESSAGE } from "@/lib/host/host-owner";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";

const shown = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock("@/lib/reportable-error-toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/reportable-error-toast")>()),
  reportableWarningToast: (line: string) => void shown.lines.push(line),
}));

/** The sandbox goes to another team while its task's computer prepares the attachment. */
function changesOwnerWhilePreparing(): void {
  shown.lines.length = 0;
  const ownedBy = (id: string, name: string): void =>
    installHostDirectoryRows([sandboxHostEntry(SANDBOX_HOST, { id, name })]);
  onTestFinished(resetHostDirectoryRows);
  ownedBy("team-9", "Acme");
  mocks.attachPrepare = () => {
    ownedBy("team-next", "Next");
    return Promise.resolve({ attached: true });
  };
}

/** How long a held check or a lookup that could not tell waits before it asks again. */
const RETRY_MS = 30_000;

/** How long the attachment check of a confirmed send waits after no answer. */
const ATTACH_RECHECK_MS = 5_000;

describe("an unconfirmed marked send its landing left behind", () => {
  it("goes back to Drafts after a reload, with its record gone", async () => {
    const row = await seedUnconfirmedMarked();
    publishAccountBinding();
    endLanding(row);
    await reloadFromMain();
    mount();

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.drafts.has(recoveryDraftIdOf(row.id))).toBe(true);
    expect(main.raw(row.pendingKey)).toBe("null");
  });

  it("is dropped after a reload when main proves a later send took its draft", async () => {
    const row = await seedUnconfirmedMarked();
    const later = await seedMarkedClaim("sending", false);
    main.retiredSources.add(later.id);
    publishAccountBinding();
    endLanding(row);
    await reloadFromMain();
    mount();

    await waitFor(() => {
      expect(main.raw(row.pendingKey)).toBe("null");
    });
    expect(main.drafts.has(recoveryDraftIdOf(row.id))).toBe(false);
    expect(receiptRecordedFor(row.id)).toBeUndefined();
  });

  it("goes back to Drafts once the window's binding is published", async () => {
    const row = await seedUnconfirmedMarked();
    endLanding(row);
    await reloadFromMain();
    mount();
    expect(main.commits).toBe(0);
    expect(main.raw(row.pendingKey)).not.toBe("null");

    publishAccountBinding();

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.drafts.has(recoveryDraftIdOf(row.id))).toBe(true);
    expect(main.raw(row.pendingKey)).toBe("null");
  });

  it("stays with its landing while the landing finishes", async () => {
    const row = await seedUnconfirmedMarked();
    publishAccountBinding();
    mount();
    expect(main.raw(row.pendingKey)).not.toBe("null");

    endLanding(row);

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.raw(row.pendingKey)).toBe("null");
  });

  it("goes back to Drafts with no sandbox when its stage is gone", async () => {
    const row = await seedUnconfirmedMarked();
    publishAccountBinding();
    endLanding(row);
    main.setRaw(row.stageKey, "null");
    await reloadFromMain();
    mount();

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.drafts.has(recoveryDraftIdOf(row.id))).toBe(true);
    expect(main.raw(row.pendingKey)).toBe("null");
  });

  it("confirms a send whose task exists on its own host, with no draft", async () => {
    // Any other host never held the task and would answer absent.
    mocks.taskLookup = "found";
    const row = await seedUnconfirmedMarked();
    publishAccountBinding();
    endLanding(row);
    await reloadFromMain();
    mount();

    await waitFor(() => {
      expect(JSON.parse(main.raw(row.pendingKey) ?? "null")).toMatchObject({
        epicConfirmed: true,
      });
    });
    expect(mocks.taskLookups).toEqual(["task-host"]);
    expect(main.commits).toBe(0);
    expect(main.drafts.size).toBe(0);
  });

  it("keeps a send while the lookup cannot tell, and returns it once the task is proven absent", async () => {
    mocks.taskLookup = null;
    const row = await seedUnconfirmedMarked();
    publishAccountBinding();
    endLanding(row);
    await reloadFromMain();
    mount();
    await waitFor(() => {
      expect(mocks.taskLookups).toEqual(["task-host"]);
    });
    // The lookup's answer settles inside React's flush.
    await act(() => Promise.resolve());
    expect(main.commits).toBe(0);
    expect(main.raw(row.pendingKey)).not.toBe("null");

    mocks.taskLookup = "confirmed-absent";
    publishAccountBinding();

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.drafts.has(recoveryDraftIdOf(row.id))).toBe(true);
  });

  it("rechecks a send whose source absence main held, and returns it once main answers, with no host or binding change", async () => {
    mocks.taskLookup = "confirmed-absent";
    main.sourceAbsenceHeld = true;
    const row = await seedUnconfirmedMarked();
    publishAccountBinding();
    endLanding(row);
    await reloadFromMain();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    mount();

    await main.whenAsked("unclaimed-source-absence", 1);
    await act(() => vi.advanceTimersByTimeAsync(RETRY_MS - 1));
    // Held: nothing was issued, and main was asked only once so far.
    expect(syncCount("unclaimed-source-absence")).toBe(1);
    expect(mocks.taskLookups).toEqual([]);
    expect(main.commits).toBe(0);
    expect(main.drafts.size).toBe(0);
    expect(main.raw(row.pendingKey)).not.toBe("null");

    main.sourceAbsenceHeld = false;
    await act(() => vi.advanceTimersByTimeAsync(1));

    await main.whenAsked("finish", 1);
    expect(syncCount("unclaimed-source-absence")).toBe(2);
    expect(mocks.taskLookups).toEqual(["task-host"]);
    expect(main.commits).toBe(1);
    expect([...main.drafts.keys()]).toEqual([recoveryDraftIdOf(row.id)]);
    expect(main.raw(row.pendingKey)).toBe("null");
  });

  it("asks again after a wait when main holds the recorded return", async () => {
    const row = await seedUnconfirmedMarked();
    publishAccountBinding();
    endLanding(row);
    await reloadFromMain();
    main.holdPrepares(Number.POSITIVE_INFINITY);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    mount();
    await act(() => vi.advanceTimersByTimeAsync(RETRY_MS - 1));
    expect(JSON.parse(main.raw(row.pendingKey) ?? "null")).toHaveProperty(
      "returnRequested",
    );
    expect(main.drafts.size).toBe(0);

    main.holdPrepares(0);
    await act(() => vi.advanceTimersByTimeAsync(RETRY_MS));

    await main.whenAsked("finish", 1);
    expect(main.commits).toBe(1);
    expect([...main.drafts.keys()]).toEqual([recoveryDraftIdOf(row.id)]);
    expect(main.raw(row.pendingKey)).toBe("null");
  });

  it("keeps a send whose task host its record does not name", async () => {
    const row = await seedUnconfirmedMarked();
    main.setRaw(row.pendingKey, withoutTaskHost(main.raw(row.pendingKey)));
    publishAccountBinding();
    endLanding(row);
    await reloadFromMain();
    mount();
    await act(() => Promise.resolve());

    expect(mocks.taskLookups).toEqual([]);
    expect(main.commits).toBe(0);
    expect(main.raw(row.pendingKey)).not.toBe("null");
  });

  it("returns a send whose create was never sent at once, with no host asked", async () => {
    // The task host cannot answer: the give-back must not need it.
    mocks.taskLookup = null;
    const row = await seedUnconfirmedMarked();
    publishAccountBinding();
    endLandingNeverIssued(row);
    mount();

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(mocks.taskLookups).toEqual([]);
    expect(main.drafts.has(recoveryDraftIdOf(row.id))).toBe(true);
    expect(receiptRecordedFor(row.id)).toBeDefined();
  });

  it("returns an issued send whose task host cannot tell once its deadline passed", async () => {
    mocks.taskLookup = null;
    const row = await seedUnconfirmedMarkedAt(Date.now() - 91_000, NEW_TARGET);
    publishAccountBinding();
    endLanding(row);
    await reloadFromMain();
    mount();

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.drafts.has(recoveryDraftIdOf(row.id))).toBe(true);
  });

  it("returns a send with no task tab shown", async () => {
    const row = await seedUnconfirmedMarked();
    publishAccountBinding();
    endLanding(row);
    await reloadFromMain();
    mountWithoutTask();

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.drafts.has(recoveryDraftIdOf(row.id))).toBe(true);
  });
});

describe("a marked send its landing left behind, on a team's new sandbox", () => {
  /** The task exists, and the window that created it is gone. */
  async function leftOnTeamSandbox(createdAt: number) {
    mocks.taskLookup = "found";
    const row = await seedUnconfirmedMarkedAt(createdAt, TEAM_TARGET);
    publishAccountBinding();
    endLanding(row);
    await reloadFromMain();
    const said = vi.spyOn(toast, "error");
    onTestFinished(() => {
      said.mockRestore();
    });
    mount();
    return { row, said };
  }

  it("is confirmed only once its task is attached to the team", async () => {
    const attached = deferred<TaskEnvironmentAttachmentResult>();
    mocks.attachTask.mockReturnValue(attached.promise);
    const { row } = await leftOnTeamSandbox(Date.now());
    await waitFor(() => {
      expect(mocks.attachTask).toHaveBeenCalledTimes(1);
    });
    expect(JSON.parse(main.raw(row.pendingKey) ?? "null")).toMatchObject({
      epicConfirmed: false,
    });

    await act(async () => {
      attached.resolve({ kind: "ok" });
      await attached.promise;
    });

    await waitFor(() => {
      expect(JSON.parse(main.raw(row.pendingKey) ?? "null")).toMatchObject({
        epicConfirmed: true,
      });
    });
    expect(mocks.attachTask).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: "env-team-9" }),
    );
    expect(main.commits).toBe(0);
  });

  it.each([
    ["the team's plan", "team_plan_required", STAGED_ATTACH_FAILED_COPY],
    ["the person's access", "forbidden", SANDBOX_CANNOT_OPEN_TASK_COPY],
  ] as const)(
    "goes back to Drafts once, with the reason, when the attachment is refused for %s",
    async (_name, kind, line) => {
      mocks.attachTask.mockResolvedValue({ kind });
      const { row, said } = await leftOnTeamSandbox(Date.now());

      await waitFor(() => {
        expect(main.commits).toBe(1);
      });
      expect([...main.drafts.keys()]).toEqual([recoveryDraftIdOf(row.id)]);
      expect(main.raw(row.pendingKey)).toBe("null");
      await waitFor(() => {
        expect(said.mock.calls.map(([message]) => message)).toEqual([line]);
      });
      expect(receiptRecordedFor(row.id)).toBeDefined();
      expect(mocks.attachTask).toHaveBeenCalledTimes(1);
    },
  );

  it("goes back to Drafts once, attached to no team, when its sandbox changes owner meanwhile", async () => {
    changesOwnerWhilePreparing();
    const { row, said } = await leftOnTeamSandbox(Date.now());

    await waitFor(() => {
      expect(shown.lines).toEqual([HOST_OWNER_CHANGED_MESSAGE]);
    });
    expect(main.commits).toBe(1);
    expect([...main.drafts.keys()]).toEqual([recoveryDraftIdOf(row.id)]);
    expect(main.raw(row.pendingKey)).toBe("null");
    expect(mocks.attachTask).not.toHaveBeenCalled();
    expect(said).not.toHaveBeenCalled();
  });

  it("goes back to Drafts when the task's computer predates the attachment", async () => {
    mocks.attachPrepare = () =>
      Promise.reject(
        new HostRpcError({
          code: "E_HOST_UNSUPPORTED",
          message: "This host does not support task attachments.",
          requestId: "request-attach-unsupported",
          method: "epic.attachEnvironment",
          fatalDetails: null,
        }),
      );
    const { row, said } = await leftOnTeamSandbox(Date.now());

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.drafts.has(recoveryDraftIdOf(row.id))).toBe(true);
    await waitFor(() => {
      expect(said.mock.calls.map(([message]) => message)).toEqual([
        HOST_UNSUPPORTED_MESSAGE,
      ]);
    });
    expect(mocks.attachTask).not.toHaveBeenCalled();
  });

  it("asks again after no answer, and is confirmed once attached", async () => {
    mocks.attachTask.mockResolvedValueOnce({ kind: "no_response" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { row } = await leftOnTeamSandbox(Date.now());
    await act(() => vi.advanceTimersByTimeAsync(RETRY_MS - 1));
    expect(mocks.attachTask).toHaveBeenCalledTimes(1);
    expect(main.commits).toBe(0);
    expect(JSON.parse(main.raw(row.pendingKey) ?? "null")).toMatchObject({
      epicConfirmed: false,
    });

    await act(() => vi.advanceTimersByTimeAsync(RETRY_MS));

    expect(mocks.attachTask).toHaveBeenCalledTimes(2);
    expect(JSON.parse(main.raw(row.pendingKey) ?? "null")).toMatchObject({
      epicConfirmed: true,
    });
    expect(main.drafts.size).toBe(0);
  });

  it("goes back to Drafts when the attachment has no answer by the deadline", async () => {
    mocks.attachTask.mockResolvedValue({ kind: "no_response" });
    const { row, said } = await leftOnTeamSandbox(Date.now() - 91_000);

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect([...main.drafts.keys()]).toEqual([recoveryDraftIdOf(row.id)]);
    await waitFor(() => {
      expect(said.mock.calls.map(([message]) => message)).toEqual([
        STAGED_ATTACH_FAILED_COPY,
      ]);
    });
  });

  it.each([
    ["at the deadline", 0, HELD_LANDING_SEND_DEADLINE_MS],
    ["a while after a restart past the deadline", 60 * 60_000, RETRY_MS],
  ])(
    "goes back to Drafts %s while the attachment is still out, whatever that answers later",
    async (_name, age, wait) => {
      const late = deferred<TaskEnvironmentAttachmentResult>();
      mocks.attachTask.mockReturnValue(late.promise);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const { row, said } = await leftOnTeamSandbox(Date.now() - age);
      while (mocks.attachTask.mock.calls.length === 0)
        await act(() => vi.advanceTimersByTimeAsync(1));
      await act(() => vi.advanceTimersByTimeAsync(wait - 1_000));
      expect(mocks.attachTask).toHaveBeenCalledTimes(1);
      expect(main.commits).toBe(0);

      await act(() => vi.advanceTimersByTimeAsync(1_000));
      await act(async () => {
        late.resolve({ kind: "ok" });
        await late.promise;
      });
      await vi.waitFor(() => {
        expect(main.commits).toBe(1);
      });

      expect([...main.drafts.keys()]).toEqual([recoveryDraftIdOf(row.id)]);
      expect(main.raw(row.pendingKey)).toBe("null");
      await vi.waitFor(() => {
        expect(said.mock.calls.map(([message]) => message)).toEqual([
          STAGED_ATTACH_FAILED_COPY,
        ]);
      });
    },
  );

  it.each(["team-9", "team-next"])(
    "is attached to no team by a computer that answers after it went back, its sandbox then owned by %s",
    async (owner) => {
      onTestFinished(resetHostDirectoryRows);
      const ownedBy = (id: string): void =>
        installHostDirectoryRows([
          sandboxHostEntry(SANDBOX_HOST, { id, name: "Team" }),
        ]);
      ownedBy("team-9");
      const prepared = deferred<{ readonly attached: true }>();
      let prepares = 0;
      mocks.attachPrepare = () => {
        prepares += 1;
        return prepared.promise;
      };
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const { row } = await leftOnTeamSandbox(Date.now());
      while (prepares === 0) await act(() => vi.advanceTimersByTimeAsync(1));
      ownedBy(owner);
      await act(() =>
        vi.advanceTimersByTimeAsync(HELD_LANDING_SEND_DEADLINE_MS),
      );
      await vi.waitFor(() => {
        expect(main.raw(row.pendingKey)).toBe("null");
      });
      expect(main.commits).toBe(1);

      await act(async () => {
        prepared.resolve({ attached: true });
        await vi.advanceTimersByTimeAsync(1);
      });

      expect(mocks.attachTask).not.toHaveBeenCalled();
      expect([...main.drafts.keys()]).toEqual([recoveryDraftIdOf(row.id)]);
    },
  );

  it("goes back to Drafts when its task exists but nothing names its sandbox", async () => {
    mocks.taskLookup = "found";
    const row = await seedUnconfirmedMarkedAt(Date.now(), TEAM_TARGET);
    publishAccountBinding();
    endLanding(row);
    main.setRaw(row.stageKey, "null");
    await reloadFromMain();
    mount();

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect(main.drafts.has(recoveryDraftIdOf(row.id))).toBe(true);
    expect(mocks.attachTask).not.toHaveBeenCalled();
  });
});

describe("a marked send an older version confirmed before its task was attached", () => {
  async function leftConfirmed(create: "claimed" | "unclaimed") {
    const row = await seedUnconfirmedMarkedAt(
      Date.now() - 60 * 60_000,
      TEAM_TARGET,
    );
    const { epicId } = usePendingSandboxSendStore.getState().sends[row.id];
    main.setRaw(
      row.pendingKey,
      JSON.stringify({
        ...JSON.parse(main.raw(row.pendingKey) ?? "null"),
        epicConfirmed: true,
        ...(create === "claimed" ? claimedCreate(row, epicId) : {}),
      }),
    );
    useStagedSandboxStore
      .getState()
      .report(pendingSendSurfaceKey(row.id), { failure: null });
    publishDeliveryBinding();
    endLanding(row);
    await reloadFromMain();
    answerHost(SANDBOX_HOST, CODEX_READY);
    const said = vi.spyOn(toast, "error");
    onTestFinished(() => {
      said.mockRestore();
    });
    mount();
    return { row, said };
  }

  it("goes back to Drafts once, with the reason, and creates no agent", async () => {
    mocks.attachTask.mockResolvedValue({ kind: "team_plan_required" });
    const { row, said } = await leftConfirmed("unclaimed");

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    expect([...main.drafts.keys()]).toEqual([recoveryDraftIdOf(row.id)]);
    await waitFor(() => {
      expect(said.mock.calls.map(([message]) => message)).toEqual([
        STAGED_ATTACH_FAILED_COPY,
      ]);
    });
    expect(receiptRecordedFor(row.id)).toBeDefined();
    expect(createChatCalls()).toHaveLength(0);
  });

  it.each([
    ["holds the draft at first", () => main.holdPrepares(1)],
    [
      "cannot say that it did",
      () => main.script("return-driver", "uncertain", true),
    ],
  ] as const)(
    "gives the reason once when main records the return but %s",
    async (_name, delayReturn) => {
      mocks.attachTask.mockResolvedValue({ kind: "team_plan_required" });
      delayReturn();
      const { said } = await leftConfirmed("unclaimed");

      await waitFor(() => {
        expect(said.mock.calls.map(([message]) => message)).toEqual([
          STAGED_ATTACH_FAILED_COPY,
        ]);
      });
      expect(syncCount("return-driver")).toBe(1);
      expect(createChatCalls()).toHaveLength(0);
    },
  );

  it("goes back to Drafts once, attached to no team, when its sandbox changes owner meanwhile", async () => {
    changesOwnerWhilePreparing();
    const { row, said } = await leftConfirmed("unclaimed");

    await waitFor(() => {
      expect(shown.lines).toEqual([HOST_OWNER_CHANGED_MESSAGE]);
    });
    expect([...main.drafts.keys()]).toEqual([recoveryDraftIdOf(row.id)]);
    expect(mocks.attachTask).not.toHaveBeenCalled();
    expect(createChatCalls()).toHaveLength(0);
    expect(said).not.toHaveBeenCalled();
  });

  it("is delivered only once its task is attached", async () => {
    const checked = deferred<TaskEnvironmentAttachmentResult>();
    mocks.attachTask.mockReturnValue(checked.promise);
    await leftConfirmed("unclaimed");
    await waitFor(() => {
      expect(mocks.attachTask).toHaveBeenCalledTimes(1);
    });
    expect(createChatCalls()).toHaveLength(0);

    await act(async () => {
      checked.resolve({ kind: "ok" });
      await checked.promise;
    });

    await waitForCreateChats(1);
    expect(main.commits).toBe(0);
  });

  it("asks again until its task's computer connects, and goes back when refused then", async () => {
    mocks.attachTask.mockResolvedValue({ kind: "team_plan_required" });
    mocks.nullClientHosts.add("task-host");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { row } = await leftConfirmed("unclaimed");
    await act(() => vi.advanceTimersByTimeAsync(ATTACH_RECHECK_MS));
    expect(mocks.attachTask).not.toHaveBeenCalled();
    expect(createChatCalls()).toHaveLength(0);

    mocks.nullClientHosts.clear();
    await act(() => vi.advanceTimersByTimeAsync(ATTACH_RECHECK_MS));

    expect([...main.drafts.keys()]).toEqual([recoveryDraftIdOf(row.id)]);
    expect(createChatCalls()).toHaveLength(0);
  });

  it("goes on at the held-landing deadline while an attempt is still pending, whatever that answers later", async () => {
    const late = deferred<TaskEnvironmentAttachmentResult>();
    mocks.attachTask
      .mockResolvedValueOnce({ kind: "no_response" })
      .mockReturnValue(late.promise);
    // Time also passes by itself: the delivery waits on timers of its own.
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout"],
      shouldAdvanceTime: true,
    });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { said } = await leftConfirmed("unclaimed");
    await waitFor(() => {
      expect(mocks.attachTask).toHaveBeenCalledTimes(1);
    });
    await act(() => vi.advanceTimersByTimeAsync(ATTACH_RECHECK_MS));
    expect(mocks.attachTask).toHaveBeenCalledTimes(2);
    expect(createChatCalls()).toHaveLength(0);

    await act(() => vi.advanceTimersByTimeAsync(HELD_LANDING_SEND_DEADLINE_MS));
    await waitForCreateChats(1);
    await act(async () => {
      late.resolve({ kind: "team_plan_required" });
      await late.promise;
    });

    expect(said).not.toHaveBeenCalled();
    expect(syncCount("return-driver")).toBe(0);
    expect(createChatCalls()).toHaveLength(1);
  });

  it("does not go on at the deadline once refused, while main holds the give-back", async () => {
    mocks.attachTask.mockResolvedValue({ kind: "team_plan_required" });
    for (let asked = 0; asked < 6; asked += 1)
      main.script("return-driver", "held", false);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    await leftConfirmed("unclaimed");
    await main.whenAsked("return-driver", 1);

    await act(() =>
      vi.advanceTimersByTimeAsync(HELD_LANDING_SEND_DEADLINE_MS + RETRY_MS),
    );

    expect(syncCount("return-driver")).toBeGreaterThan(1);
    expect(createChatCalls()).toHaveLength(0);
  });

  it("only goes back once refused, however long main holds that, and after its driver mounts again", async () => {
    mocks.attachTask
      .mockResolvedValueOnce({ kind: "team_plan_required" })
      .mockResolvedValue({ kind: "no_response" });
    const heldAsks = 5;
    for (let asked = 0; asked < heldAsks; asked += 1)
      main.script("return-driver", "held", false);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { row, said } = await leftConfirmed("unclaimed");
    for (let asked = 1; asked < heldAsks; asked += 1) {
      await main.whenAsked("return-driver", asked);
      await act(() => vi.advanceTimersByTimeAsync(RETRY_MS));
    }
    await main.whenAsked("return-driver", heldAsks);
    expect(createChatCalls()).toHaveLength(0);
    cleanup();
    mount();

    await waitFor(() => {
      expect([...main.drafts.keys()]).toEqual([recoveryDraftIdOf(row.id)]);
    });
    expect(mocks.attachTask).toHaveBeenCalledTimes(1);
    expect(said).toHaveBeenCalledTimes(1);
    expect(createChatCalls()).toHaveLength(0);
  });

  it("goes on at the held-landing deadline although every check before it was left without an answer", async () => {
    mocks.attachTask.mockResolvedValue({ kind: "no_response" });
    // Time also passes by itself: the delivery waits on timers of its own.
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "Date"],
      shouldAdvanceTime: true,
    });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    // The fixture's sandbox list counts as current for a minute only.
    mocks.listReadAt = Date.now() + 10 * 60_000;
    await leftConfirmed("unclaimed");
    for (
      let waited = 0;
      waited < HELD_LANDING_SEND_DEADLINE_MS;
      waited += ATTACH_RECHECK_MS
    ) {
      expect(createChatCalls()).toHaveLength(0);
      await act(() => vi.advanceTimersByTimeAsync(ATTACH_RECHECK_MS));
    }
    const asked = mocks.attachTask.mock.calls.length;

    await act(() => vi.advanceTimersByTimeAsync(ATTACH_RECHECK_MS));
    expect(mocks.attachTask).toHaveBeenCalledTimes(asked);
    await waitForCreateChats(1);
  });

  it("says where the message went when its return is finished later", async () => {
    mocks.attachTask.mockResolvedValue({ kind: "team_plan_required" });
    main.holdPrepares(Number.POSITIVE_INFINITY);
    const { row, said } = await leftConfirmed("unclaimed");
    await waitFor(() => {
      expect(said).toHaveBeenCalledTimes(1);
    });
    expect(main.commits).toBe(0);
    expect(receiptRecordedFor(row.id)).toBeUndefined();

    // Main lets the return through, and announces it by a new draft revision.
    main.holdPrepares(0);
    act(() => {
      useLandingSendStamps.setState({
        view: {
          coverage: "complete",
          displacedDraftRevision: 1,
          retiredDraftIds: [],
          deliveryRevision: 0,
          deliveries: [],
        },
      });
    });
    onTestFinished(() => {
      useLandingSendStamps.setState({ view: null });
    });

    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    await waitFor(() => {
      expect(receiptRecordedFor(row.id)).toMatchObject({
        kind: "recovered",
        returned: {
          kind: "landing-draft",
          draftId: recoveryDraftIdOf(row.id),
        },
      });
    });
    expect(said).toHaveBeenCalledTimes(1);
  });

  it("goes on with an agent create already claimed, though the attachment would be refused", async () => {
    mocks.attachTask.mockResolvedValue({ kind: "team_plan_required" });
    await leftConfirmed("claimed");

    await waitForCreateChats(1);
  });
});

/** The agent create a window had claimed for this send before it closed. */
function claimedCreate(
  row: MarkedRow,
  epicId: string,
): {
  readonly dispatch: PendingSandboxSendDispatch;
  readonly observationRequestedAt: number;
} {
  return {
    dispatch: {
      input: {
        epicId,
        hostId: SANDBOX_HOST,
        parentId: null,
        title: "",
        chatId: row.chatId,
        workspaceMode: "folderless",
        worktreeIntent: null,
        settings: PICKED_SETTINGS,
        initialMessage: {
          messageId: row.messageId,
          clientActionId: row.clientActionId,
          content: sendable(MESSAGE_CONTENT),
          sender: { type: "user", userId: "user-1" },
          settings: PICKED_SETTINGS,
          accountContext: { type: "PERSONAL" },
          sentFromHostId: null,
        },
      },
      status: "sending",
      delivery: {
        chatId: row.chatId,
        hostId: SANDBOX_HOST,
        sandboxId: SANDBOX_ID,
        readySeconds: 24,
      },
    },
    // A claim asks for an observation: a row read after it counts.
    observationRequestedAt: 1_000,
  };
}

/** A record written before sends named their task's host. */
function withoutTaskHost(raw: string | null): string {
  if (raw === null) throw new Error("no record to rewrite");
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null)
    throw new Error("the record is not an object");
  Reflect.deleteProperty(parsed, "taskHostId");
  return JSON.stringify(parsed);
}
