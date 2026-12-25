import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { STATUS_ONLY_FLOOR_MANIFEST } from "@traycer/protocol/host/status-only-floor";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  BASE_COMPUTER_METHODS,
  BRANCH_COMPUTER_METHODS,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import {
  olderComputerCreateRefusal,
  olderComputerNotice,
  useNeedsUpdateToStartNotice,
  useOlderTraycerHostIds,
} from "@/lib/bots-in-tasks/older-computer";
import {
  hostNeedsUpdateToStart,
  hostRunsOlderTraycer,
} from "@/lib/host/older-host";
import {
  listedComputerEntry,
  stoppedSandboxEntry,
} from "@/lib/host/test-support/listed-computer-entries";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";

const HOST = "host-other";
const HOSTS = [HOST];

/** The computers list, naming `HOST` as `entry`. */
function listEntry(entry: HostDirectoryEntry): void {
  installHostConnectionRegistrySource({
    directory: {
      findById: (hostId) => (hostId === HOST ? entry : null),
      onDirectoryChanged: () => ({ dispose: () => undefined }),
    },
    leases: null,
  });
}

/** The computers list, naming `HOST` with the Traycer it last reported. */
function listHost(first: string): {
  readonly report: (version: string) => void;
} {
  let version = first;
  const listeners = new Set<() => void>();
  installHostConnectionRegistrySource({
    directory: {
      findById: (hostId) =>
        hostId === HOST
          ? { ...mockRemoteHostEntry, hostId, label: "Old Mac", version }
          : null,
      onDirectoryChanged: (listener) => {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
    },
    leases: null,
  });
  return {
    report: (next) => {
      version = next;
      for (const listener of listeners) listener();
    },
  };
}

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  resetHostConnectionRegistryForTest();
});

describe("a computer this app has not shaken hands with", () => {
  it.each([
    ["1.5.4", true],
    ["1.5.5", true],
    ["2.0.0", false],
    ["2.0.7", false],
    ["2.0.0-staging.590.g5a8fb28", false],
  ])("that last reported %s needs an update: %s", (version, needsUpdate) => {
    listHost(version);

    expect(
      renderHook(() => useOlderTraycerHostIds(HOSTS)).result.current.has(HOST),
    ).toBe(needsUpdate);
    expect(
      renderHook(() => useNeedsUpdateToStartNotice(HOST)).result.current,
    ).toBe(
      needsUpdate
        ? "Old Mac runs an older Traycer. Update Traycer there to use it from here."
        : null,
    );
  });

  it("no longer needs an update once the list reports the new version", () => {
    const list = listHost("1.5.4");
    const { result } = renderHook(() => useOlderTraycerHostIds(HOSTS));
    expect(result.current.has(HOST)).toBe(true);

    act(() => {
      list.report("2.0.8");
    });

    expect(result.current.has(HOST)).toBe(false);
  });

  it("is believed over an old report once it shakes hands as a current one", () => {
    listHost("1.5.4");
    recordNegotiatedHostMethods(HOST, BRANCH_COMPUTER_METHODS);

    expect(hostNeedsUpdateToStart(HOST)).toBe(false);
  });

  it("needs no update while it is a sandbox that waking updates, and does once it is an awake one", () => {
    const computer = listedComputerEntry(HOST, "Sandbox", "offline");
    listEntry(stoppedSandboxEntry(computer));
    expect(hostNeedsUpdateToStart(HOST)).toBe(false);

    listEntry(computer);
    expect(hostNeedsUpdateToStart(HOST)).toBe(true);

    const sandbox = sandboxHostEntry(HOST, null);
    const outdated: RemoteHostDirectoryEntry = {
      ...sandbox,
      remoteStatus: { ...sandbox.remoteStatus, appVersion: "1.5.4" },
    };
    listEntry(outdated);
    expect(hostNeedsUpdateToStart(HOST)).toBe(true);
  });

  it("needs no update while it is a stopped sandbox whose last handshake was an older one", () => {
    const computer = listedComputerEntry(HOST, "Sandbox", "offline");
    recordNegotiatedHostMethods(HOST, BASE_COMPUTER_METHODS);
    listEntry(stoppedSandboxEntry(computer));

    expect(hostNeedsUpdateToStart(HOST)).toBe(false);
    expect(
      renderHook(() => useOlderTraycerHostIds(HOSTS)).result.current.has(HOST),
    ).toBe(false);

    listEntry(sandboxHostEntry(HOST, null));
    expect(hostNeedsUpdateToStart(HOST)).toBe(true);
  });

  it("leaves what its chats may do, and a start that waits for it, to the handshake alone", () => {
    listHost("1.5.4");

    expect(hostRunsOlderTraycer(HOST)).toBe(false);
    expect(olderComputerCreateRefusal(null, HOST)).toBeNull();
  });
});

