import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { TooltipProvider } from "@/components/ui/tooltip";
import { UsageSummaryPanel } from "@/components/usage-analytics/usage-summary-panel";
import {
  createUsageHostClient,
  ENVIRONMENTS,
  PERSONAL_ID,
  TEAM_ID,
  hostBucket,
  response,
  type UsageSummaryRequest,
} from "@/components/usage-analytics/__tests__/usage-summary-fixtures";
import type { UsageOwnerControl } from "@/hooks/usage-analytics/use-usage-owner-control";
import { buildUsageOwnerOptions } from "@/lib/usage-analytics/usage-owner-scope";

afterEach(cleanup);

const STRANGER_ID = "env_01ARZ3NDEKTSV4RRFFQ69G5FAX";

const OPTIONS = buildUsageOwnerOptions(ENVIRONMENTS, false);

function renderPanel(initial: UsageOwnerControl): {
  readonly requests: UsageSummaryRequest[];
  readonly setControl: (control: UsageOwnerControl) => void;
} {
  const { client, requests } = createUsageHostClient(
    (request) =>
      response({
        servedBy: "cloud",
        hostBuckets:
          request.hostId === undefined || request.hostId === null
            ? [hostBucket("host-a", 3), hostBucket("host-b", 1)]
            : [hostBucket(request.hostId, 3)],
      }),
    null,
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>{props.children}</TooltipProvider>
    </QueryClientProvider>
  );
  const panel = (ownerControl: UsageOwnerControl): ReactNode => (
    <UsageSummaryPanel
      client={client}
      hostNames={new Map()}
      currentHostId={mockLocalHostEntry.hostId}
      plane={null}
      ownerControl={ownerControl}
    />
  );
  const view = render(panel(initial), { wrapper });
  return {
    requests,
    setControl: (control) => view.rerender(panel(control)),
  };
}

describe("<UsageSummaryPanel /> owner scope", () => {
  it("opens on the default owner, lists the environments before No environment, and sends a pick on the window and activity reads", async () => {
    const user = userEvent.setup();
    const { requests } = renderPanel({
      kind: "picker",
      options: OPTIONS,
      defaultOwner: { kind: "environment", environmentId: TEAM_ID },
    });

    await screen.findByTestId("usage-cost-figure");
    await waitFor(() => {
      expect(requests.map((request) => request.windowDays).sort()).toEqual([
        30, 365,
      ]);
    });
    for (const request of requests) {
      expect(request.owner).toEqual({
        kind: "environment",
        environmentId: TEAM_ID,
      });
    }
    const picker = screen.getByTestId("usage-owner-picker");
    expect(picker.textContent).toContain("acme");

    await user.click(picker);
    const names = (await screen.findAllByRole("option"))
      .filter((option) =>
        option.getAttribute("data-testid")?.startsWith("usage-owner-option-"),
      )
      .map((option) => option.textContent);
    expect(names).toEqual(["Personal", "acme", "No environment"]);

    const before = requests.length;
    await user.click(screen.getByTestId("usage-owner-option-none"));
    await waitFor(() => {
      expect(requests.length).toBeGreaterThan(before);
    });
    await waitFor(() => {
      const fresh = requests.slice(before);
      expect(fresh.map((request) => request.windowDays).sort()).toEqual([
        30, 365,
      ]);
      expect(fresh.every((request) => request.owner?.kind === "none")).toBe(
        true,
      );
    });
  });

  it("defaults to My usage and offers team usage separately on a compatible host", async () => {
    const user = userEvent.setup();
    const { requests } = renderPanel({
      kind: "picker",
      options: buildUsageOwnerOptions(ENVIRONMENTS, true),
      defaultOwner: { kind: "mine" },
    });

    await screen.findByTestId("usage-cost-figure");
    expect(requests.map((request) => request.owner)).toEqual([
      { kind: "mine" },
      { kind: "mine" },
    ]);
    const picker = screen.getByTestId("usage-owner-picker");
    expect(picker.textContent).toContain("My usage");
    await user.click(picker);
    expect(
      (await screen.findAllByRole("option")).map(
        (option) => option.textContent,
      ),
    ).toEqual(["My usage", "acme"]);
  });

  it("keeps the picked owner when the window and the host filter change", async () => {
    const user = userEvent.setup();
    const { requests } = renderPanel({
      kind: "picker",
      options: OPTIONS,
      defaultOwner: { kind: "environment", environmentId: PERSONAL_ID },
    });
    await screen.findByTestId("usage-cost-figure");

    await user.click(screen.getByTestId("usage-owner-picker"));
    await user.click(
      await screen.findByTestId(`usage-owner-option-${TEAM_ID}`),
    );
    await user.click(screen.getByTestId("usage-window-7"));
    await waitFor(() => {
      expect(requests.at(-1)).toMatchObject({
        windowDays: 7,
        owner: { kind: "environment", environmentId: TEAM_ID },
      });
    });

    await user.click(screen.getByTestId("usage-host-filter"));
    await user.click(
      await screen.findByTestId("usage-host-filter-option-host-a"),
    );
    const owner = { kind: "environment", environmentId: TEAM_ID };
    await waitFor(() => {
      const narrowed = requests
        .filter((request) => request.hostId === "host-a")
        .map((request) => ({
          windowDays: request.windowDays,
          owner: request.owner,
        }));
      expect(narrowed).toEqual(
        expect.arrayContaining([
          { windowDays: 7, owner },
          { windowDays: 365, owner },
        ]),
      );
    });
  });

  it("sends no read and says so while the default owner is unresolved, then reads with it", async () => {
    const { requests, setControl } = renderPanel({
      kind: "picker",
      options: OPTIONS,
      defaultOwner: null,
    });

    expect(await screen.findByText("Loading usage…")).toBeTruthy();
    expect(requests).toHaveLength(0);

    setControl({
      kind: "picker",
      options: OPTIONS,
      defaultOwner: { kind: "environment", environmentId: TEAM_ID },
    });
    await screen.findByTestId("usage-cost-figure");
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(request.owner).toEqual({
        kind: "environment",
        environmentId: TEAM_ID,
      });
    }
  });

  it("shows no picker for a fixed owner and reads with it", async () => {
    const { requests } = renderPanel({
      kind: "fixed",
      owner: { kind: "none" },
    });

    await screen.findByTestId("usage-cost-figure");
    expect(screen.queryByTestId("usage-owner-picker")).toBeNull();
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(request.owner).toEqual({ kind: "none" });
    }
  });

  it("reads No environment when the default names an environment the picker does not list", async () => {
    const { requests } = renderPanel({
      kind: "picker",
      options: OPTIONS,
      defaultOwner: { kind: "environment", environmentId: STRANGER_ID },
    });

    await screen.findByTestId("usage-cost-figure");
    expect(screen.getByTestId("usage-owner-picker").textContent).toContain(
      "No environment",
    );
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(request.owner).toEqual({ kind: "none" });
    }
  });
});
