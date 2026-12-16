import { Profiler } from "react";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatBackupStatusResponse } from "@traycer/protocol/host/epic/chat-backup-status";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { type EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  publishAgentActivity,
  resetAgentActivity,
} from "@/__tests__/agent-activity-harness";
import { useEpicChatBackupStatus } from "@/components/epic-canvas/panels/epic-chat-backup-status";
import { useSampledNow } from "@/lib/relative-time";

const EPIC_ID = "epic-a";
const MINUTE_MS = 60_000;

const mocks = vi.hoisted(() => ({
  data: undefined as ChatBackupStatusResponse | undefined,
  ready: true,
  bound: true,
  noCloudTask: false,
  lastQueryEnabled: undefined as boolean | undefined,
}));

// The Epic SESSION's host, not the app-wide one: the indicator asks
// `epic.chatBackupStatus` about this Epic's publisher, so a retained tab bound
// to one host must not poll another.
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => (mocks.bound ? "host-session" : null),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : { hostId },
}));
vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: (args: { options: { enabled: boolean | undefined } }) => {
    mocks.lastQueryEnabled = args.options.enabled;
    return { data: mocks.data };
  },
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({
    isReady: mocks.ready,
    hasRpcEndpoint: mocks.ready,
    canExecute: mocks.ready,
  }),
}));
// Only the no-cloud-task selector is pinned - the open-epic store context it
// would need for real is the session's, which these tests do not stand up.
// The agent-activity read stays real against the registry the tests DO use.
vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicChatBackupHasNoCloudTask: () => mocks.noCloudTask,
}));
// Pin only the copy formatter. `useSampledNow` remains real because the
// active/idle classification must still compare against the live clock.
vi.mock("@/lib/relative-time", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/relative-time")>()),
  formatRelativeTimestamp: () => "5m ago",
}));
function EpicBackupStatusIndicator(props: { readonly epicId: string }) {
  const status = useEpicChatBackupStatus(props.epicId);
  return status === null ? null : (
    <div role="status" data-severity={status.severity}>
      {status.tooltip}
    </div>
  );
}

