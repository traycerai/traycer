import { vi } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  ERROR_LINE,
  readSummary,
  refusalReport,
  registerSweepHarness,
  renderSection,
  settle,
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
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { sweepHostOptions } = await import("./settings-cloud-sweep-hosts");
  const options = sweepHostOptions();
  return { useHostOptions: () => options };
});
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (original) => ({
  ...(await original<typeof import("@/hooks/chats/use-cloud-chat-queries")>()),
  useCloudChatViewerId: () => "user-me",
}));

registerSweepHarness("phone");
afterEach(cleanup);

describe("settings cloud sweep, the pages that read the cloud's providers: served by Traycer cloud", () => {
  it("Layout's Status bar group draws the computer-needed row, not a claim about providers", async () => {
    const user = userEvent.setup();
    const view = await renderSection("layout");
    await user.click(screen.getByRole("combobox", { name: "Layout area" }));
    await user.click(
      screen.getByRole("option", { name: "Usage and resources" }),
    );
    await settle();

    const row = screen.getByTestId("layout-usage-computer-needed");
    expect(row.textContent).toBe("Connect a computer");
    expect(
      within(row).getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    expect(view.container.textContent).not.toContain("No providers on");
    expect(refusalReport()).toEqual([]);
  });

  it("Getting started draws no provider card while no computer can answer, and no error line", async () => {
    const view = await renderSection("getting-started");

    expect(screen.queryByTestId("getting-started-card-provider")).toBeNull();
    expect(screen.queryByRole("button", { name: "Open Providers" })).toBeNull();
    expect(screen.getByTestId("getting-started-card-task")).toBeTruthy();
    expect(view.container.textContent).not.toMatch(ERROR_LINE);
    expect(readSummary()).toContain("providers.list@none");
    expect(refusalReport()).toEqual([]);
  });
});
