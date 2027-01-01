import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type {
  WorktreeDeleteBatchConnectionStatus,
  WorktreeDeleteBatchStreamCallbacks,
} from "@traycer-clients/shared/host-transport/worktree-delete-batch-stream-client";
import type {
  StreamConnectionStatus,
  StreamContinuity,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { WorktreeDeleteBatchTargetV15 } from "@traycer/protocol/host/worktree-delete-batch-stream";
import { WsStreamClient } from "@traycer-clients/shared/host-transport/ws-stream-client";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { DurableStreamTransport } from "@/lib/host/durable-stream-transport";
import { appLogger } from "@/lib/logger";
import { setBotConfirmSkipped } from "@/stores/task-bots/bot-rules-list-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  runWorktreeCleanup,
  worktreeCleanupFailureDetail,
  type WorktreeCleanupOutcome,
} from "@/lib/epics/run-worktree-cleanup";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";

// No deadline bounds the cleanup's wait before the request is sent: it settles
// only when the stream enters backoff (`onBackoffEntered`) or closes.
const LONG_WAIT_MS = 10 * 60_000;

// The current-host path: ONE `worktree.deleteBatchByPath` command per cleanup.
// Recording every construction is what lets a test assert the migration's core
// claim - N approved paths produce one command, not N streams.
const commandMock = vi.hoisted(() => ({
  commands: [] as Array<{
    readonly commandId: string;
    readonly source: string;
    readonly epicId: string | undefined;
    readonly targets: ReadonlyArray<Partial<WorktreeDeleteBatchTargetV15>>;
  }>,
  callbacks: null as WorktreeDeleteBatchStreamCallbacks | null,
  closeCount: 0,
}));

vi.mock(
  "@traycer-clients/shared/host-transport/worktree-delete-batch-stream-client",
  () => ({
    WorktreeDeleteBatchStreamClient: class {
      constructor(options: {
        readonly commandId: string;
        readonly source: string;
        readonly epicId: string | undefined;
        readonly targets: ReadonlyArray<Partial<WorktreeDeleteBatchTargetV15>>;
        readonly callbacks: WorktreeDeleteBatchStreamCallbacks;
      }) {
        commandMock.commands.push({
          commandId: options.commandId,
          source: options.source,
          epicId: options.epicId,
          targets: options.targets,
        });
        commandMock.callbacks = options.callbacks;
      }
      close(): void {
        commandMock.closeCount += 1;
      }
    },
  }),
);

// Fixed copy the runner supplies where the stream carries no reason of its own.
// Asserted literally: a `deleted: false` decline reaching the toast as
// `undefined` is the exact regression this test exists to prevent.
const DECLINED_REASON = "The host declined the deletion.";
const NEVER_REACHED_HOST_REASON =
  "Couldn't reach the host to start the deletion.";

function commandCallbacks(): WorktreeDeleteBatchStreamCallbacks {
  const callbacks = commandMock.callbacks;
  if (callbacks === null) throw new Error("expected a deletion command");
  return callbacks;
}

// A real `WsStreamClient` whose WS factory throws if dialled - the mocked stream
// wrappers never call `.subscribe`, so this is only a non-null transport token.
function stubOpenStreamTransport(): (hostId: string) => DurableStreamTransport {
  return () => ({
    wsStreamClient: new WsStreamClient<HostStreamRpcRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: hostStreamRpcRegistry,
      // This endpoint resolves no host, so there is none to name.
      hostId: null,
      endpoint: () => null,
      bearer: () => null,
      userId: AUTHENTICATED_USER_FIXTURE_ID,
      auth: null,
      clock: null,
      hostCredentialMint: null,
      onHostCredentialState: null,
      evidence: NO_TRANSPORT_EVIDENCE,
      webSocketFactory: {
        create: () => {
          throw new Error("stream WS factory must not be dialled in tests");
        },
      },
      dialTimeoutMs: 1,
      openAckTimeoutMs: 1,
      pingIntervalMs: 1,
      pongTimeoutMs: 1,
      initialBackoffMs: 1,
      maxBackoffMs: 1,
    }),
    close: vi.fn(),
  });
}

