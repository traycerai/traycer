import { listedComputerEntry } from "@/lib/host/test-support/listed-computer-entries";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  isListedHostOffline,
  hostLabelAtSentenceStart,
  quotedHostReference,
  resolvedHostLabel,
  UNNAMED_HOST_LABEL,
  useHostReachability,
  type HostReachability,
} from "@/hooks/agent/use-host-reachability";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";

interface ListState {
  readonly data: readonly HostDirectoryEntry[] | undefined;
  readonly fetchStatus: string;
}

const list = vi.hoisted<{ value: ListState }>(() => ({
  value: { data: [], fetchStatus: "idle" },
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => {
  const useHostDirectoryList = () => list.value;
  return {
    useHostDirectoryList,
    useHostDirectoryListQuery: useHostDirectoryList,
  };
});

function entry(overrides: Partial<HostDirectoryEntry>): HostDirectoryEntry {
  return {
    hostId: "host-a",
    label: "This Mac",
    kind: "local",
    websocketUrl: "ws://127.0.0.1:55300/rpc",
    version: "1.0.0",
    transportDialability: "dialable",
    ...overrides,
  };
}

function verdictFor(hostId: string): HostReachability {
  return renderHook(() => useHostReachability(hostId)).result.current;
}

function statusFor(hostId: string): string {
  return verdictFor(hostId).status;
}

describe("useHostReachability", () => {
  beforeEach(() => {
    list.value = { data: [], fetchStatus: "idle" };
  });

  it("reuses the directory lookup through unrelated renders", () => {
    const rows = Array.from({ length: 80 }, (_, i) =>
      entry({ hostId: "host-" + i }),
    );
    list.value = { data: rows, fetchStatus: "idle" };
    const find = vi.spyOn(rows, "find");
    const view = renderHook(() => useHostReachability("host-79"));
    expect(view.result.current.status).toBe("reachable");
    find.mockClear();
    for (let i = 0; i < 8; i++) view.rerender();
    expect(find).not.toHaveBeenCalled();
  });
  it("keeps the same gate when only the directory can confirm offline", () => {
    const hostId = "host-a";
    const authority = mountTestSelectionAuthority({
      hosts: [{ hostId, kind: "remote", teamOwned: false, route: "relay" }],
      readyComputers: [hostId],
    });
    authority.goCold(hostId);
    for (const state of ["offline", "connectable", "unknown"] as const) {
      list.value = {
        data: [listedComputerEntry(hostId, "Studio", state)],
        fetchStatus: "idle",
      };
      const reading = verdictFor(hostId);
      expect(reading).toMatchObject({
        status: "unreachable",
        unavailability: state === "offline" ? "offline" : "unreached",
      });
      expect(isListedHostOffline(reading)).toBe(true);
    }
  });

  it("treats a busy host as reachable", () => {
    // A missed probe on a live process must not lock chats or offer Clone.
    // `busy` reaches this hook as `dialable` — the directory service projects
    // it there (`toLocalEntry`), and that projection is pinned in
    // `host-directory-service.test.ts`. This end of the composition asserts
    // what the hook does with the value it actually receives.
    list.value = {
      data: [entry({ transportDialability: "dialable" })],
      fetchStatus: "idle",
    };
    expect(statusFor("host-a")).toBe("reachable");
  });

  it("PRESERVED (2026-07-14): an empty directory is host-starting, never a per-tab death", () => {
    // The local host simply has not published yet. Reporting per-tab death
    // from this window rendered every chat as "Bound host is offline" + Clone
    // CTA, and terminals as permanently closed.
    list.value = { data: [], fetchStatus: "idle" };
    expect(statusFor("host-a")).toBe("host-starting");
  });

  it("PRESERVED (2026-08-08): a populated directory marking a host unavailable stays unreachable", () => {
    // Keep unavailable hosts locked to avoid endless dials to a dead host.
    list.value = {
      data: [
        entry({ hostId: "other", kind: "remote" }),
        entry({
          hostId: "host-a",
          kind: "remote",
          transportDialability: "not-dialable",
          websocketUrl: "wss://relay.example/attach",
        }),
      ],
      fetchStatus: "idle",
    };
    expect(statusFor("host-a")).toBe("unreachable");
  });

  it("keeps reporting unreachable for a host the populated directory does not list", () => {
    list.value = {
      data: [entry({ hostId: "other" })],
      fetchStatus: "idle",
    };
    expect(statusFor("host-a")).toBe("unreachable");
  });

  it("reports host-starting for this machine's not-yet-dialable local row", () => {
    // `HostDirectoryService.snapshot()` substitutes the registry's twin of THIS
    // machine as a local entry with no websocketUrl and a hardcoded
    // `unavailable` whenever the local snapshot is absent - boot, restart, or a
    // host busy enough to lose a probe. The twin arrives from the cloud before
    // the snapshot arrives from the shell, so the directory is non-empty and
    // the 2026-07-14 arm above does not apply: the same unknowable state,
    // previously answered "dead". Nothing can dial it (no websocketUrl), so
    // this cannot resurrect the 2026-08-08 corpse-dialing failure.
    list.value = {
      data: [
        entry({
          hostId: "host-a",
          kind: "local",
          websocketUrl: null,
          transportDialability: "not-dialable",
        }),
      ],
      fetchStatus: "idle",
    };
    expect(statusFor("host-a")).toBe("host-starting");
  });

  it("does not extend that grace to a remote host with no websocketUrl", () => {
    // Only the local-kind twin is "our own host, not published yet". A remote
    // row without a URL is a host we genuinely cannot reach.
    list.value = {
      data: [
        entry({
          hostId: "host-a",
          kind: "remote",
          websocketUrl: null,
          transportDialability: "not-dialable",
        }),
      ],
      fetchStatus: "idle",
    };
    expect(statusFor("host-a")).toBe("unreachable");
  });
});

/**
 * Every arm that has no name for the host says "the host", never its id: the
 * id names nothing a person can act on, and a consumer that prints the label
 * would print it.
 */
describe("useHostReachability's label for a host it cannot name", () => {
  const OTHER = entry({ hostId: "other", label: "Other Mac", kind: "remote" });

  it.each<{
    readonly name: string;
    readonly hostId: string;
    readonly data: readonly HostDirectoryEntry[] | undefined;
    readonly fetchStatus: string;
    readonly status: string;
  }>([
    {
      name: "no directory source",
      hostId: "host-a",
      data: undefined,
      fetchStatus: "idle",
      status: "reachable",
    },
    {
      name: "a directory still in flight",
      hostId: "host-a",
      data: undefined,
      fetchStatus: "fetching",
      status: "checking",
    },
    {
      name: "the unknown-host placeholder",
      hostId: UNKNOWN_HOST_PLACEHOLDER,
      data: [OTHER],
      fetchStatus: "idle",
      status: "reachable",
    },
    {
      name: "an empty directory",
      hostId: "host-a",
      data: [],
      fetchStatus: "idle",
      status: "host-starting",
    },
    {
      name: "a host the directory does not list",
      hostId: "host-a",
      data: [OTHER],
      fetchStatus: "idle",
      status: "unreachable",
    },
    {
      name: "this machine's unnamed, not-yet-dialable local row",
      hostId: "host-a",
      data: [
        entry({
          label: "",
          websocketUrl: null,
          transportDialability: "not-dialable",
        }),
      ],
      fetchStatus: "idle",
      status: "host-starting",
    },
    {
      name: "a listed host with an empty label",
      hostId: "host-a",
      data: [entry({ label: "" })],
      fetchStatus: "idle",
      status: "reachable",
    },
    {
      name: "a listed host whose label is only whitespace",
      hostId: "host-a",
      data: [entry({ label: "   " })],
      fetchStatus: "idle",
      status: "reachable",
    },
    {
      // The registry lists a host it has no display name for under its id.
      name: "a listed host labelled with its own id",
      hostId: "host-a",
      data: [entry({ label: "host-a" })],
      fetchStatus: "idle",
      status: "reachable",
    },
  ])(
    "is the host, never the id, for $name",
    ({ hostId, data, fetchStatus, status }) => {
      list.value = { data, fetchStatus };
      const verdict = verdictFor(hostId);
      expect(verdict.status).toBe(status);
      expect(verdict.hostLabel).toBe(UNNAMED_HOST_LABEL);
      expect(resolvedHostLabel(verdict)).toBeNull();
    },
  );

  it("keeps a listed host's own name", () => {
    list.value = { data: [entry({})], fetchStatus: "idle" };
    const verdict = verdictFor("host-a");
    expect(verdict.hostLabel).toBe("This Mac");
    expect(resolvedHostLabel(verdict)).toBe("This Mac");
  });
});

describe("host labels in copy", () => {
  it('opens a sentence with "The host" for an unnamed host, and leaves a real name as it is', () => {
    expect(`${hostLabelAtSentenceStart(UNNAMED_HOST_LABEL)} is offline`).toBe(
      "The host is offline",
    );
    expect(hostLabelAtSentenceStart("ada's mac")).toBe("ada's mac");
  });

  it("quotes a real name and never quotes the unnamed host", () => {
    expect(quotedHostReference("Ada's Mac", true)).toBe('Host "Ada\'s Mac"');
    expect(quotedHostReference("Ada's Mac", false)).toBe('host "Ada\'s Mac"');
    expect(quotedHostReference(UNNAMED_HOST_LABEL, true)).toBe("The host");
    expect(quotedHostReference(UNNAMED_HOST_LABEL, false)).toBe("the host");
  });
});
