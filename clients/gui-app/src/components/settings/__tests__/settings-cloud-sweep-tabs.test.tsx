import { vi } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { LAPTOP_ID, STUDIO_ID } from "./settings-cloud-sweep-record";
import {
  ERROR_LINE,
  RAW_REFUSAL,
  errorLines,
  readSummary,
  refusalReport,
  registerSweepHarness,
  renderSection,
  selectComputerScope,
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
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { sweepHostOptions } = await import("./settings-cloud-sweep-hosts");
  const options = sweepHostOptions();
  return { useHostOptions: () => options };
});
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (original) => ({
  ...(await original<typeof import("@/hooks/chats/use-cloud-chat-queries")>()),
  useCloudChatViewerId: () => "user-me",
}));

function assertCleanCloud(container: HTMLElement, checkErrors: boolean): void {
  expect(refusalReport()).toEqual([]);
  const text = container.textContent;
  expect(text).not.toMatch(RAW_REFUSAL);
  if (checkErrors) {
    expect({ errors: errorLines(text), reads: readSummary() }).toEqual({
      errors: [],
      reads: readSummary(),
    });
  } else {
    expect(text).not.toMatch(ERROR_LINE);
  }
}

describe("settings cloud sweep, tabs and dialogs: served by Traycer cloud", () => {
  registerSweepHarness("desktop");

  it("Permissions: switching Edit and Preview tabs in the window", async () => {
    const user = userEvent.setup();
    const view = await renderSection("permissions");
    assertCleanCloud(view.container, true);

    await user.click(screen.getByRole("tab", { name: "Preview" }));
    await settle();
    assertCleanCloud(view.container, true);

    await user.click(screen.getByRole("tab", { name: "Edit" }));
    await settle();
    assertCleanCloud(view.container, true);
  });

  it("Permissions: clicking Judge, Rules, Activity and Browser tabs on Studio and Laptop", async () => {
    const user = userEvent.setup();
    for (const host of [
      { id: STUDIO_ID, name: "Studio" },
      { id: LAPTOP_ID, name: "Laptop" },
    ]) {
      selectComputerScope("environment-dropdown", host.id, host.name);
      const view = await renderSection("permissions");
      for (const tab of ["judge", "rules", "activity", "browser"] as const) {
        await user.click(screen.getByTestId(`permissions-tab-${tab}`));
        await settle();
        expect(refusalReport()).toEqual([]);
        expect(view.container.textContent).not.toMatch(RAW_REFUSAL);
      }
      cleanup();
    }
  });

  it("Providers: selecting another provider in the rail and opening Env, MCP, Skills tabs in the window", async () => {
    const user = userEvent.setup();
    const view = await renderSection("providers");
    assertCleanCloud(view.container, true);

    const rail = screen.getByRole("navigation", { name: "Providers" });
    await user.click(within(rail).getByRole("button", { name: /Codex/i }));
    await settle();
    assertCleanCloud(view.container, true);

    for (const tabName of ["Env", "MCP", "Skills", "Plans & limits"]) {
      await user.click(screen.getByRole("tab", { name: tabName }));
      await settle();
      assertCleanCloud(view.container, true);
    }
  });

  it("Agents: opening the Definitions tab in the window and on Studio and Laptop", async () => {
    const user = userEvent.setup();
    const view = await renderSection("agents");
    assertCleanCloud(view.container, true);
    await user.click(screen.getByTestId("agents-tab-definitions"));
    await settle();
    assertCleanCloud(view.container, true);
    cleanup();

    for (const host of [
      { id: STUDIO_ID, name: "Studio" },
      { id: LAPTOP_ID, name: "Laptop" },
    ]) {
      selectComputerScope("environment-dropdown", host.id, host.name);
      const hostView = await renderSection("agents");
      await user.click(screen.getByTestId("agents-tab-definitions"));
      await settle();
      expect(refusalReport()).toEqual([]);
      expect(hostView.container.textContent).not.toMatch(RAW_REFUSAL);
      cleanup();
    }
  });

  it("Model routing: opening Equivalent models (with Test a model) and Overrides tabs on Studio", async () => {
    const user = userEvent.setup();
    selectComputerScope("environment-dropdown", STUDIO_ID, "Studio");
    const view = await renderSection("fallback");
    expect(refusalReport()).toEqual([]);

    await user.click(
      screen.getByTestId("settings-fallback-tab-equivalentModels"),
    );
    await settle();
    expect(refusalReport()).toEqual([]);
    expect(view.container.textContent).not.toMatch(RAW_REFUSAL);

    await user.click(screen.getByTestId("fallback-test-model-button"));
    await settle();
    expect(refusalReport()).toEqual([]);
    expect(view.container.textContent).not.toMatch(RAW_REFUSAL);

    await user.click(screen.getByTestId("settings-fallback-tab-overrides"));
    await settle();
    expect(refusalReport()).toEqual([]);
    expect(view.container.textContent).not.toMatch(RAW_REFUSAL);
  });

  it("Worktrees: opening Cleanup history from the Automatic cleanup popover on Studio", async () => {
    const user = userEvent.setup();
    selectComputerScope("host-group", STUDIO_ID, "Studio");
    const view = await renderSection("worktrees");
    expect(refusalReport()).toEqual([]);

    const chip = screen.getByTestId("worktree-auto-cleanup-chip");
    await user.click(chip);
    await settle();
    const popover = screen.getByTestId("worktree-auto-cleanup-popover");
    await user.click(within(popover).getByRole("button", { name: /History/i }));
    await settle();
    expect(refusalReport()).toEqual([]);
    expect(view.container.textContent).not.toMatch(RAW_REFUSAL);
  });

  it("Host Overview: opening Updates, Data, Ports tabs and Doctor sheet on Studio", async () => {
    const user = userEvent.setup();
    selectComputerScope("host-group", STUDIO_ID, "Studio");
    const view = await renderSection("host");
    expect(refusalReport()).toEqual([]);

    for (const tab of ["updates", "data", "ports"] as const) {
      await user.click(screen.getByTestId(`host-overview-tab-${tab}`));
      await settle();
      expect(refusalReport()).toEqual([]);
      expect(view.container.textContent).not.toMatch(RAW_REFUSAL);
    }

    await user.click(screen.getByTestId("host-overview-menu"));
    await settle();
    await user.click(screen.getByTestId("host-overview-run-doctor"));
    await settle();
    expect(refusalReport()).toEqual([]);
    expect(document.body.textContent).not.toMatch(RAW_REFUSAL);
  });
});
