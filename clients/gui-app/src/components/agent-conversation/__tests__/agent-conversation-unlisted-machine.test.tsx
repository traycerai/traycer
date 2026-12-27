import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { RemoteHostFetchOutcome } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  EPIC_ID,
  configureFeed,
  expectNotice,
  expectUnavailable,
  onlyPage,
  openTask,
  openedFeed,
  openerCalls,
  pairReadFixture,
  publish,
  reads,
  sent,
  tile,
} from "./agent-conversation-tab-test-support";
import { useCommGraphComposition } from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";
import { isPersonCommGraphFeed } from "@/lib/comm-graph/comm-graph-feed";
import { commGraphFeedOfRow } from "@/lib/comm-graph/comm-graph-feed-evidence";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { HostDirectoryTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { deferred, type Deferred } from "./pair-read-fixtures";

const MACHINE = "this-machine";

/** What the account's list of computers answers, once a case says so. */
let list: Deferred<RemoteHostFetchOutcome>;
let directory: HostDirectoryService;
/** Whom the list is read for. */
let account: string;

/** The list is read, and has no computer in it. */
async function answerWithoutRows(): Promise<void> {
  await act(async () => {
    list.resolve({ kind: "hosts", entries: [] });
    await list.promise;
  });
  await settleLegendList();
}

/**
 * This machine runs a host that is not enrolled, so the account's list has no
 * row for it. Its host reads with the sign-in of the person at it.
 */
beforeEach(() => {
  list = deferred<RemoteHostFetchOutcome>();
  account = "viewer";
  configureFeed([MACHINE], null, MACHINE, false);
  directory = new HostDirectoryService({
    onRegistryPollTick: null,
    authContextId: () => account,
    credentialGeneration: null,
    runnerHost: new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: {
        hostId: MACHINE,
        websocketUrl: "ws://127.0.0.1:4917/rpc",
        version: "1.2.3",
        pid: 4242,
        systemHostName: MACHINE,
        displayName: MACHINE,
        availability: "available",
      },
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    }),
    localHostIdSeeder: null,
    remoteFetcher: () => list.promise,
  });
  void directory.start();
});

afterEach(() => {
  directory.dispose();
});

describe("a signed-in person whose only computer is this one, not enrolled", () => {
  it("reads a conversation through it as their own once the list is in without its row", async () => {
    pairReadFixture.pages = [onlyPage("Page row")];
    render(
      <HostDirectoryTestProvider directory={directory}>
        {tile(openTask(true))}
      </HostDirectoryTestProvider>,
    );
    await settleLegendList();
    expectNotice("Loading this task's messages…");
    expect(pairReadFixture.askedHosts).toEqual([]);

    await answerWithoutRows();
    await reads(1);
    const feed = await openedFeed(0);
    expect(pairReadFixture.askedHosts).toEqual([MACHINE]);
    expect(screen.getByText("Page row")).toBeTruthy();

    // Only a refusal to the person ends the reading for good.
    act(() => feed.handlers.onStatus("denied"));
    await settleLegendList();
    expectUnavailable();
    expect(screen.queryByText("Page row")).toBeNull();
    expect(openerCalls.calls).toHaveLength(1);
  });

  it("reads the graph through it as their own once the list is in without its row", async () => {
    const hostIds = [MACHINE];
    const { result, unmount } = renderHook(
      () => useCommGraphComposition(EPIC_ID, hostIds, MACHINE),
      {
        wrapper: ({ children }) => (
          <HostDirectoryTestProvider directory={directory}>
            {children}
          </HostDirectoryTestProvider>
        ),
      },
    );
    await settleLegendList();
    expect(result.current.history).toBe("loading");
    expect(openerCalls.calls).toHaveLength(0);

    await answerWithoutRows();
    const feed = await openedFeed(0);
    expect(feed.hostId).toBe(MACHINE);
    act(() => {
      feed.handlers.onAvailability("available");
      feed.handlers.onSnapshot([sent(101, "Graph row")], 101, null);
      feed.handlers.onCaughtUp(null, 101);
    });
    await publish();

    const { history, log } = result.current;
    expect(history).toBe("complete");
    const feeds = log.events.map((row) =>
      commGraphFeedOfRow(log.evidence, row),
    );
    expect(
      feeds.map((name) => name !== null && isPersonCommGraphFeed(name)),
    ).toEqual([true]);
    unmount();
  });
});

describe("another account that signs in on this machine", () => {
  it("is asked for nothing under the previous account's team, and reads as itself once its own list is in", async () => {
    await act(async () => {
      list.resolve({
        kind: "hosts",
        entries: [
          {
            ...mockRemoteHostEntry,
            hostId: MACHINE,
            owner: { kind: "team", id: "launch", name: "Launch" },
          },
        ],
      });
      await list.promise;
    });
    account = "other";
    list = deferred<RemoteHostFetchOutcome>();
    void directory.refresh();
    pairReadFixture.pages = [onlyPage("Page row")];
    render(
      <HostDirectoryTestProvider directory={directory}>
        {tile(openTask(true))}
      </HostDirectoryTestProvider>,
    );
    await settleLegendList();
    expectNotice("Loading this task's messages…");
    expect(pairReadFixture.askedHosts).toEqual([]);

    await answerWithoutRows();
    await reads(1);
    const feed = await openedFeed(0);
    expect(pairReadFixture.askedHosts).toEqual([MACHINE]);
    expect(screen.getByText("Page row")).toBeTruthy();

    // A team's refusal would have the whole feed opened.
    act(() => feed.handlers.onStatus("denied"));
    await settleLegendList();
    expectUnavailable();
    expect(openerCalls.calls).toHaveLength(1);
  });
});
