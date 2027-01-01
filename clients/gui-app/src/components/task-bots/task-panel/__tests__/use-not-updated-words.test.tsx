import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { useNotUpdatedWords } from "../use-not-updated-words";

/**
 * The words a not-updated row says, from the real hook over a host directory
 * that holds the owning computer's name, version and reachability: the
 * person's own cloud-only agent says what its computer needs.
 */

const HOST = "owner-host";

/** What the host directory holds and this app's own version; a case sets them. */
const world = vi.hoisted(() => ({
  entry: null as HostDirectoryEntry | null,
  appVersion: "2.0.0" as string | null,
}));

vi.mock("@/lib/app-version", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/app-version")>()),
  getClientAppVersion: (): string | null => world.appVersion,
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string | null): HostDirectoryEntry | null =>
    hostId === HOST ? world.entry : null,
}));

vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Dana",
}));

afterEach(() => {
  cleanup();
  world.entry = null;
  world.appVersion = "2.0.0";
});

function entryOf(input: {
  readonly version: string | null;
  readonly dialable: boolean;
}): HostDirectoryEntry {
  return {
    hostId: HOST,
    label: "Ada's Mac",
    kind: "local",
    websocketUrl: "ws://127.0.0.1:1/rpc",
    version: input.version,
    transportDialability: input.dialable ? "dialable" : "not-dialable",
  };
}

function ownRow(): CloudChatSummaryV13 {
  return {
    identity: { taskId: "task-1", chatId: "my-agent", ownerUserId: "me" },
    ownerHostId: HOST,
    createdAt: 1,
    visibility: "task",
    title: "My agent",
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 2,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: true,
  };
}

function wordsOf(unlabelled: boolean) {
  return renderHook(() => useNotUpdatedWords("task-1", ownRow(), unlabelled))
    .result.current;
}

describe("useNotUpdatedWords for the person's own cloud-only agent", () => {
  it("names an unreached computer when a copy opens with unknown connectivity", () => {
    const authority = mountTestSelectionAuthority({
      hosts: [
        { hostId: HOST, kind: "remote", teamOwned: false, route: "relay" },
      ],
      readyComputers: [HOST],
    });
    authority.goCold(HOST);
    const remote = remoteEntry(HOST, null);
    const row: RemoteHostDirectoryEntry = {
      ...remote,
      label: "Mac",
      transportDialability: "not-dialable",
      remoteStatus: { ...remote.remoteStatus, connectivity: "unknown" },
    };
    world.entry = row;
    expect(wordsOf(true)?.notice).toBe(
      `Can't reach "Mac" right now. Open this task there to update it.`,
    );
  });
  it("says On an older Traycer, naming the computer, when the directory reports it older", () => {
    world.entry = entryOf({ version: "1.9.0", dialable: true });

    expect(wordsOf(true)).toEqual({
      line: "On an older Traycer",
      notice:
        "This agent is on Ada's Mac, which runs an older Traycer. Update Traycer there to use it from here.",
      openThere: null,
    });
  });

  it("says to open the task there when the computer is offline and reports a current Traycer", () => {
    world.entry = entryOf({ version: "2.0.0", dialable: false });

    expect(wordsOf(true)).toEqual({
      line: "Not updated yet",
      notice:
        "This agent is on Ada's Mac, which is offline. Open this task there to update it.",
      openThere: "Open this task there to update it.",
    });
  });

  it.each([
    [
      "offline and its version not reported",
      { version: null, dialable: false },
    ],
    [
      "reachable and reporting a current Traycer",
      { version: "2.0.0", dialable: true },
    ],
    [
      "reachable and its version not reported",
      { version: null, dialable: true },
    ],
  ] as const)(
    "says it has not been updated, with no step, when it is %s",
    (_what, entry) => {
      world.entry = entryOf(entry);

      expect(wordsOf(true)).toEqual({
        line: "Not updated yet",
        notice: "This agent is on Ada's Mac and hasn't been updated yet.",
        openThere: null,
      });
    },
  );

  it("names the computer generically when the directory does not list it", () => {
    world.entry = null;

    expect(wordsOf(true)?.notice).toBe(
      "This agent is on the host and hasn't been updated yet.",
    );
    expect(wordsOf(true)?.openThere).toBeNull();
  });

  it("says nothing for a chat that is labelled", () => {
    world.entry = entryOf({ version: "1.9.0", dialable: true });

    expect(wordsOf(false)).toBeNull();
  });
});