function status(
  value: StreamConnectionStatus,
  continuity: StreamContinuity,
  startSent: boolean,
): WorktreeDeleteBatchConnectionStatus {
  return {
    status: value,
    reason: null,
    retryCause: null,
    continuity,
    startSent,
  };
}

/** Drives the command past the send of its start request. */
function reachHost(): void {
  commandCallbacks().onConnectionStatus(status("open", null, true));
}

function runTaskCleanup(
  paths: ReadonlyArray<string>,
): Promise<WorktreeCleanupOutcome> {
  return runWorktreeCleanup(stubOpenStreamTransport(), {
    hostId: "host-1",
    paths,
    source: "task_cleanup",
    stopOwnersPaths: new Set(),
  });
}

beforeEach(() => {
  commandMock.commands = [];
  commandMock.callbacks = null;
  commandMock.closeCount = 0;
});

describe("runWorktreeCleanup on a current host", () => {
  it("opens ONE task_cleanup command covering every approved path", async () => {
    const promise = runTaskCleanup(["/wt/a", "/wt/b", "/wt/c"]);

    expect(commandMock.commands).toHaveLength(1);
    const command = commandMock.commands[0];
    expect(command.source).toBe("task_cleanup");
    // A validated UUID: the host's single-flight map rejects anything else, so
    // a shared constant here would collapse distinct cleanups onto one command.
    expect(command.commandId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    // `scripts: null` keeps the host reading each worktree's own committed
    // teardown scripts, as the pre-migration cleanup did.
    expect(command.targets).toEqual([
      { worktreePath: "/wt/a", scripts: null, stopOwners: false },
      { worktreePath: "/wt/b", scripts: null, stopOwners: false },
      { worktreePath: "/wt/c", scripts: null, stopOwners: false },
    ]);

    commandCallbacks().onCommandComplete({
      requestedCount: 3,
      deletedCount: 0,
      failedCount: 3,
    });
    await promise;
  });

  it("preserves task_sweep as distinct durable command provenance", async () => {
    const promise = runWorktreeCleanup(stubOpenStreamTransport(), {
      hostId: "host-1",
      paths: ["/wt/sweep"],
      source: "task_sweep",
      epicId: "epic-1",
      stopOwnersPaths: new Set(),
    });

    expect(commandMock.commands).toHaveLength(1);
    expect(commandMock.commands[0]).toMatchObject({
      source: "task_sweep",
      epicId: "epic-1",
    });
    commandCallbacks().onTargetComplete(
      "/wt/sweep",
      true,
      undefined,
      undefined,
    );
    commandCallbacks().onCommandComplete({
      requestedCount: 1,
      deletedCount: 1,
      failedCount: 0,
    });
    await expect(promise).resolves.toEqual({
      removed: ["/wt/sweep"],
      failed: [],
      uncertain: [],
    });
  });

  it("starts no command at all for an empty approved set", async () => {
    await expect(runTaskCleanup([])).resolves.toEqual({
      removed: [],
      failed: [],
      uncertain: [],
    });
    expect(commandMock.commands).toEqual([]);
  });

  it("tallies per-target outcomes independently of one another", async () => {
    const promise = runTaskCleanup(["/wt/removed", "/wt/declined", "/wt/busy"]);
    reachHost();
    const callbacks = commandCallbacks();
    callbacks.onTargetComplete("/wt/removed", true, undefined, undefined);
    // A decline is `deleted: false`, not a thrown failure - both are failures
    // for the tally, and neither stops its siblings.
    callbacks.onTargetComplete("/wt/declined", false, undefined, undefined);
    callbacks.onTargetFailed("/wt/busy", "worktree is busy", {
      holders: undefined,
      code: undefined,
      inside: undefined,
      errorTail: undefined,
    });
    callbacks.onCommandComplete({
      requestedCount: 3,
      deletedCount: 1,
      failedCount: 2,
    });

    await expect(promise).resolves.toEqual({
      removed: ["/wt/removed"],
      // The host's own words for the thrown failure; fixed copy for the
      // decline, which arrives with no reason string at all.
      failed: [
        { worktreePath: "/wt/declined", reason: DECLINED_REASON },
        { worktreePath: "/wt/busy", reason: "worktree is busy" },
      ],
      uncertain: [],
    });
  });

  it("reports targets the host settled while detached as unconfirmed", async () => {
    const promise = runTaskCleanup(["/wt/seen", "/wt/missed"]);
    reachHost();
    commandCallbacks().onTargetComplete("/wt/seen", true, undefined, undefined);
    // The host does not replay per-target frames to a late observer, so
    // `command.complete` is terminal for anything still open.
    commandCallbacks().onCommandComplete({
      requestedCount: 2,
      deletedCount: 2,
      failedCount: 0,
    });

    await expect(promise).resolves.toEqual({
      removed: ["/wt/seen"],
      failed: [],
      uncertain: ["/wt/missed"],
    });
  });

  it("reports a drop after the command was sent as unconfirmed, without replaying it", async () => {
    const promise = runTaskCleanup(["/wt/a", "/wt/b"]);
    reachHost();
    commandCallbacks().onTargetComplete("/wt/a", true, undefined, undefined);
    commandCallbacks().onConnectionStatus(status("reconnecting", null, true));

    await expect(promise).resolves.toEqual({
      removed: ["/wt/a"],
      failed: [],
      uncertain: ["/wt/b"],
    });
    // Detach, not cancel, and not restart: exactly one command was ever opened,
    // its session was released, and no destructive fallback was started behind
    // the user's back.
    expect(commandMock.commands).toHaveLength(1);
    expect(commandMock.closeCount).toBe(1);
  });

  // The remote carrier reports `open` only with the host's first frame, so a
  // command can be sent and dropped with no `open` at all.
  it("reports a drop after the start was sent, before any frame, as unconfirmed", async () => {
    const promise = runTaskCleanup(["/wt/a"]);
    commandCallbacks().onConnectionStatus(status("connecting", null, false));
    commandCallbacks().onConnectionStatus(status("reconnecting", null, true));

    await expect(promise).resolves.toEqual({
      removed: [],
      failed: [],
      uncertain: ["/wt/a"],
    });
  });

  it("ignores every reconnecting BEFORE the command was sent, with no deadline, and reports the paths failed when the stream enters backoff", async () => {
    vi.useFakeTimers();
    try {
      const promise = runTaskCleanup(["/wt/a"]);
      let settled = false;
      void promise.then(() => {
        settled = true;
      });
      // The subscribe frame never got to a socket, so nothing was attempted and
      // there is nothing uncertain about it; the stream is still dialing.
      commandCallbacks().onConnectionStatus(
        status("reconnecting", null, false),
      );
      commandCallbacks().onConnectionStatus(
        status("reconnecting", null, false),
      );
      await vi.advanceTimersByTimeAsync(LONG_WAIT_MS);
      expect(settled).toBe(false);

      commandCallbacks().onBackoffEntered(false);
      await expect(promise).resolves.toEqual({
        removed: [],
        failed: [{ worktreePath: "/wt/a", reason: NEVER_REACHED_HOST_REASON }],
        uncertain: [],
      });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores the stream entering backoff AFTER the command was sent, and settles it unconfirmed on the later drop", async () => {
    vi.useFakeTimers();
    try {
      const promise = runTaskCleanup(["/wt/a"]);
      let settled = false;
      void promise.then(() => {
        settled = true;
      });
      commandCallbacks().onConnectionStatus(status("connecting", null, true));
      commandCallbacks().onBackoffEntered(true);
      await vi.advanceTimersByTimeAsync(LONG_WAIT_MS);
      expect(settled).toBe(false);

      commandCallbacks().onConnectionStatus(status("reconnecting", null, true));
      await expect(promise).resolves.toEqual({
        removed: [],
        failed: [],
        uncertain: ["/wt/a"],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a close BEFORE the command was sent as failed at once", async () => {
    const promise = runTaskCleanup(["/wt/a"]);
    commandCallbacks().onConnectionStatus(status("closed", null, false));

    await expect(promise).resolves.toEqual({
      removed: [],
      failed: [{ worktreePath: "/wt/a", reason: NEVER_REACHED_HOST_REASON }],
      uncertain: [],
    });
  });

  it("reports a host-rejected command as failed, carrying the host's reason", async () => {
    const promise = runTaskCleanup(["/wt/a", "/wt/b"]);
    reachHost();
    commandCallbacks().onCommandFailed("Worktree service is not ready.");

    await expect(promise).resolves.toEqual({
      removed: [],
      failed: [
        { worktreePath: "/wt/a", reason: "Worktree service is not ready." },
        { worktreePath: "/wt/b", reason: "Worktree service is not ready." },
      ],
      uncertain: [],
    });
  });

  it("logs a host rejection by reason length only, and settles with the full reason", async () => {
    const warn = vi.spyOn(appLogger, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    const hostile = "/Users/ann/secret plan\nforged line";
    const promise = runTaskCleanup(["/wt/a"]);
    reachHost();
    commandCallbacks().onCommandFailed(hostile);

    await expect(promise).resolves.toEqual({
      removed: [],
      failed: [{ worktreePath: "/wt/a", reason: hostile }],
      uncertain: [],
    });
    expect(warn.mock.calls).toEqual([
      [
        "[worktree-cleanup] host rejected the command",
        { hostId: "host-1", reasonChars: hostile.length },
      ],
    ]);
  });

  it("ignores normal startup statuses", async () => {
    const promise = runTaskCleanup(["/wt/a"]);
    commandCallbacks().onConnectionStatus(status("connecting", null, false));
    reachHost();
    commandCallbacks().onTargetComplete("/wt/a", true, undefined, undefined);
    commandCallbacks().onCommandComplete({
      requestedCount: 1,
      deletedCount: 1,
      failedCount: 0,
    });

    await expect(promise).resolves.toEqual({
      removed: ["/wt/a"],
      failed: [],
      uncertain: [],
    });
  });
});

describe("runWorktreeCleanup stopOwners paths", () => {
  it("sends force and normal targets together in one pinned @1.1 command", async () => {
    const promise = runWorktreeCleanup(stubOpenStreamTransport(), {
      hostId: "host-1",
      paths: ["/wt/idle", "/wt/busy"],
      source: "task_sweep",
      epicId: "epic-1",
      stopOwnersPaths: new Set(["/wt/busy"]),
    });

    expect(commandMock.commands).toHaveLength(1);
    expect(commandMock.commands[0]).toMatchObject({
      source: "task_sweep",
      epicId: "epic-1",
      targets: [
        {
          worktreePath: "/wt/idle",
          scripts: null,
          stopOwners: false,
        },
        {
          worktreePath: "/wt/busy",
          scripts: null,
          stopOwners: true,
        },
      ],
    });

    reachHost();
    commandCallbacks().onTargetComplete("/wt/idle", true, undefined, undefined);
    commandCallbacks().onTargetComplete("/wt/busy", true, undefined, undefined);
    commandCallbacks().onCommandComplete({
      requestedCount: 2,
      deletedCount: 2,
      failedCount: 0,
    });

    await expect(promise).resolves.toEqual({
      removed: ["/wt/idle", "/wt/busy"],
      failed: [],
      uncertain: [],
    });
  });
});

describe("runWorktreeCleanup while the host holds the stream", () => {
  it("keeps a command pending through a held reconnect and settles from the frames after a continued open", async () => {
    const promise = runTaskCleanup(["/wt/a", "/wt/b"]);
    commandCallbacks().onConnectionStatus(status("open", null, true));
    commandCallbacks().onTargetComplete("/wt/a", true, undefined, undefined);

    commandCallbacks().onConnectionStatus(status("reconnecting", "held", true));
    commandCallbacks().onConnectionStatus(status("open", "continued", true));
    commandCallbacks().onTargetComplete("/wt/b", true, undefined, undefined);
    commandCallbacks().onCommandComplete({
      requestedCount: 2,
      deletedCount: 2,
      failedCount: 0,
    });

    await expect(promise).resolves.toEqual({
      removed: ["/wt/a", "/wt/b"],
      failed: [],
      uncertain: [],
    });
    expect(commandMock.commands).toHaveLength(1);
  });

  it("settles a command as unconfirmed when the hold ends in a plain reconnect", async () => {
    const promise = runTaskCleanup(["/wt/a", "/wt/b"]);
    commandCallbacks().onConnectionStatus(status("open", null, true));
    commandCallbacks().onTargetComplete("/wt/a", true, undefined, undefined);

    commandCallbacks().onConnectionStatus(status("reconnecting", "held", true));
    commandCallbacks().onConnectionStatus(status("reconnecting", null, true));

    await expect(promise).resolves.toEqual({
      removed: ["/wt/a"],
      failed: [],
      uncertain: ["/wt/b"],
    });
  });
});

describe("runWorktreeCleanup with another worktree inside", () => {
  const LEFT =
    "Left in place because another worktree is inside it. To delete both, open Settings, Worktrees.";
  const inside = {
    worktrees: [
      {
        path: "/wt/a/inner",
        knownToGit: true,
        locked: false,
        commitsStay: true,
        uncommittedFiles: 0,
        mayLose: false,
      },
    ],
    agentsStopped: false,
    teardownRan: false,
  };

  function refuseInside(path: string): void {
    commandCallbacks().onTargetFailed(path, "another worktree is inside", {
      holders: undefined,
      code: "WORKTREE_INSIDE",
      inside,
      errorTail: undefined,
    });
  }

  // Only Settings can show what would be lost, whatever was chosen there.
  it.each(["task_sweep", "task_cleanup"] as const)(
    "%s sends no yes, also with always allow on, and says why the worktree was left",
    async (source) => {
      useAuthStore.setState({
        contextMetadata: { userId: "viewer", username: "viewer" },
      });
      setBotConfirmSkipped("viewer", "inner-worktrees", true);
      onTestFinished(() => {
        setBotConfirmSkipped("viewer", "inner-worktrees", false);
        useAuthStore.setState({ contextMetadata: null });
      });
      const promise = runWorktreeCleanup(stubOpenStreamTransport(), {
        hostId: "host-1",
        paths: ["/wt/a"],
        source,
        stopOwnersPaths: new Set(["/wt/a"]),
      });

      refuseInside("/wt/a");
      commandCallbacks().onCommandComplete({
        requestedCount: 1,
        deletedCount: 0,
        failedCount: 1,
      });

      await expect(promise).resolves.toMatchObject({
        failed: [{ worktreePath: "/wt/a", reason: LEFT }],
      });
      expect(commandMock.commands).toHaveLength(1);
      expect(commandMock.commands[0].targets[0]).not.toHaveProperty(
        "allowInside",
      );
    },
  );

  it.each([
    { left: 0, others: 4, detail: null },
    {
      left: 1,
      others: 3,
      detail:
        "1 left in place because another worktree is inside. To delete it, open Settings, Worktrees.",
    },
    {
      left: 4,
      others: 0,
      detail:
        "4 left in place because another worktree is inside. To delete them, open Settings, Worktrees.",
    },
  ])(
    "counts $left of more than three failures as left for that reason",
    ({ left, others, detail }) => {
      const failed = [
        ...Array.from({ length: left }, (_, index) => ({
          worktreePath: `/wt/left-${index}`,
          reason: LEFT,
        })),
        ...Array.from({ length: others }, (_, index) => ({
          worktreePath: `/wt/other-${index}`,
          reason: "boom",
        })),
      ];

      expect(worktreeCleanupFailureDetail(failed)).toBe(detail);
    },
  );
});
