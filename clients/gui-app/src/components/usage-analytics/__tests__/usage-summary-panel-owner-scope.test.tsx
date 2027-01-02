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
  PERSONAL_ACCOUNT,
  TEAM_ACCOUNT,
  hostBucket,
  response,
  type UsageSummaryRequest,
} from "@/components/usage-analytics/__tests__/usage-summary-fixtures";
import type { UsageAccount } from "@/components/settings/panels/use-usage-account";

afterEach(cleanup);

function renderPanel(initial: UsageAccount): {
  readonly requests: UsageSummaryRequest[];
  readonly setAccount: (account: UsageAccount) => void;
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
  const panel = (account: UsageAccount): ReactNode => (
    <UsageSummaryPanel
      client={client}
      hostNames={new Map()}
      currentHostId={mockLocalHostEntry.hostId}
      plane={null}
      account={account}
      notice={null}
      transactions={false}
    />
  );
  const view = render(panel(initial), { wrapper });
  return {
    requests,
    setAccount: (account) => view.rerender(panel(account)),
  };
}

describe("<UsageSummaryPanel /> owner scope", () => {
  it("sends the account's owner on the window and activity reads, and the next account's on both", async () => {
    const { requests, setAccount } = renderPanel(TEAM_ACCOUNT);

    await waitFor(() => {
      expect(requests.map((request) => request.windowDays).sort()).toEqual([
        30, 365,
      ]);
    });
    for (const request of requests) {
      expect(request.owner).toEqual(TEAM_ACCOUNT.owner);
    }

    const before = requests.length;
    setAccount(PERSONAL_ACCOUNT);
    await waitFor(() => {
      const fresh = requests.slice(before);
      expect(fresh.map((request) => request.windowDays).sort()).toEqual([
        30, 365,
      ]);
      for (const request of fresh) {
        expect(request.owner).toEqual(PERSONAL_ACCOUNT.owner);
      }
    });
  });

  it("keeps the account's owner when the window and the host filter change", async () => {
    const user = userEvent.setup();
    const { requests } = renderPanel(TEAM_ACCOUNT);
    await screen.findByTestId("usage-cost-figure");

    await user.click(screen.getByTestId("usage-window-7"));
    await waitFor(() => {
      expect(requests.at(-1)).toMatchObject({
        windowDays: 7,
        owner: TEAM_ACCOUNT.owner,
      });
    });

    await user.click(screen.getByTestId("usage-host-filter"));
    await user.click(
      await screen.findByTestId("usage-host-filter-option-host-a"),
    );
    const owner = TEAM_ACCOUNT.owner;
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

  it("sends no read and says so while the account is being found, then reads with it", async () => {
    const { requests, setAccount } = renderPanel({
      ...TEAM_ACCOUNT,
      owner: null,
    });

    expect(await screen.findByText("Loading usage…")).toBeTruthy();
    expect(requests).toHaveLength(0);

    setAccount(TEAM_ACCOUNT);
    await screen.findByTestId("usage-cost-figure");
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(request.owner).toEqual(TEAM_ACCOUNT.owner);
    }
  });
});
