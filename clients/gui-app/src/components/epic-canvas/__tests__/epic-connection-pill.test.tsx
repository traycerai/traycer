import { memo } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import {
  EpicConnectionStatusDot,
  EpicConnectionStatusLine,
  EpicConnectionStatusReader,
  type EpicConnectionStatus,
} from "@/components/epic-canvas/panels/epic-connection-pill";
import { CLOUD_LINK_GRACE_MS } from "@/components/epic-canvas/panels/use-cloud-link-grace";
import type {
  ArtifactSyncReading,
  EpicSyncPillState,
  EpicWriteCommandAlert,
} from "@/lib/epic-sync-pill-state";
import type { EpicChatBackupStatus } from "@/components/epic-canvas/panels/epic-chat-backup-status";
import type { EpicDurabilityPlane } from "@/components/epic-canvas/panels/epic-durability-plane";
import type { AgentActivityPresenceDegradedReason } from "@/hooks/agent/use-agent-activity-presence-degraded";
import type { CommGraphFeedHealth } from "@/components/epic-canvas/comm-graph/use-comm-graph-feed-health";
import type { RefusedChange } from "@traycer/protocol/host/epic/refused-changes";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";

const mocks = vi.hoisted(() => ({
  useEpicSyncPillState: vi.fn(),
  // Defaults to `open`: most existing tests pin durability/host-visible
  // states that assume the GUI↔host transport is up. A host-link-down test
  // overrides this to `connecting`/`reconnecting` so `useCloudLinkGrace`'s
  // `hostTransportStatus === "open"` gate never applies to it.
  hostTransportStatus: "open" as StreamConnectionStatus,
  chatBackupStatus: null as EpicChatBackupStatus | null,
  presenceDegraded: null as AgentActivityPresenceDegradedReason | null,
  terminalCoverage: null as
    | "partial-serving-host"
    | "complete-fleet"
    | "complete-local"
    | null,
  terminalCapability: {
    status: "capable",
    schemaVersion: { major: 2, minor: 1 },
  },
  commGraphFeedHealth: null as CommGraphFeedHealth | null,
  writeCommandAlert: null as EpicWriteCommandAlert | null,
  refusedChanges: [] as RefusedChange[],
  outboundSyncBlocked: false,
  liveUpdatesDelayed: false,
  artifactSyncReading: null as ArtifactSyncReading | null,
  durability: null as EpicDurabilityPlane | null,
}));

vi.mock("@/hooks/agent/use-agent-activity-presence-degraded", () => ({
  useAgentActivityPresenceDegraded: () => mocks.presenceDegraded,
}));

vi.mock("@/lib/epic-selectors", () => ({
  useEpicSyncPillState: mocks.useEpicSyncPillState,
  // Mirrors the derivation contract instead of a hand-set flag: every state
  // that REQUIRES a genuine cloud frame this cycle implies the evidence bit,
  // and `connected`/`syncing` default to the handshake-only (no-evidence)
  // reading these tests exercise.
  useEpicHasFreshCloudSyncStatus: (): boolean => {
    const state = mocks.useEpicSyncPillState() as EpicSyncPillState;
    return (
      state === "synced" ||
      state === "hostPending" ||
      state === "offlineWithUnsavedChanges" ||
      state === "offlineWithHostPending" ||
      state === "offlineChangesSavedLocally"
    );
  },
  useEpicWriteCommandAlert: () => mocks.writeCommandAlert,
  useEpicRefusedChanges: () => mocks.refusedChanges,
  useEpicOutboundSyncBlocked: () => mocks.outboundSyncBlocked,
  useEpicLiveUpdatesDelayed: () => mocks.liveUpdatesDelayed,
  useEpicHostTransportStatus: () => mocks.hostTransportStatus,
  useEpicArtifactSyncReading: () => mocks.artifactSyncReading,
}));
vi.mock("@/components/epic-canvas/panels/epic-chat-backup-status", () => ({
  useEpicChatBackupStatus: () => mocks.chatBackupStatus,
}));
vi.mock(
  "@/components/epic-canvas/comm-graph/use-comm-graph-feed-health",
  () => ({
    useCommGraphFeedHealth: () => mocks.commGraphFeedHealth,
  }),
);
vi.mock("@/components/epic-canvas/hooks/use-canvas-host-id", () => ({
  useCanvasHostId: () => "host-a",
}));
vi.mock("@/hooks/terminal/use-plain-terminal-authority", () => ({
  useHostPlainTerminalAuthority: () => ({
    hostId: "host-a",
    coverage: mocks.terminalCoverage,
    capability: mocks.terminalCapability,
  }),
}));

const OFFLINE_COPY =
  "Disconnected. Unsent changes stay in this window until it reconnects — keep it open.";
const OFFLINE_UNSAVED_TOOLTIP =
  "Offline, and some recent changes are still being saved. Keep this window open.";

let latestStatus: EpicConnectionStatus | null = null;

function StatusHarness() {
  return (
    <EpicConnectionStatusReader epicId="epic-a" durability={mocks.durability}>
      {(status) => {
        return (
          <>
            <EpicConnectionStatusLine status={status} />
            <EpicConnectionStatusDot
              severity={status.severity}
              className=""
              testId="status-dot"
            />
            <span
              role="status"
              aria-live="polite"
              ref={(node) => {
                latestStatus = node === null ? null : status;
              }}
            >
              {status.announcement ?? ""}
            </span>
          </>
        );
      }}
    </EpicConnectionStatusReader>
  );
}

