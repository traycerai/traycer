import { transport } from "./send-transport-fixture";
import {
  answerHost,
  CODEX_READY,
  createChatCalls,
  installImmediateExclusiveLocks,
  listAnswers,
  mocks,
  mount,
  NEW_TARGET,
  PERSONAL_ENVIRONMENT_ID,
  READY_SETTINGS_STATUS,
  RESUME_TARGET,
  SANDBOX_HOST,
  SANDBOX_ID,
  sandboxListState,
  sendFromTaskComposer,
} from "./pending-sandbox-send-fixture";
import { watchDestination, publishedTask } from "./send-destination-fixture";
import { act, renderHook, fireEvent, screen } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";
import { appLogger } from "@/lib/logger";
import * as remote from "@traycer-clients/shared/host-transport/remote/index";
import { recordNegotiatedStreamMethodVersions } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { useHostBinding } from "@/lib/host";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { newConversationSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { STAGED_TAKING_LONGER_MS } from "@/lib/sandboxes/staged-sandbox-run";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";

function mountWatch() {
  const { result } = renderHook(useHostBinding);
  const directory = result.current?.directory;
  if (!directory) throw new Error("missing directory");
  watchDestination(directory, "user-1");
}
type Path = "create" | "wake" | "short wake";
type RecordTime = (event: string) => void;

// Only the wire is timed. The return watch and the first settings RPC
// compete to start one dial. The settings receipt arrives 1312 ms after
// the RPC gets its connection. Opening the task cannot move that deadline.
function destinationConnection(record: RecordTime, subscribed: () => boolean) {
  const live = new Map<string, { ready: Promise<void>; connected: boolean }>();
  const dials: string[] = [];
  const changes = new Set<() => void>();
  vi.spyOn(remote, "subscribeRemoteSessionReadiness").mockImplementation(
    (listener) => {
      changes.add(listener);
      return () => {
        changes.delete(listener);
      };
    },
  );

  vi.spyOn(remote, "hasReadyRemoteSession").mockImplementation(
    (id) => live.get(id)?.connected === true,
  );
  // The watch and the first host RPC share a single connection.
  function dial(hostId: string) {
    const existing = live.get(hostId);
    if (existing) return existing.ready;
    const ready = Promise.withResolvers<void>();
    const session = { ready: ready.promise, connected: false };
    live.set(hostId, session);
    dials.push(hostId);
    record("dial");
    setTimeout(() => {
      if (live.get(hostId) !== session) return;
      session.connected = true;
      recordNegotiatedStreamMethodVersions(
        hostId,
        new Map([["epic.status.subscribe", { major: 1, minor: 3 }]]),
      );
      record("connected");
      for (const change of changes) change();
      ready.resolve();
    }, 800);
    return ready.promise;
  }
  transport.start.mockImplementation((hostId) => {
    void dial(hostId);
  });
  transport.close.mockImplementation((hostId) => {
    live.delete(hostId);
  });
  let statusBeforeReceipt = false;
  mocks.readSettings.mockImplementation(async (hostId) => {
    record("settings requested");
    await dial(hostId);
    await new Promise((resolve) => setTimeout(resolve, 1312));
    statusBeforeReceipt = subscribed();
    record("settings ready");
    return READY_SETTINGS_STATUS;
  });

  return { dials, openedDuringSetup: () => statusBeforeReceipt };
}

// The control plane takes 100 ms to accept the POST. An ordinary two-second
// poll can see the short wake already awake. The other two paths see an
// attaching row before the first Awake. No test directly grants Send demand.
function controlPlane(path: Path, awakeAt: number, record: RecordTime) {
  const waiting = sandboxSummaryFixture({
    id: SANDBOX_ID,
    hostId: SANDBOX_HOST,
    environmentId: PERSONAL_ENVIRONMENT_ID,
    state: path === "create" ? "creating" : "resuming",
    phase: "attaching",
  });
  const awake = {
    ...waiting,
    state: "awake",
    guestConfigured: true,
    phase: "ready",
  } as const;
  let admitted = false;
  const entry = sandboxHostEntry(SANDBOX_HOST, null);
  mocks.directoryRows = path === "create" ? [] : [entry];
  mocks.findById.mockImplementation(
    (id) => mocks.directoryRows.find((host) => host.hostId === id) ?? null,
  );
  const row = () => {
    if (!admitted) return { ...waiting, state: "suspended" } as const;
    return Date.now() < awakeAt ? waiting : awake;
  };
  sandboxListState.realRows = true;
  mocks.createSandbox.mockImplementation(async () => {
    record("create");
    await new Promise((resolve) => setTimeout(resolve, 100));
    admitted = true;
    mocks.directoryRows = [entry];
    return {
      kind: "ok",
      accepted: {
        sandboxId: SANDBOX_ID,
        hostId: SANDBOX_HOST,
        sandbox: waiting,
      },
    };
  });
  mocks.realWake = true;
  mocks.runSandboxVerb.mockImplementation(async () => {
    record("resume");
    await new Promise((resolve) => setTimeout(resolve, 100));
    admitted = true;
    return {
      kind: "ok",
      settled: false,
      state: "resuming",
      sandbox: waiting,
    };
  });

  mocks.getSandbox.mockImplementation(() =>
    Promise.resolve({ kind: "ok", sandbox: row() }),
  );
  mocks.listSandboxes.mockImplementation(() =>
    Promise.resolve(listAnswers(path === "create" && !admitted ? [] : [row()])),
  );
}

const scenarios = [
  {
    path: "create",
    main: {
      Send: 0,
      create: 0,
      "settings requested": 4100,
      dial: 4100,
      connected: 4900,
      "settings ready": 6212,
      "epic.createChat": 6713,
    },
  },
  {
    path: "wake",
    main: {
      Send: 0,
      resume: 0,
      "settings requested": 4100,
      dial: 4100,
      connected: 4900,
      "settings ready": 6212,
      "epic.createChat": 6713,
    },
  },
  {
    path: "short wake",
    main: {
      Send: 0,
      resume: 0,
      "settings requested": 2100,
      dial: 2100,
      connected: 2900,
      "settings ready": 4212,
      "epic.createChat": 4713,
    },
  },
] as const;

it.each(scenarios)(
  "overlaps the destination connection on $path up to chat dispatch",
  async ({ path, main }) => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
    });
    const debug = vi.spyOn(appLogger, "debug");
    const start = Date.now();
    const trace = new Map<string, number>();
    const record = (event: string) => {
      trace.set(event, Date.now() - start);
    };
    const { subscribe } = publishedTask("epic-1", "user-1");
    const { dials, openedDuringSetup } = destinationConnection(
      record,
      () => subscribe.mock.calls.length === 1,
    );
    controlPlane(path, start + (path === "short wake" ? 1800 : 3800), record);
    answerHost(SANDBOX_HOST, CODEX_READY);
    const surface = newConversationSurfaceKey("epic-1");
    useStagedSandboxStore
      .getState()
      .stage(surface, path === "create" ? NEW_TARGET : RESUME_TARGET);
    mountWatch();
    mount();
    const push = mocks.createChatCalls.push.bind(mocks.createChatCalls);
    vi.spyOn(mocks.createChatCalls, "push").mockImplementation((...calls) => {
      record("epic.createChat");
      return push(...calls);
    });
    record("Send");
    sendFromTaskComposer(surface);
    // Let mounted observers render between control-plane and host events.
    while (Date.now() - start < 7500 && mocks.createChatCalls.length === 0) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
    }
    expect(createChatCalls()).toHaveLength(1);
    expect(createChatCalls()[0].clientHostId).toBe(SANDBOX_HOST);

    expect(dials).toEqual([SANDBOX_HOST]);
    expect(transport.start).toHaveBeenCalledExactlyOnceWith(SANDBOX_HOST);
    expect(transport.close).toHaveBeenCalledExactlyOnceWith(SANDBOX_HOST);
    expect(transport.open).toHaveBeenCalledExactlyOnceWith(SANDBOX_HOST);
    expect(mocks.readSettings).toHaveBeenCalledExactlyOnceWith(SANDBOX_HOST);
    expect(subscribe).toHaveBeenCalledExactlyOnceWith("epic.status.subscribe", {
      epicId: "epic-1",
    });
    expect(openedDuringSetup()).toBe(true);
    // In the short wake the first usable row is already awake. The watch
    // gets just the gap between that row and the wake's own list poll.
    const saved = path === "short wake" ? 99 : 800;
    const dial = path === "create" ? 100 : 2001;
    expect(Object.fromEntries(trace)).toEqual({
      ...main,
      dial,
      connected: dial + 800,
      "settings ready": main["settings ready"] - saved,
      "epic.createChat": main["epic.createChat"] - saved,
    });
    const lines = debug.mock.calls.filter(
      ([name]) => name === "[sandbox-delivery-trace]",
    );
    expect(lines).toHaveLength(1);
    const fields = lines[0][1];
    expect(fields).toMatchObject({
      kind: path === "create" ? "create" : "wake",
      hostId: SANDBOX_HOST,
      sandboxId: SANDBOX_ID,
      dropped: 0,
      outcome: "delivered",
    });
    const marks = z
      .array(z.array(z.object({ name: z.string(), ms: z.number() })))
      .parse(fields.pages)
      .flat();
    const milestones = [
      "run",
      "seen",
      "setupAccepted",
      "stamp",
      "stagedSettings",
      "stageReady",
      "handoff",
      "lastGate",
      "prepare",
      "content",
      "claim",
      "claimBoundary",
      "claimed",
      "qualified",
      "issue",
      "answer",
      "callback",
      "receiptAck",
      "receipt",
    ];
    expect(
      marks
        .map((point) => point.name)
        .filter((name) => milestones.includes(name)),
    ).toEqual(milestones);
    expect(marks.find((point) => point.name === "issue")?.ms).toBe(
      main["epic.createChat"] - saved,
    );
  },
);

it("releases the early connection on Cancel while the sandbox is attaching", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  onTestFinished(installImmediateExclusiveLocks());
  controlPlane("create", Infinity, () => {});
  destinationConnection(
    () => {},
    () => false,
  );
  answerHost(SANDBOX_HOST, CODEX_READY);
  const surface = newConversationSurfaceKey("epic-1");
  useStagedSandboxStore.getState().stage(surface, NEW_TARGET);
  mountWatch();
  mount();
  sendFromTaskComposer(surface);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200);
  });
  expect(transport.start).toHaveBeenCalledExactlyOnceWith(SANDBOX_HOST);
  expect(transport.close).not.toHaveBeenCalled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(STAGED_TAKING_LONGER_MS);
  });
  expect(transport.close).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: "Cancel and keep the draft" }),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(transport.close).toHaveBeenCalledExactlyOnceWith(SANDBOX_HOST);
  expect(transport.start).toHaveBeenCalledOnce();
  expect(transport.open).not.toHaveBeenCalled();
  expect(createChatCalls()).toHaveLength(0);
});