describe("useEpicChatBackupStatus", () => {
  beforeEach(() => {
    mocks.data = undefined;
    mocks.ready = true;
    mocks.bound = true;
    mocks.noCloudTask = false;
    mocks.lastQueryEnabled = undefined;
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    __getOpenEpicRegistryForTests().disposeAll();
    resetAgentActivity();
  });

  it.each(["no cloud task", "up-to-date backups"] as const)(
    "does not redraw on a clock tick with %s",
    (dormantCase) => {
      vi.useFakeTimers();
      if (dormantCase === "no cloud task") {
        mocks.noCloudTask = true;
        mocks.data = { chats: [statusRow({ chatId: "chat-local" })] };
      } else {
        mocks.data = { chats: [statusRow({ status: "current" })] };
      }
      const statusRenders = vi.fn();
      const clock = renderHook(useSampledNow);
      render(
        <Profiler id="backup" onRender={statusRenders}>
          <EpicBackupStatusIndicator epicId={EPIC_ID} />
        </Profiler>,
      );
      const before = clock.result.current;
      statusRenders.mockClear();
      act(() => {
        vi.advanceTimersByTime(MINUTE_MS);
      });
      expect(clock.result.current).not.toBe(before);
      expect(statusRenders).not.toHaveBeenCalled();
    },
  );

  it("stays silent on a local-homed epic even while every chat reads behind", () => {
    // On a local home every chat is honestly `behind` forever - there is no
    // cloud task to publish into - so "N chats not backed up" would present a
    // by-design state as an actionable failure. The query is disabled rather
    // than its answer discarded: there is nothing worth polling for.
    mocks.noCloudTask = true;
    mocks.data = {
      chats: [
        statusRow({ chatId: "chat-a" }),
        statusRow({
          chatId: "chat-b",
          halted: { cause: "conflict", since: 1 },
        }),
      ],
    };
    render(<EpicBackupStatusIndicator epicId="epic-a" />);
    expect(screen.queryByRole("status")).toBeNull();
    expect(mocks.lastQueryEnabled).toBe(false);
  });

  it("stays silent when every chat is backed up", () => {
    mocks.data = {
      chats: [statusRow({ status: "current" })],
    };
    render(<EpicBackupStatusIndicator epicId={EPIC_ID} />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows the number behind and when backup last advanced", () => {
    mocks.data = {
      chats: [
        statusRow({ chatId: "chat-a", publishedSeq: 2 }),
        statusRow({ chatId: "chat-b", publishedSeq: 1 }),
      ],
    };
    render(<EpicBackupStatusIndicator epicId={EPIC_ID} />);

    expect(screen.getByRole("status").textContent).toContain(
      "Agent backup behind",
    );
    expect(screen.getByRole("status").textContent).toContain(
      "2 agents not backed up · last backup 5m ago",
    );
  });

  it("names a fork pause instead of reducing it to ordinary lag", () => {
    mocks.data = {
      chats: [
        statusRow({
          halted: { cause: "forked-lineage", since: 3_000 },
        }),
      ],
    };
    render(<EpicBackupStatusIndicator epicId={EPIC_ID} />);

    expect(screen.getByRole("status").textContent).toContain(
      "Agent backup paused on a fork decision",
    );
    expect(screen.getByRole("status").textContent).toContain(
      "1 agent not backed up",
    );
  });

  it("does not claim a current but paused chat is behind", () => {
    mocks.data = {
      chats: [
        statusRow({
          status: "current",
          halted: { cause: "plan-ineligible", since: 3_000 },
        }),
      ],
    };
    render(<EpicBackupStatusIndicator epicId={EPIC_ID} />);

    expect(screen.getByRole("status").textContent).toBe(
      "Agent backup paused by plan",
    );
  });

  it("stays silent when local evidence cannot prove publication lag", () => {
    mocks.data = {
      chats: [
        statusRow({
          durableSeq: 3,
          publishedSeq: null,
          status: "unknown",
          lastPublishedAt: null,
        }),
      ],
    };
    render(<EpicBackupStatusIndicator epicId={EPIC_ID} />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows an unknown halted cause without claiming the chat is behind", () => {
    mocks.data = {
      chats: [
        statusRow({
          durableSeq: null,
          publishedSeq: null,
          status: "unknown",
          halted: { cause: "forked-lineage", since: 3_000 },
          lastPublishedAt: null,
        }),
      ],
    };
    render(<EpicBackupStatusIndicator epicId={EPIC_ID} />);

    expect(screen.getByRole("status").textContent).toBe(
      "Agent backup paused on a fork decision",
    );
  });

  it("prioritizes a failing backup over a simultaneous fork pause", () => {
    mocks.data = {
      chats: [
        statusRow({
          chatId: "chat-fork",
          status: "unknown",
          halted: { cause: "forked-lineage", since: 3_000 },
        }),
        statusRow({
          chatId: "chat-conflict",
          status: "unknown",
          halted: { cause: "conflict", since: 4_000 },
        }),
      ],
    };
    render(<EpicBackupStatusIndicator epicId={EPIC_ID} />);

    expect(screen.getByRole("status").textContent).toBe("Agent backup failing");
  });

  it("does not duplicate the app's offline state", () => {
    mocks.ready = false;
    mocks.data = { chats: [statusRow({})] };
    render(<EpicBackupStatusIndicator epicId={EPIC_ID} />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("stays silent when mounted before the host runtime is bound", () => {
    mocks.bound = false;
    mocks.ready = false;
    mocks.data = { chats: [statusRow({})] };
    render(<EpicBackupStatusIndicator epicId={EPIC_ID} />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  // ── behind is not one state ──────────────────────────────────────────────

  it("reads a streaming chat's lag as ordinary backup work, not a gap", () => {
    // The live defect: the publisher waits for a chat to quiesce, so a chat the
    // user is watching an agent write is `behind` for the whole turn. That must
    // not present as "not backed up".
    mocks.data = { chats: [statusRow({ chatId: "chat-live" })] };
    publishAgentActivity([
      {
        hostId: "host-session",
        byEpic: {
          [EPIC_ID]: { working: ["chat-live"], turn: ["chat-live"] },
        },
      },
    ]);

    render(<EpicBackupStatusIndicator epicId={EPIC_ID} />);

    expect(screen.getByRole("status").textContent).toBe("Backing up agents");
    expect(screen.getByRole("status").textContent).not.toContain(
      "not backed up",
    );
  });

  it("keeps quiet for a chat that only just stopped, with no live session", () => {
    // After a window reopens there is no working set to read, so the projection
    // timestamp is the only thing separating "quiet for a minute" from "quiet
    // for a day". A minute of quiet is still inside the publisher's debounce.
    registerEpicSession([
      chatProjection("chat-recent", Date.now() - 2 * MINUTE_MS),
    ]);
    mocks.data = { chats: [statusRow({ chatId: "chat-recent" })] };

    render(<EpicBackupStatusIndicator epicId={EPIC_ID} />);

    expect(screen.getByRole("status").textContent).toBe("Backing up agents");
  });

  it("refreshes the settling label when a quiet chat crosses the backup threshold", () => {
    vi.useFakeTimers();
    const now = Date.now();
    registerEpicSession([
      chatProjection("chat-settling", now - 44 * MINUTE_MS),
    ]);
    mocks.data = { chats: [statusRow({ chatId: "chat-settling" })] };
    render(<EpicBackupStatusIndicator epicId={EPIC_ID} />);

    expect(screen.getByRole("status").textContent).toBe("Backing up agents");
    act(() => {
      vi.advanceTimersByTime(MINUTE_MS);
    });
    expect(screen.getByRole("status").textContent).toContain(
      "Agent backup behind",
    );
  });

  it("alarms once a behind chat has been idle past the threshold", () => {
    registerEpicSession([
      chatProjection("chat-stale", Date.now() - 90 * MINUTE_MS),
    ]);
    mocks.data = { chats: [statusRow({ chatId: "chat-stale" })] };

    render(<EpicBackupStatusIndicator epicId={EPIC_ID} />);

    expect(screen.getByRole("status").textContent).toContain(
      "Agent backup behind",
    );
    expect(screen.getByRole("status").textContent).toContain(
      "1 agent not backed up",
    );
  });

  it("counts only the idle chats, not the ones still being written", () => {
    registerEpicSession([
      chatProjection("chat-live", Date.now()),
      chatProjection("chat-stale", Date.now() - 90 * MINUTE_MS),
    ]);
    mocks.data = {
      chats: [
        statusRow({ chatId: "chat-live" }),
        statusRow({ chatId: "chat-stale" }),
      ],
    };
    publishAgentActivity([
      {
        hostId: "host-session",
        byEpic: { [EPIC_ID]: { working: ["chat-live"], turn: ["chat-live"] } },
      },
    ]);

    render(<EpicBackupStatusIndicator epicId={EPIC_ID} />);

    expect(screen.getByRole("status").textContent).toContain(
      "1 agent not backed up",
    );
    expect(screen.getByRole("status").textContent).not.toContain(
      "2 agents not backed up",
    );
  });

  it("keeps alarming for a halted chat the user is actively writing", () => {
    // A halt is not a debounce. The publisher has stopped for this chat, so
    // live activity is no reason to soften the report.
    registerEpicSession([chatProjection("chat-live", Date.now())]);
    mocks.data = {
      chats: [
        statusRow({
          chatId: "chat-live",
          halted: { cause: "conflict", since: 3_000 },
        }),
      ],
    };
    publishAgentActivity([
      {
        hostId: "host-session",
        byEpic: { [EPIC_ID]: { working: ["chat-live"], turn: ["chat-live"] } },
      },
    ]);

    render(<EpicBackupStatusIndicator epicId={EPIC_ID} />);

    expect(screen.getByRole("status").textContent).toContain(
      "Agent backup failing",
    );
    expect(screen.getByRole("status").textContent).toContain(
      "1 agent not backed up",
    );
  });

  it("says an oversized halted chat is stopped rather than failing", () => {
    // `too-large` is a BEHIND outcome on the host now - it publishes a bounded
    // prefix. Reaching a halt with this cause means the host could not read the
    // chat's owner from any prefix either, which no retry fixes.
    mocks.data = {
      chats: [
        statusRow({
          status: "unknown",
          halted: { cause: "too-large", since: 3_000 },
        }),
      ],
    };
    render(<EpicBackupStatusIndicator epicId={EPIC_ID} />);

    expect(screen.getByRole("status").textContent).toBe(
      "Agent backup stopped: agent too large",
    );
  });
});

const noopStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

/**
 * A live epic projection holding `chats`. This is where the indicator reads
 * per-chat last-activity from, so a test that wants a chat to look recently
 * (or anciently) written registers one of these.
 */
function registerEpicSession(chats: readonly ChatProjection[]): void {
  const handle = __getOpenEpicRegistryForTests().acquire(EPIC_ID, () =>
    openStoreForTest({
      epicId: EPIC_ID,
      userId: null,
      // The factories go to the COMPOSITION now, not the store:
      // `createOpenEpicStore` stopped constructing a runtime, so a
      // suite that used to hand it a `streamClientFactory` has nothing
      // to hand it. `handle.doc` still resolves because this harness
      // builds the runtime in THIS thread.
      factories: {
        streamClientFactory: noopStreamClientFactory,
        laneSelection: null,
      },
      // Explicit: `null` means this suite never writes, so a write in
      // one that said so fails rather than resolving quietly.
      writeCommand: null,
    }),
  );
  handle.store.setState({
    chats: {
      allIds: chats.map((chat) => chat.id),
      byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
    },
  });
}

function chatProjection(id: string, updatedAt: number): ChatProjection {
  return {
    id,
    title: id,
    parentId: null,
    createdAt: updatedAt,
    updatedAt,
    userId: null,
    ownedByViewer: true,
    hostId: "host-session",
    isTitleEditedByUser: false,
    // Neutral scaffolding: this suite exercises backup-status derivation,
    // not doc residency.
    docResident: false,
    pendingMove: false,
    settings: null,
    archivedAt: null,
  };
}

function statusRow(
  overrides: Partial<ChatBackupStatusResponse["chats"][number]>,
): ChatBackupStatusResponse["chats"][number] {
  return {
    chatId: "chat-a",
    durableSeq: 3,
    publishedSeq: 2,
    status: "behind",
    halted: null,
    lastPublishedAt: 1_000,
    ...overrides,
  };
}