function renderStatus(state: EpicSyncPillState) {
  mocks.useEpicSyncPillState.mockReturnValue(state);
  return render(<StatusHarness />);
}

function readStatus(): EpicConnectionStatus {
  if (latestStatus === null) {
    throw new Error("EpicConnectionStatusReader did not render");
  }
  return latestStatus;
}

describe("<EpicConnectionStatusReader />", () => {
  afterEach(() => {
    cleanup();
    latestStatus = null;
    vi.clearAllMocks();
    vi.useRealTimers();
    mocks.hostTransportStatus = "open";
    mocks.chatBackupStatus = null;
    mocks.presenceDegraded = null;
    mocks.durability = null;
    mocks.terminalCoverage = null;
    mocks.terminalCapability = {
      status: "capable",
      schemaVersion: { major: 2, minor: 1 },
    };
    mocks.commGraphFeedHealth = null;
    mocks.writeCommandAlert = null;
    mocks.refusedChanges = [];
    mocks.outboundSyncBlocked = false;
    mocks.liveUpdatesDelayed = false;
    mocks.artifactSyncReading = null;
  });

  it("reads the settled synced state with steady severity, green dot, and synced sentence", () => {
    vi.useFakeTimers();
    renderStatus("synced");

    act(() => {
      vi.advanceTimersByTime(750);
    });

    const status = readStatus();
    expect(status.text).toBe("All changes synced");
    expect(status.severity).toBe("steady");
    expect(status.sentences).toEqual(["All changes synced"]);
    expect(status.announcement).toBeNull();
    expect(screen.getByTestId("status-dot").className).toContain("bg-success");
    expect(
      screen
        .getByTestId("epic-connection-status")
        .getAttribute("data-severity"),
    ).toBe("steady");
    expect(screen.getByTestId("epic-connection-status").textContent).toBe(
      "All changes synced",
    );
  });

  it("renders connecting as a warning immediately on a host-link drop", () => {
    mocks.hostTransportStatus = "connecting";
    renderStatus("connecting");

    const status = readStatus();
    expect(status.text).toBe("Connecting…");
    expect(status.severity).toBe("warning");
    expect(status.sentences).toEqual(["Connecting to server"]);
    expect(screen.getByTestId("status-dot").className).toContain("bg-warning");
    expect(screen.getByText("Connecting…")).not.toBeNull();
    expect(screen.getByText("Connecting to server")).not.toBeNull();
    expect(screen.queryByText("Reconnecting…")).toBeNull();
  });

  it("redraws a consumer of the status only when what it says changes", () => {
    const drawn = vi.fn<(text: string) => void>();
    const Consumer = memo(function Consumer(props: {
      readonly status: EpicConnectionStatus;
    }) {
      drawn(props.status.text);
      return null;
    });
    const tree = () => (
      <EpicConnectionStatusReader epicId="epic-a" durability={null}>
        {(status) => <Consumer status={status} />}
      </EpicConnectionStatusReader>
    );
    mocks.hostTransportStatus = "connecting";
    mocks.useEpicSyncPillState.mockReturnValue("connecting");
    const view = render(tree());
    expect(drawn.mock.calls).toEqual([["Connecting…"]]);

    view.rerender(tree());
    expect(drawn.mock.calls).toEqual([["Connecting…"]]);

    mocks.hostTransportStatus = "reconnecting";
    mocks.useEpicSyncPillState.mockReturnValue("reconnecting");
    view.rerender(tree());

    expect(drawn.mock.calls).toEqual([["Connecting…"], ["Reconnecting…"]]);
  });

  it("renders reconnecting as a warning immediately on a host-link drop", () => {
    mocks.hostTransportStatus = "reconnecting";
    renderStatus("reconnecting");

    const status = readStatus();
    expect(status.text).toBe("Reconnecting…");
    expect(status.severity).toBe("warning");
    expect(status.sentences).toEqual(["Reconnecting to server"]);
    expect(screen.getByTestId("status-dot").className).toContain("bg-warning");
  });

  describe("stalled-link escalation (60s)", () => {
    it("reads Reconnecting… before the escalation threshold, with a silent status region", () => {
      vi.useFakeTimers();
      mocks.hostTransportStatus = "reconnecting";
      renderStatus("reconnecting");

      expect(readStatus().text).toBe("Reconnecting…");
      expect(readStatus().announcement).toBeNull();
      expect(screen.getByRole("status").textContent).toBe("");

      act(() => {
        vi.advanceTimersByTime(59_000);
      });

      expect(readStatus().text).toBe("Reconnecting…");
      expect(readStatus().announcement).toBeNull();
      expect(screen.getByRole("status").textContent).toBe("");
    });

    it("escalates to Still reconnecting… at 60s and announces it through role=status", () => {
      vi.useFakeTimers();
      mocks.hostTransportStatus = "reconnecting";
      renderStatus("reconnecting");

      act(() => {
        vi.advanceTimersByTime(60_000);
      });

      const escalated =
        "Still reconnecting. This keeps retrying on its own — unsent changes stay in this window, so keep it open.";
      expect(readStatus().text).toBe("Still reconnecting…");
      expect(readStatus().sentences).toEqual([escalated]);
      expect(readStatus().announcement).toBe(escalated);
      expect(screen.getByRole("status").textContent).toBe(escalated);
    });

    it("resets the escalation clock once the link recovers, staying silent on a fresh reconnect", () => {
      vi.useFakeTimers();
      mocks.hostTransportStatus = "reconnecting";
      const { rerender } = renderStatus("reconnecting");

      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      expect(readStatus().text).toBe("Still reconnecting…");

      mocks.useEpicSyncPillState.mockReturnValue("synced");
      rerender(<StatusHarness />);
      mocks.useEpicSyncPillState.mockReturnValue("reconnecting");
      rerender(<StatusHarness />);

      expect(readStatus().text).toBe("Reconnecting…");
      expect(readStatus().announcement).toBeNull();
      expect(screen.getByRole("status").textContent).toBe("");
    });
  });

  describe("cloud-only grace (15s)", () => {
    it("reads quiet saving for 14_999ms, then warning Reconnecting at 15_000, with a silent announcement throughout the grace", () => {
      vi.useFakeTimers();
      mocks.hostTransportStatus = "open";
      renderStatus("reconnecting");

      expect(readStatus().text).toBe("Saving changes");
      expect(readStatus().severity).toBe("activity");
      expect(readStatus().announcement).toBeNull();
      expect(screen.getByRole("status").textContent).toBe("");

      act(() => {
        vi.advanceTimersByTime(14_999);
      });
      expect(readStatus().text).toBe("Saving changes");
      expect(readStatus().severity).toBe("activity");
      expect(readStatus().announcement).toBeNull();

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(readStatus().text).toBe("Reconnecting…");
      expect(readStatus().severity).toBe("warning");
      expect(screen.getByTestId("status-dot").className).toContain(
        "bg-warning",
      );
    });
  });

  it("reads offline as danger with disconnect copy and no durability promise", () => {
    renderStatus("offline");

    const status = readStatus();
    expect(status.text).toBe("Offline");
    expect(status.severity).toBe("danger");
    expect(status.sentences).toEqual([OFFLINE_COPY]);
    expect(status.announcement).toBe(OFFLINE_COPY);
    expect(status.sentences[0]).not.toContain("will sync");
    expect(screen.getByTestId("status-dot").className).toContain(
      "bg-destructive",
    );
  });

  it("keeps normal renderer-to-host saving quiet and makes no synced claim", () => {
    renderStatus("syncing");

    const status = readStatus();
    expect(status.text).toBe("Saving changes");
    expect(status.severity).toBe("activity");
    expect(status.sentences).toEqual(["Saving changes"]);
    expect(status.announcement).toBeNull();
    expect(screen.getByTestId("status-dot").className).toContain(
      "bg-muted-foreground",
    );
    expect(screen.getByTestId("status-dot").className).not.toContain(
      "bg-success",
    );
  });

  it("says the task is loading again, quietly and with no claim about saving", () => {
    renderStatus("reloading");

    const status = readStatus();
    expect(status.text).toBe("Loading the task again");
    expect(status.severity).toBe("activity");
    expect(status.sentences).toEqual(["Loading the task again"]);
    expect(status.announcement).toBeNull();
    expect(screen.queryByText("Saving changes")).toBeNull();
    expect(screen.getByTestId("status-dot").className).toContain(
      "bg-muted-foreground",
    );
  });

  it("keeps steady green severity for a task stored only on this host", () => {
    renderStatus("storedLocally");

    const status = readStatus();
    expect(status.text).toBe("Saved. Not synced yet.");
    expect(status.severity).toBe("steady");
    expect(status.sentences).toEqual(["Saved. Not synced yet."]);
    expect(screen.getByTestId("status-dot").className).toContain("bg-success");
  });

  it("keeps ordinary host-pending churn at quiet activity", () => {
    renderStatus("hostPending");

    const status = readStatus();
    expect(status.text).toBe("Saving changes");
    expect(status.severity).toBe("activity");
    expect(status.announcement).toBeNull();
  });

  it("reports active chat backup when the artifact leg is synced", () => {
    vi.useFakeTimers();
    mocks.chatBackupStatus = {
      severity: "activity",
      tooltip: "Backing up agents",
      ariaLabel: "Backing up agents",
    };
    renderStatus("synced");
    act(() => {
      vi.advanceTimersByTime(750);
    });

    const status = readStatus();
    expect(status.sentences).toEqual(["Backing up agents"]);
    expect(status.severity).toBe("activity");
  });

  it("turns to warning and announces when chat backup is failing", () => {
    mocks.chatBackupStatus = {
      severity: "warning",
      tooltip: "Agent backup failing · 1 agent not backed up",
      ariaLabel: "Agent backup failing · 1 agent not backed up",
    };
    renderStatus("syncing");

    const status = readStatus();
    expect(status.severity).toBe("warning");
    expect(status.text).toBe("Agent backup failing · 1 agent not backed up");
    expect(status.sentences).toEqual([
      "Agent backup failing · 1 agent not backed up",
    ]);
    expect(status.announcement).toBe(
      "Agent backup failing · 1 agent not backed up",
    );
    expect(screen.getByTestId("status-dot").className).toContain("bg-warning");
    expect(screen.getByRole("status").textContent).toBe(
      "Agent backup failing · 1 agent not backed up",
    );
  });

  it("turns warning for sustained remote-terminal catalog degradation without flashing during the local-first frame", () => {
    vi.useFakeTimers();
    mocks.terminalCoverage = "partial-serving-host";
    renderStatus("hostPending");

    expect(readStatus().severity).toBe("activity");

    act(() => {
      vi.advanceTimersByTime(749);
    });
    expect(readStatus().severity).toBe("activity");

    act(() => {
      vi.advanceTimersByTime(1);
    });

    const catalogCopy =
      "Remote terminal discovery is unavailable. Showing terminals from this host only. It will recover automatically.";
    const status = readStatus();
    expect(status.severity).toBe("warning");
    expect(status.text).toBe(catalogCopy);
    expect(status.sentences).toEqual([catalogCopy]);
    expect(status.announcement).toBe(catalogCopy);
    expect(screen.getByTestId("status-dot").className).toContain("bg-warning");
  });

  it("leads with the highest-priority plane and lists every other degraded plane in sentences and announcement", () => {
    vi.useFakeTimers();
    mocks.terminalCoverage = "partial-serving-host";
    mocks.presenceDegraded = "cloud-down";
    renderStatus("hostPending");
    act(() => {
      vi.advanceTimersByTime(750);
    });

    const catalogCopy =
      "Remote terminal discovery is unavailable. Showing terminals from this host only. It will recover automatically.";
    const presenceCopy =
      "This device can’t reach the cloud right now, so agents on other devices may show as idle. Agents on this device are live.";
    const status = readStatus();
    expect(status.text).toBe(catalogCopy);
    expect(status.sentences).toEqual([catalogCopy, presenceCopy]);
    expect(status.announcement).toBe(`${catalogCopy} ${presenceCopy}`);
    expect(screen.getByTestId("epic-connection-status").textContent).toContain(
      catalogCopy,
    );
    expect(screen.getByTestId("epic-connection-status").textContent).toContain(
      presenceCopy,
    );
  });

  it("does not list a merely busy plane beside a degraded one", () => {
    mocks.chatBackupStatus = {
      severity: "activity",
      tooltip: "Backing up agents",
      ariaLabel: "Backing up agents",
    };
    mocks.commGraphFeedHealth = {
      severity: "warning",
      tooltip: "Communication graph feed: reconnecting…",
      ariaLabel: "Communication graph feed: reconnecting…",
    };
    renderStatus("synced");

    const status = readStatus();
    expect(status.text).toBe("Communication graph feed: reconnecting…");
    expect(status.sentences).toEqual([
      "Communication graph feed: reconnecting…",
    ]);
  });

  it("does not report a fleet outage for a local-only RC host", () => {
    vi.useFakeTimers();
    mocks.terminalCoverage = "partial-serving-host";
    mocks.terminalCapability = {
      status: "capable",
      schemaVersion: { major: 1, minor: 0 },
    };
    renderStatus("hostPending");

    act(() => {
      vi.advanceTimersByTime(750);
    });

    expect(readStatus().severity).toBe("activity");
    expect(readStatus().text).toBe("Saving changes");
  });

  it("selects the highest severity across artifact sync and chat backup and keeps both sentences", () => {
    mocks.chatBackupStatus = {
      severity: "warning",
      tooltip: "Agent backup failing · 1 agent not backed up",
      ariaLabel: "Agent backup failing · 1 agent not backed up",
    };
    renderStatus("offline");

    const status = readStatus();
    expect(status.severity).toBe("danger");
    expect(status.text).toBe("Offline");
    expect(screen.getByTestId("status-dot").className).toContain(
      "bg-destructive",
    );
    expect(status.sentences).toEqual([
      OFFLINE_COPY,
      "Agent backup failing · 1 agent not backed up",
    ]);
  });

  it("keeps artifact status first when warning severities tie", () => {
    mocks.chatBackupStatus = {
      severity: "warning",
      tooltip: "Agent backup failing · 1 agent not backed up",
      ariaLabel: "Agent backup failing · 1 agent not backed up",
    };
    mocks.hostTransportStatus = "connecting";
    renderStatus("connecting");

    const status = readStatus();
    expect(status.text).toBe("Connecting…");
    expect(status.sentences).toEqual([
      "Connecting to server",
      "Agent backup failing · 1 agent not backed up",
    ]);
  });

  const COMM_GRAPH_HEALTH: CommGraphFeedHealth = {
    severity: "warning",
    tooltip: "Communication graph feed: reconnecting…",
    ariaLabel: "Communication graph feed: reconnecting…",
  };

  it("reports comm-graph feed health as warning when nothing else is degraded", () => {
    mocks.commGraphFeedHealth = COMM_GRAPH_HEALTH;
    renderStatus("synced");

    const status = readStatus();
    expect(status.severity).toBe("warning");
    expect(status.text).toBe(COMM_GRAPH_HEALTH.tooltip);
    expect(status.sentences).toEqual([COMM_GRAPH_HEALTH.tooltip]);
    expect(screen.getByTestId("status-dot").className).toContain("bg-warning");
  });

  it("keeps the artifact indicator when it is danger and the comm-graph feed is only a warning", () => {
    mocks.commGraphFeedHealth = COMM_GRAPH_HEALTH;
    renderStatus("offline");

    expect(readStatus().severity).toBe("danger");
    expect(readStatus().text).toBe("Offline");
  });

  it("keeps chat backup first when it ties with the comm-graph feed", () => {
    mocks.chatBackupStatus = {
      severity: "warning",
      tooltip: "Agent backup failing · 1 agent not backed up",
      ariaLabel: "Agent backup failing · 1 agent not backed up",
    };
    mocks.commGraphFeedHealth = COMM_GRAPH_HEALTH;
    renderStatus("syncing");

    expect(readStatus().text).toBe(
      "Agent backup failing · 1 agent not backed up",
    );
    expect(readStatus().sentences).toEqual([
      "Agent backup failing · 1 agent not backed up",
      COMM_GRAPH_HEALTH.tooltip,
    ]);
  });

  it("shows the unsafe overlap warning immediately, with no cloud-only grace", () => {
    vi.useFakeTimers();
    renderStatus("offlineWithUnsavedChanges");

    const status = readStatus();
    expect(status.text).toBe("Offline — saving changes…");
    expect(status.severity).toBe("warning");
    expect(status.sentences).toEqual([OFFLINE_UNSAVED_TOOLTIP]);
    expect(status.announcement).toBe(
      "Offline. Some recent changes are still being saved. Keep this window open.",
    );
    expect(status.announcement).not.toMatch(
      /\bcloud\b|\blocally\b|this device/i,
    );
    expect(OFFLINE_UNSAVED_TOOLTIP).not.toMatch(
      /\bcloud\b|\blocally\b|this device/i,
    );
  });

  it("shows host-pending offline work immediately, without claiming it is durable", () => {
    vi.useFakeTimers();
    renderStatus("offlineWithHostPending");

    const offlineWithHostPendingTooltip =
      "Offline. Pending changes are still being processed on the host serving this task; keep that host running.";
    const status = readStatus();
    expect(status.text).toBe("Offline — changes pending");
    expect(status.severity).toBe("warning");
    expect(status.sentences).toEqual([offlineWithHostPendingTooltip]);
    expect(status.announcement).toBe(offlineWithHostPendingTooltip);
    expect(offlineWithHostPendingTooltip).not.toMatch(
      /\bcloud\b|\blocally\b|this device/i,
    );
    expect(screen.getByTestId("status-dot").className).toContain("bg-warning");
  });

  it("keeps every unprotected string prospective — the state is reached with nothing typed", () => {
    vi.useFakeTimers();
    renderStatus("unprotected");

    const unprotectedTooltip =
      "Offline. Anything you edit now is not backed up and exists only in this window. Reconnect, or copy anything you cannot lose.";
    const status = readStatus();
    expect(status.text).toBe("Offline — new edits not backed up");
    expect(status.severity).toBe("danger");
    expect(status.sentences).toEqual([unprotectedTooltip]);
    expect(status.announcement).toBe(
      "Offline. Anything you edit now is not backed up and exists only in this window; it is lost if the window closes.",
    );
    for (const copy of [
      status.text,
      status.sentences[0],
      status.announcement ?? "",
    ]) {
      expect(copy).not.toContain("Recent changes");
      expect(copy).not.toContain("changes not saved");
      expect(copy).not.toContain("changes are");
    }
  });

  it("renders neutral Connected without a synced or durability assertion", () => {
    renderStatus("connected");

    const status = readStatus();
    expect(status.text).toBe("Connected");
    expect(status.severity).toBe("activity");
    expect(status.sentences).toEqual(["Connected"]);
    expect(status.announcement).toBeNull();
  });

  it("reports a blocked outbound sync as danger beside a connected pill", () => {
    mocks.outboundSyncBlocked = true;
    renderStatus("connected");

    const status = readStatus();
    expect(status.severity).toBe("danger");
    expect(status.text).toBe("Changes couldn't be saved");
    expect(screen.getByTestId("status-dot").className).toContain(
      "bg-destructive",
    );
  });

  describe("changes refused after they had been accepted", () => {
    function refused(id: string, name: string | null): RefusedChange {
      return { id, name, commentText: null };
    }

    it("says Change not saved with the name of the change, and announces it", () => {
      mocks.refusedChanges = [refused("c1", "Auth Spec")];
      renderStatus("connected");

      const sentence =
        "Your change to “Auth Spec” was refused and has not been saved.";
      const status = readStatus();
      expect(status.severity).toBe("danger");
      expect(status.text).toBe("Change not saved");
      expect(status.sentences).toEqual([sentence]);
      expect(status.announcement).toBe(sentence);
    });

    it("counts several, names each thing once and at most three", () => {
      mocks.refusedChanges = [
        refused("c1", "A"),
        refused("c2", "A"),
        refused("c3", null),
        refused("c4", "B"),
      ];
      const { rerender } = renderStatus("connected");
      expect(readStatus().sentences).toEqual([
        "4 of your changes to “A”, “B” were refused and have not been saved.",
      ]);

      mocks.refusedChanges = ["A", "B", "C", "D"].map((name) =>
        refused(name, name),
      );
      rerender(<StatusHarness />);
      expect(readStatus().sentences).toEqual([
        "4 of your changes to “A”, “B”, “C”, and more were refused and have not been saved.",
      ]);
    });

    it("says it without a name when the host has none", () => {
      mocks.refusedChanges = [refused("c1", null)];
      renderStatus("connected");
      expect(readStatus().sentences).toEqual([
        "Your change was refused and has not been saved.",
      ]);
    });

    it("stays beside a write that was refused at once", () => {
      mocks.writeCommandAlert = "rejected";
      mocks.refusedChanges = [refused("c1", "Auth Spec")];
      renderStatus("connected");
      expect(readStatus().text).toBe("Change not saved");
      expect(readStatus().sentences).toHaveLength(2);
    });
  });

  describe("delayed live updates", () => {
    const DELAYED = "Live updates delayed — checking periodically.";

    it("stays quiet until the cloud-link grace passes, then shows a dot-only warning", () => {
      vi.useFakeTimers();
      mocks.liveUpdatesDelayed = true;
      renderStatus("synced");
      act(() => {
        vi.advanceTimersByTime(750);
      });
      expect(readStatus().severity).toBe("steady");
      expect(readStatus().sentences).not.toContain(DELAYED);

      act(() => {
        vi.advanceTimersByTime(CLOUD_LINK_GRACE_MS);
      });
      const status = readStatus();
      expect(status.severity).toBe("warning");
      expect(status.text).toBe(DELAYED);
      expect(status.sentences).toEqual([DELAYED]);
      expect(screen.getByTestId("status-dot").className).toContain(
        "bg-warning",
      );
    });

    it.each(["offlineChangesSavedLocally", "reconnecting"] as const)(
      "stays silent while the pill already names a down link (%s)",
      (state) => {
        vi.useFakeTimers();
        mocks.liveUpdatesDelayed = true;
        renderStatus(state);
        act(() => {
          vi.advanceTimersByTime(CLOUD_LINK_GRACE_MS * 2);
        });
        expect(readStatus().sentences).not.toContain(DELAYED);
      },
    );
  });

  it("holds offlineChangesSavedLocally for the 15s cloud grace before warning", () => {
    vi.useFakeTimers();
    renderStatus("offlineChangesSavedLocally");
    expect(readStatus().text).toBe("Saving changes");
    expect(readStatus().severity).toBe("activity");

    act(() => {
      vi.advanceTimersByTime(15_000);
    });

    const sentence =
      "Offline. Your changes are saved and sync when the connection is back.";
    const status = readStatus();
    expect(status.text).toBe("Offline — changes saved");
    expect(status.severity).toBe("warning");
    expect(status.sentences).toEqual([sentence]);
    expect(status.announcement).toBe(sentence);
    expect(sentence).not.toMatch(/\bcloud\b|\blocally\b|this device/i);
    expect(screen.getByTestId("status-dot").className).toContain(
      "rounded-full",
    );
    expect(screen.getByTestId("status-dot").className).toContain("bg-warning");
  });

  describe("settle behavior (750ms hold before claiming synced)", () => {
    it("says one thing while the synced claim is held, then says it is synced", () => {
      vi.useFakeTimers();
      renderStatus("synced");

      expect(readStatus().text).toBe("Saving changes");
      expect(readStatus().severity).toBe("activity");
      expect(readStatus().sentences).toEqual(["Saving changes"]);

      act(() => {
        vi.advanceTimersByTime(750);
      });
      expect(readStatus().text).toBe("All changes synced");
      expect(readStatus().severity).toBe("steady");
      expect(readStatus().sentences).toEqual(["All changes synced"]);
    });

    it("flips syncing -> synced only after holding for 750ms", () => {
      vi.useFakeTimers();
      const { rerender } = renderStatus("syncing");
      expect(readStatus().text).toBe("Saving changes");

      mocks.useEpicSyncPillState.mockReturnValue("synced");
      rerender(<StatusHarness />);

      expect(readStatus().text).toBe("Saving changes");
      expect(readStatus().severity).toBe("activity");
      expect(readStatus().sentences).toEqual(["Saving changes"]);

      act(() => {
        vi.advanceTimersByTime(750);
      });

      expect(readStatus().text).toBe("All changes synced");
      expect(readStatus().severity).toBe("steady");
    });

    it("never settles to synced for a synced window shorter than the settle delay", () => {
      vi.useFakeTimers();
      const { rerender } = renderStatus("syncing");

      mocks.useEpicSyncPillState.mockReturnValue("synced");
      rerender(<StatusHarness />);

      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(readStatus().text).toBe("Saving changes");
      expect(readStatus().severity).toBe("activity");

      mocks.useEpicSyncPillState.mockReturnValue("syncing");
      rerender(<StatusHarness />);
      expect(readStatus().sentences).toEqual(["Saving changes"]);

      // The abandoned settle timer from the earlier synced window must not
      // fire later and flash the stale claim.
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(readStatus().text).toBe("Saving changes");
      expect(readStatus().sentences).toEqual(["Saving changes"]);
    });

    it.each<EpicSyncPillState>([
      "syncing",
      "hostPending",
      "offlineWithUnsavedChanges",
      "offlineWithHostPending",
      "connected",
      "offline",
      "offlineChangesSavedLocally",
    ])(
      "one-directional guard: from a displayed synced, a derived %s shows immediately with no timer advance at all",
      (nextState) => {
        vi.useFakeTimers();
        mocks.hostTransportStatus = "reconnecting";
        const { rerender } = renderStatus("synced");
        act(() => {
          vi.advanceTimersByTime(750);
        });
        expect(readStatus().text).toBe("All changes synced");
        expect(readStatus().severity).toBe("steady");

        mocks.useEpicSyncPillState.mockReturnValue(nextState);
        rerender(<StatusHarness />);

        expect(readStatus().text).not.toBe("All changes synced");
        expect(readStatus().severity).not.toBe("steady");
      },
    );
  });

  describe("agent-activity presence degraded", () => {
    const PRESENCE_DEGRADED_ARIA =
      "Live agent activity is unavailable. Agent status may be stale or unknown until it reconnects.";
    const CLOUD_DOWN_ARIA =
      "This device can’t reach the cloud right now, so agents on other devices may show as idle. Agents on this device are live.";

    it("shows the amber agent-activity warning over a synced artifact state", () => {
      vi.useFakeTimers();
      mocks.presenceDegraded = "stream-down";
      renderStatus("synced");

      act(() => {
        vi.advanceTimersByTime(750);
      });

      const status = readStatus();
      expect(status.text).toBe("Agent status may be stale");
      expect(status.severity).toBe("warning");
      expect(status.sentences).toEqual([PRESENCE_DEGRADED_ARIA]);
      expect(status.announcement).toBe(PRESENCE_DEGRADED_ARIA);
      expect(screen.getByTestId("status-dot").className).toContain(
        "bg-warning",
      );
    });

    it("loses to an artifact-sync warning like reconnecting", () => {
      mocks.presenceDegraded = "stream-down";
      mocks.hostTransportStatus = "reconnecting";
      renderStatus("reconnecting");

      expect(readStatus().text).toBe("Reconnecting…");
      expect(readStatus().sentences).toEqual([
        "Reconnecting to server",
        PRESENCE_DEGRADED_ARIA,
      ]);
    });

    it("loses to a chat-backup warning", () => {
      mocks.presenceDegraded = "stream-down";
      mocks.chatBackupStatus = {
        severity: "warning",
        tooltip: "Agent backup failing · 1 agent not backed up",
        ariaLabel: "Agent backup failing · 1 agent not backed up",
      };
      renderStatus("synced");

      expect(readStatus().text).toBe(
        "Agent backup failing · 1 agent not backed up",
      );
    });

    it("shows the cloud-down amber warning over a synced artifact state", () => {
      vi.useFakeTimers();
      mocks.presenceDegraded = "cloud-down";
      renderStatus("synced");

      act(() => {
        vi.advanceTimersByTime(750);
      });

      const status = readStatus();
      expect(status.text).toBe("Remote agent status unavailable");
      expect(status.severity).toBe("warning");
      expect(status.sentences).toEqual([CLOUD_DOWN_ARIA]);
      expect(status.announcement).toBe(CLOUD_DOWN_ARIA);
      expect(screen.getByTestId("status-dot").className).toContain(
        "bg-warning",
      );
    });
  });

  describe("write-command alert (input v)", () => {
    const REJECTED_MESSAGE =
      "A recent change was refused and has not been applied. Make it again to retry.";
    const SUPERSEDED_MESSAGE =
      "A newer change from another device replaced a recent change of yours. Make it again if you still want it.";
    const OUTCOME_UNKNOWN_MESSAGE =
      "A recent change was sent but its result is unknown, so it may not have been applied. It settles on its own once the server confirms.";

    it("a rejected write is danger and announced while the artifact leg reads synced", () => {
      mocks.writeCommandAlert = "rejected";
      renderStatus("synced");

      const status = readStatus();
      expect(status.text).toBe("Change not saved");
      expect(status.severity).toBe("danger");
      expect(status.sentences).toEqual([REJECTED_MESSAGE]);
      expect(status.announcement).toBe(REJECTED_MESSAGE);
      expect(screen.getByTestId("status-dot").className).toContain(
        "bg-destructive",
      );
      expect(screen.getByRole("status").textContent).toBe(REJECTED_MESSAGE);
    });

    it("a superseded write is warning while the artifact leg reads synced", () => {
      mocks.writeCommandAlert = "superseded";
      renderStatus("synced");

      const status = readStatus();
      expect(status.text).toBe("Change replaced");
      expect(status.severity).toBe("warning");
      expect(status.sentences).toEqual([SUPERSEDED_MESSAGE]);
      expect(status.announcement).toBe(SUPERSEDED_MESSAGE);
      expect(screen.getByTestId("status-dot").className).toContain(
        "bg-warning",
      );
    });

    it("an outcomeUnknown write outranks a busy artifact syncing state", () => {
      mocks.writeCommandAlert = "outcomeUnknown";
      renderStatus("syncing");

      const status = readStatus();
      expect(status.text).toBe("Change may not be saved");
      expect(status.severity).toBe("warning");
      expect(status.sentences).toEqual([OUTCOME_UNKNOWN_MESSAGE]);
      expect(status.announcement).toBe(OUTCOME_UNKNOWN_MESSAGE);
    });

    it("a rejected write is not hidden behind a down link - both ride sentences and announcement", () => {
      mocks.writeCommandAlert = "rejected";
      renderStatus("offline");

      const status = readStatus();
      expect(status.text).toBe("Offline");
      expect(status.severity).toBe("danger");
      expect(status.sentences).toEqual([OFFLINE_COPY, REJECTED_MESSAGE]);
      expect(status.announcement).toBe(`${OFFLINE_COPY} ${REJECTED_MESSAGE}`);
    });

    it("a null alert changes nothing for synced and offline states", () => {
      vi.useFakeTimers();
      mocks.writeCommandAlert = null;
      const { rerender } = renderStatus("synced");
      act(() => {
        vi.advanceTimersByTime(750);
      });
      expect(readStatus().sentences).toEqual(["All changes synced"]);

      mocks.useEpicSyncPillState.mockReturnValue("offline");
      rerender(<StatusHarness />);
      expect(readStatus().text).toBe("Offline");
      expect(readStatus().sentences).toEqual([OFFLINE_COPY]);
    });
  });

  describe("durability plane", () => {
    it("selects a warning durability plane over a synced artifact leg", () => {
      const sentence =
        "Offline — sync paused · New edits only in this window until synced";
      mocks.durability = { severity: "warning", sentence };
      renderStatus("synced");

      const status = readStatus();
      expect(status.severity).toBe("warning");
      expect(status.text).toBe(sentence);
      expect(status.sentences).toEqual([sentence]);
      expect(status.announcement).toBe(sentence);
    });

    it("outranks a warning chat-backup plane when durability reads danger", () => {
      mocks.durability = {
        severity: "danger",
        sentence: "Sync blocked — access revoked",
      };
      mocks.chatBackupStatus = {
        severity: "warning",
        tooltip: "Agent backup failing · 1 agent not backed up",
        ariaLabel: "Agent backup failing · 1 agent not backed up",
      };
      renderStatus("synced");

      expect(readStatus().severity).toBe("danger");
      expect(readStatus().text).toBe("Sync blocked — access revoked");
      expect(screen.getByTestId("status-dot").className).toContain(
        "bg-destructive",
      );
    });

    it("loses the tie to an offlineChangesSavedLocally artifact leg and rides sentences as a second entry", () => {
      vi.useFakeTimers();
      const sentence =
        "Offline — sync paused · New edits only in this window until synced";
      mocks.durability = { severity: "warning", sentence };
      renderStatus("offlineChangesSavedLocally");

      act(() => {
        vi.advanceTimersByTime(15_000);
      });

      expect(readStatus().text).toBe("Offline — changes saved");
      expect(readStatus().sentences).toEqual([
        "Offline. Your changes are saved and sync when the connection is back.",
        sentence,
      ]);
    });

    it("leaves steady severity with the artifact leg and still says the durability plane's sentence", () => {
      vi.useFakeTimers();
      mocks.durability = { severity: "steady", sentence: "Not synced yet" };
      renderStatus("synced");

      act(() => {
        vi.advanceTimersByTime(750);
      });

      expect(readStatus().severity).toBe("steady");
      expect(readStatus().text).toBe("All changes synced");
      expect(readStatus().sentences).toEqual([
        "All changes synced",
        "Not synced yet",
      ]);
      expect(screen.getByTestId("status-dot").className).toContain(
        "bg-success",
      );
    });

    it("selects an activity durability plane over a synced artifact leg, with a grey dot", () => {
      vi.useFakeTimers();
      mocks.durability = {
        severity: "activity",
        sentence: "Checking for updates",
      };
      renderStatus("synced");

      act(() => {
        vi.advanceTimersByTime(750);
      });

      expect(readStatus().severity).toBe("activity");
      expect(readStatus().text).toBe("Checking for updates");
      expect(screen.getByTestId("status-dot").className).toContain(
        "bg-muted-foreground",
      );
      expect(screen.getByTestId("status-dot").className).not.toContain(
        "bg-warning",
      );
      expect(screen.getByTestId("status-dot").className).not.toContain(
        "bg-destructive",
      );
    });
  });
});

