import { vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  hostOptionsFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { isConcealed } from "@/components/settings/host-scope/concealment-test-helpers";
import { STUDIO_ID } from "./settings-cloud-sweep-record";
import {
  concealedNullBoundReads,
  refusalReport,
  registerSweepHarness,
  selectComputerScope,
  settle,
  sweepTree,
} from "./settings-cloud-sweep-support";

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (original) => {
    const actual =
      await original<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    const { recordingRouting } = await import("./settings-cloud-sweep-record");
    return { ...actual, ...recordingRouting(actual) };
  },
);
vi.mock("@/hooks/host/use-host-stream-client-for", async (original) => {
  const actual =
    await original<typeof import("@/hooks/host/use-host-stream-client-for")>();
  const { recordingStreamBinding } =
    await import("./settings-cloud-sweep-record");
  return {
    ...actual,
    useHostStreamClientFor: recordingStreamBinding(
      actual.useHostStreamClientFor,
    ),
  };
});
vi.mock("@/hooks/host/use-host-queries", async (original) => {
  const actual =
    await original<typeof import("@/hooks/host/use-host-queries")>();
  const { recordingQueries } = await import("./settings-cloud-sweep-record");
  return {
    ...actual,
    useHostQueries: recordingQueries(actual.useHostQueries),
    useHostQueriesWithResponseMap: recordingQueries(
      actual.useHostQueriesWithResponseMap,
    ),
  };
});
vi.mock("@/hooks/host/use-host-query", async (original) => {
  const actual = await original<typeof import("@/hooks/host/use-host-query")>();
  const { recordingRead } = await import("./settings-cloud-sweep-record");
  return {
    ...actual,
    useHostQuery: recordingRead(actual.useHostQuery),
    useHostQueryWithResponseMap: recordingRead(
      actual.useHostQueryWithResponseMap,
    ),
  };
});
// The floor this app serves is above Studio's app (a source-tree run admits every host).
vi.mock(
  "@traycer-clients/shared/host-client/minimum-host-version",
  async (original) => ({
    ...(await original<
      typeof import("@traycer-clients/shared/host-client/minimum-host-version")
    >()),
    MINIMUM_HOST_VERSION: "2.0.0",
  }),
);
// Studio is listed, and its app is older than this app can serve.
vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () =>
    hostOptionsFixture({
      hosts: [
        hostScopeOptionFixture({
          hostId: STUDIO_ID,
          name: "Studio",
          isLocalMachine: false,
          isActive: false,
          entry: { ...mockRemoteHostEntry, version: "0.0.1" },
        }),
      ],
    }),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (original) => ({
  ...(await original<typeof import("@/hooks/chats/use-cloud-chat-queries")>()),
  useCloudChatViewerId: () => "user-me",
}));

registerSweepHarness("desktop");
afterEach(cleanup);

describe("settings cloud sweep, a computer below the minimum host version: served by Traycer cloud", () => {
  it("the host's Diagnostics tab holds its body hidden behind the update notice, and the hidden body's reads stay out of the report", async () => {
    selectComputerScope("host-group", STUDIO_ID, "Studio");
    const { SettingsPanelForSection } =
      await import("@/components/settings/settings-modal-content");
    render(
      sweepTree(
        createElement(SettingsPanelForSection, { section: "diagnostics" }),
      ),
    );
    await settle();

    // The Hosts page opens Studio's detail on its Diagnostics tab.
    expect(
      within(
        screen.getByTestId("host-overview-tab-panel-diagnostics"),
      ).getByTestId("host-scope-update-needed"),
    ).toBeTruthy();
    // The hidden body did read with no computer, so the filter has work to do.
    expect(concealedNullBoundReads()).toEqual(["diagnostics.logs.list@none"]);
    expect(refusalReport()).toEqual([]);
  });

  it("the Worktrees page shows the update notice and hides its body", async () => {
    selectComputerScope("host-group", STUDIO_ID, "Studio");
    const { SettingsPanelForSection } =
      await import("@/components/settings/settings-modal-content");
    render(
      sweepTree(
        createElement(SettingsPanelForSection, { section: "worktrees" }),
      ),
    );
    await settle();

    const notice = screen.getByTestId("host-scope-update-needed");
    expect(isConcealed(notice)).toBe(false);
    // The toolbar stays above the gate, with nothing to refresh.
    expect(
      screen
        .getByRole("button", { name: "Refresh worktrees" })
        .hasAttribute("disabled"),
    ).toBe(true);
    // The body under the gate is mounted but hidden.
    const body = screen.getByText(
      /Worktrees can only be managed on a reachable host/,
    );
    expect(isConcealed(body)).toBe(true);
    expect(refusalReport()).toEqual([]);
  });
});
