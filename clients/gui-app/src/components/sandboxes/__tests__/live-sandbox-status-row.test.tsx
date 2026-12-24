import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { pressSeenOffer } from "@/components/sandboxes/__tests__/press-priced";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SandboxCostsFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { SandboxCardOffer } from "@/lib/sandboxes/sandbox-status-row";
import { leaveFailedSandboxOperation } from "@/hooks/sandboxes/__tests__/sandbox-operation-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { LiveSandboxStatusRow } from "@/components/sandboxes/live-sandbox-status-row";
import { useAuthStore } from "@/stores/auth/auth-store";

const fake = vi.hoisted(() => ({
  getSandboxCosts: vi.fn<() => Promise<SandboxCostsFetchResult>>(),
  runSandboxVerb: vi.fn(),
  destroySandbox: vi.fn(),
}));
/** An offer table that gives a pod Stop and Destroy, which today's does not. */
const offer = vi.hoisted(() => ({
  override: null as SandboxCardOffer | null,
}));
vi.mock("@/lib/sandboxes/sandbox-status-row", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/lib/sandboxes/sandbox-status-row")>();
  return {
    ...original,
    sandboxCardOffer: (
      summary: SandboxSummary,
      frozenOffersAddCredits: boolean,
    ): SandboxCardOffer =>
      offer.override ??
      original.sandboxCardOffer(summary, frozenOffersAddCredits),
  };
});
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ auth: fake }),
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ refreshHostFleet: vi.fn() }),
  useRunnerHostOrNull: () => null,
}));
vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => null,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-sandbox-list-query")
  >()),
  useSandboxReadsEnabled: () => false,
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-configurations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-configurations")
    >()),
    useSandboxConfigurations: () => null,
    sandboxConfigurationOf: () => null,
    useSandboxWakeString: () => null,
  }),
);
vi.mock("@/components/host/host-restart-sessions", () => ({
  KnownHostSessionsList: () => null,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-session-report", () => ({
  useSandboxSessionReport: () => ({
    report: { kind: "unknown" },
    failed: false,
  }),
}));
vi.mock("@/hooks/sandboxes/use-team-billing-admin", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-team-billing-admin")
  >()),
  useTeamBillingAdmin: () => false,
  useOffersAddCredits: () => false,
}));

const VIEWER = "viewer-1";

beforeEach(() => {
  fake.getSandboxCosts.mockReset();
  fake.runSandboxVerb.mockReset();
  fake.destroySandbox.mockReset();
  offer.override = null;
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: VIEWER, username: "Viewer" },
  });
});
afterEach(() => {
  cleanup();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

/** Mounts the row; `show` renders the same mounted row read-only or not. */
function renderRow(
  client: QueryClient,
  kind: "agent" | "automation",
  state: SandboxSummary["state"],
): { readonly show: (readOnly: boolean) => void } {
  const summary = sandboxSummaryFixture({
    id: "sbx-live",
    displayName: "build-box",
    kind,
    state,
  });
  const element = (readOnly: boolean) => (
    <QueryClientProvider client={client}>
      <LiveSandboxStatusRow
        summary={summary}
        readOnly={readOnly}
        className={undefined}
        testId={undefined}
      />
    </QueryClientProvider>
  );
  const view = render(element(false));
  return { show: (readOnly) => view.rerender(element(readOnly)) };
}

describe("<LiveSandboxStatusRow /> a failure from another surface", () => {
  it.each(["destroy", "stop"] as const)(
    "shows a pod's failed %s with no notice and no Retry",
    async (operation) => {
      const client = new QueryClient();
      await leaveFailedSandboxOperation(client, "sbx-live", operation, VIEWER);
      renderRow(client, "automation", "awake");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    },
  );

  it("still shows an ordinary sandbox's failed Destroy with its Retry", async () => {
    const client = new QueryClient();
    await leaveFailedSandboxOperation(client, "sbx-live", "destroy", VIEWER);
    renderRow(client, "agent", "awake");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Couldn't destroy build-box",
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
  });
});

describe("<LiveSandboxStatusRow /> a pod's Retry where the row offers its action", () => {
  it.each([
    ["stop", "Stop build-box?"],
    ["destroy", "Destroy build-box?"],
  ] as const)(
    "asks again in the %s confirmation and sends nothing",
    async (operation, title) => {
      offer.override = { open: true, rest: "stop", wake: null, destroy: true };
      const client = new QueryClient();
      await leaveFailedSandboxOperation(client, "sbx-live", operation, VIEWER);
      renderRow(client, "automation", "awake");
      await userEvent.click(
        await screen.findByRole("button", { name: "Retry" }),
      );
      expect((await screen.findByRole("dialog")).textContent).toContain(title);
      expect(fake.runSandboxVerb).not.toHaveBeenCalled();
      expect(fake.destroySandbox).not.toHaveBeenCalled();
    },
  );
});

describe("<LiveSandboxStatusRow /> a confirmation across a read-only spell", () => {
  it("closes an open confirmation when the row turns read-only, and does not reopen it when the row can act again", async () => {
    const row = renderRow(new QueryClient(), "agent", "awake");
    await userEvent.click(
      screen.getByRole("button", { name: "Actions for build-box" }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Destroy sandbox…" }),
    );
    expect((await screen.findByRole("dialog")).textContent).toContain(
      "Destroy build-box?",
    );

    row.show(true);
    expect(screen.queryByRole("dialog")).toBeNull();

    row.show(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Actions for build-box" }),
    ).toBeDefined();
    expect(fake.destroySandbox).not.toHaveBeenCalled();
  });
});

describe("<LiveSandboxStatusRow /> a wake in the card menu", () => {
  it("keeps the menu open with the price in the item, and resumes on the next press", async () => {
    fake.runSandboxVerb.mockResolvedValue({
      kind: "ok",
      settled: true,
      state: "awake",
    });
    renderRow(new QueryClient(), "agent", "suspended");
    await userEvent.click(
      screen.getByRole("button", { name: "Actions for build-box" }),
    );
    const resume = await screen.findByRole("menuitem", { name: "Resume" });

    fireEvent.click(resume);
    expect(
      within(resume).getByTestId("sandbox-wake-offer").textContent,
    ).toContain("an hour while awake");
    expect(screen.getByRole("menu")).toBeDefined();
    expect(fake.runSandboxVerb).not.toHaveBeenCalled();

    pressSeenOffer(() => resume);
    await waitFor(() => expect(fake.runSandboxVerb).toHaveBeenCalledTimes(1));
    expect(fake.runSandboxVerb.mock.calls[0]?.[1]).toBe("resume");
  });
});