describe("artifact sync in EpicConnectionStatusReader", () => {
  afterEach(() => {
    cleanup();
    latestStatus = null;
    vi.useRealTimers();
    mocks.artifactSyncReading = null;
    mocks.writeCommandAlert = null;
    vi.clearAllMocks();
  });

  it("announces a stopped warning with its sentence and warning dot", () => {
    vi.useFakeTimers();
    mocks.artifactSyncReading = {
      rooms: "stopped",
      waitingNewArtifacts: 0,
      pillState: "hostPending",
    };
    renderStatus("hostPending");
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    const sentence =
      "Artifacts not syncing. Your changes are saved on this computer. Your other devices and teammates won’t see them yet.";
    const status = readStatus();
    expect(status.severity).toBe("warning");
    expect(status.text).toBe(sentence);
    expect(status.sentences).toEqual([sentence]);
    expect(status.announcement).toBe(sentence);
    expect(screen.getByTestId("status-dot").className).toContain("bg-warning");
    expect(screen.getByRole("status").textContent).toContain(sentence);
  });

  it("reads a retrying warning as activity with the sentence and muted dot", () => {
    vi.useFakeTimers();
    mocks.artifactSyncReading = {
      rooms: "retrying",
      waitingNewArtifacts: 0,
      pillState: "hostPending",
    };
    renderStatus("hostPending");
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    const sentence =
      "Artifacts not syncing. Your changes are saved on this computer. Your other devices and teammates won’t see them yet. Retrying on its own.";
    const status = readStatus();
    expect(status.severity).toBe("activity");
    expect(status.text).toBe(sentence);
    expect(status.sentences).toEqual([sentence]);
    expect(screen.getByTestId("status-dot").className).toContain(
      "bg-muted-foreground",
    );
    expect(screen.getByTestId("status-dot").className).not.toContain(
      "bg-warning",
    );
  });

  it("keeps a rejected write above a retrying artifact-sync warning", () => {
    vi.useFakeTimers();
    mocks.artifactSyncReading = {
      rooms: "retrying",
      waitingNewArtifacts: 0,
      pillState: "hostPending",
    };
    mocks.writeCommandAlert = "rejected";
    renderStatus("hostPending");
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(readStatus().severity).toBe("danger");
    expect(readStatus().text).toBe("Change not saved");
  });

  it("returns to the synced claim with no recovery flash", () => {
    vi.useFakeTimers();
    mocks.artifactSyncReading = {
      rooms: "retrying",
      waitingNewArtifacts: 0,
      pillState: "hostPending",
    };
    const { rerender } = renderStatus("hostPending");
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    mocks.artifactSyncReading = {
      rooms: "current",
      waitingNewArtifacts: 0,
      pillState: "hostPending",
    };
    rerender(<StatusHarness />);
    expect(readStatus().text).not.toContain("Artifacts synced");
    mocks.artifactSyncReading = {
      rooms: "current",
      waitingNewArtifacts: 0,
      pillState: "synced",
    };
    mocks.useEpicSyncPillState.mockReturnValue("synced");
    rerender(<StatusHarness />);
    expect(readStatus().text).not.toContain("Artifacts synced");
    act(() => {
      vi.advanceTimersByTime(750);
    });
    expect(readStatus().text).toBe("All changes synced");
    expect(readStatus().severity).toBe("steady");
  });
});