describe("hostRunsOlderTraycer", () => {
  it("knows nothing of a host it has not shaken hands with", () => {
    expect(hostRunsOlderTraycer(HOST)).toBe(false);
  });

  it("reads what a real base-line computer negotiates, which has no chat labels, as an older Traycer", () => {
    recordNegotiatedHostMethods(HOST, BASE_COMPUTER_METHODS);

    expect(hostRunsOlderTraycer(HOST)).toBe(true);
  });

  it("reads what a real computer of this branch negotiates as not older", () => {
    recordNegotiatedHostMethods(HOST, BRANCH_COMPUTER_METHODS);

    expect(hostRunsOlderTraycer(HOST)).toBe(false);
  });

  it.each([
    [12, true],
    [13, false],
  ])(
    "reads a computer whose epic.listChatRecords is at @1.%i as older: %s, because it states no transfer watermark",
    (minor, older) => {
      recordNegotiatedHostManifest(HOST, {
        "epic.listChatRecords": { major: 1, minor },
        "epic.retryChatMigration": { major: 1, minor: 0 },
      });

      expect(hostRunsOlderTraycer(HOST)).toBe(older);
    },
  );

  it("never finds a stream's name in what a real computer negotiates, so a stream can never be the marker", () => {
    for (const methods of [BASE_COMPUTER_METHODS, BRANCH_COMPUTER_METHODS]) {
      expect(methods).not.toContain("epic.status.subscribe");
    }
  });

  it("reads a host built from this tree as not older", () => {
    recordNegotiatedHostMethods(HOST, Object.keys(hostRpcRegistry));

    expect(hostRunsOlderTraycer(HOST)).toBe(false);
  });

  it("reads a status-only answer, from a host far newer than this app, as not older", () => {
    recordNegotiatedHostManifest(HOST, STATUS_ONLY_FLOOR_MANIFEST);

    expect(hostRunsOlderTraycer(HOST)).toBe(false);
  });
});

describe("olderComputerNotice", () => {
  it("names the computer, and says another computer when it has no name", () => {
    expect(olderComputerNotice("Studio Mac", "agent")).toBe(
      "This worker is on Studio Mac, which runs an older Traycer. Update Traycer there to use it from here.",
    );
    expect(olderComputerNotice(null, "agent")).toBe(
      "This worker is on another computer, which runs an older Traycer. Update Traycer there to use it from here.",
    );
  });

  it("names a bot and a thread by its kind, and an unsettled chat as an agent", () => {
    expect(olderComputerNotice("Studio Mac", "bot")).toBe(
      "This bot is on Studio Mac, which runs an older Traycer. Update Traycer there to use it from here.",
    );
    expect(olderComputerNotice(null, "thread")).toBe(
      "This thread is on another computer, which runs an older Traycer. Update Traycer there to use it from here.",
    );
    expect(olderComputerNotice("Studio Mac", "chat")).toBe(
      "This agent is on Studio Mac, which runs an older Traycer. Update Traycer there to use it from here.",
    );
  });
});
