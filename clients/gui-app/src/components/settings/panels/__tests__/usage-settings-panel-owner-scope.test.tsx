import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { UsageSettingsPanelForClient } from "@/components/settings/panels/usage-settings-panel";
import {
  createUsageHostClient,
  hostBucket,
  response,
  type UsageSummaryRequest,
} from "@/components/usage-analytics/__tests__/usage-summary-fixtures";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";

const TEAM_ID = "env_01ARZ3NDEKTSV4RRFFQ69G5FAW";
const HOST_ID = mockLocalHostEntry.hostId;

// The default owner is read from three places the app does not own here:
// the shell's environment list, authn's per-team machine lists, and the
// signed-in cloud source those lists wait on. Each answer is the input of a
// case; the owner control, its fallbacks and the version gate are real, and
// the host answers `environment.status` over the mock messenger.
const environmentList = vi.hoisted(() => ({
  data: undefined as
    | {
        environments: {
          environmentId: string;
          ownerKind: "organization";
          ownerId: string;
          roomId: string;
          label: string;
        }[];
      }
    | undefined,
  error: null as Error | null,
  isError: false,
  isFetching: false,
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => environmentList,
}));
const hostLists = vi.hoisted(() => ({
  hostsByEnvironmentId: new Map<string, { hostId: string }[]>(),
  failedEnvironmentIds: new Set<string>(),
  retryFailed: () => undefined,
}));
vi.mock("@/hooks/environment/use-environment-host-lists-query", () => ({
  useEnvironmentHostLists: () => hostLists,
}));
vi.mock("@/hooks/environment/use-environment-cloud", () => ({
  useEnvironmentCloud: () => () => undefined,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-usage",
  useCloudChatHasCloudAuthorization: () => true,
}));

const status = {
  principal: { kind: "team", teamName: "acme" } as
    | { kind: "team"; teamName: string }
    | { kind: "personal" }
    | null,
  fails: false,
  calls: 0,
};

beforeEach(() => {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-usage", userName: "U", email: "u@example.com" },
      { userId: "user-usage", username: "U" },
      [],
    );
  environmentList.data = {
    environments: [
      {
        environmentId: TEAM_ID,
        ownerKind: "organization",
        ownerId: "team-1",
        roomId: "room-team",
        label: "acme",
      },
    ],
  };
  environmentList.error = null;
  environmentList.isError = false;
  hostLists.hostsByEnvironmentId = new Map();
  hostLists.failedEnvironmentIds = new Set();
  status.principal = { kind: "team", teamName: "acme" };
  status.fails = false;
  status.calls = 0;
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
});

function negotiate(usageMajor: number): void {
  recordNegotiatedHostManifest(HOST_ID, {
    "host.usage.summary": { major: usageMajor, minor: 0 },
    "environment.status": { major: 1, minor: 3 },
  });
}

function renderPanel(): {
  readonly requests: readonly UsageSummaryRequest[];
  readonly rerender: () => void;
} {
  const { client, requests } = createUsageHostClient(
    () =>
      response({ servedBy: "cloud", hostBuckets: [hostBucket("host-a", 3)] }),
    () => {
      status.calls += 1;
      if (status.fails) throw new Error("environment.status failed");
      return environmentStatusFixture({ principal: status.principal });
    },
    null,
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  const view = render(<UsageSettingsPanelForClient client={client} />, {
    wrapper,
  });
  // A fresh element: the mocked reads are module state, and an identical
  // element would let React skip the render that picks them up.
  return {
    requests,
    rerender: () =>
      view.rerender(<UsageSettingsPanelForClient client={client} />),
  };
}

function hostIn(environmentId: string): void {
  hostLists.hostsByEnvironmentId = new Map([
    [environmentId, [{ hostId: HOST_ID }]],
  ]);
}

describe("<UsageSettingsPanel /> owner scope", () => {
  it("offers the Usage for picker on host.usage.summary@3 and opens on the environment the host is in", async () => {
    negotiate(3);
    hostIn(TEAM_ID);
    const { requests } = renderPanel();

    await screen.findByTestId("usage-cost-figure");
    expect(
      screen.getByRole("combobox", { name: "Usage for" }).textContent,
    ).toBe("acme");
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(request.owner).toEqual({
        kind: "environment",
        environmentId: TEAM_ID,
      });
    }
  });

  it("defaults to My usage on host.usage.summary@4 without reading the host's environment", async () => {
    negotiate(4);
    const { requests } = renderPanel();

    await screen.findByTestId("usage-cost-figure");
    expect(
      screen.getByRole("combobox", { name: "Usage for" }).textContent,
    ).toBe("My usage");
    expect(
      requests
        .map(({ owner, windowDays }) => ({ owner, windowDays }))
        .sort((a, b) => a.windowDays - b.windowDays),
    ).toEqual([
      { owner: { kind: "mine" }, windowDays: 30 },
      { owner: { kind: "mine" }, windowDays: 365 },
    ]);
    expect(status.calls).toBe(0);
  });

  it("hides the picker and reads No environment on host.usage.summary@2", async () => {
    negotiate(2);
    const { requests } = renderPanel();

    await screen.findByTestId("usage-cost-figure");
    expect(screen.queryByTestId("usage-owner-picker")).toBeNull();
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(request.owner).toEqual({ kind: "none" });
    }
  });

  it("holds its reads while a team's machine list is unanswered, then reads the team once it names this host", async () => {
    negotiate(3);
    const { requests, rerender } = renderPanel();

    await waitFor(() => {
      expect(status.calls).toBeGreaterThan(0);
    });
    expect(screen.getByText("Loading usage…")).toBeTruthy();
    expect(requests).toHaveLength(0);

    hostIn(TEAM_ID);
    rerender();
    await screen.findByTestId("usage-cost-figure");
    // Requests accumulate, so a read sent with any other owner while the team
    // list was unanswered fails here.
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(request.owner).toEqual({
        kind: "environment",
        environmentId: TEAM_ID,
      });
    }
  });

  describe.each([
    {
      name: "a team's machine list read failed",
      arrange: () => {
        hostLists.failedEnvironmentIds = new Set([TEAM_ID]);
      },
    },
    {
      name: "environment.status failed",
      arrange: () => {
        status.fails = true;
      },
    },
    {
      name: "the environment list errored with no answer",
      arrange: () => {
        environmentList.data = undefined;
        environmentList.isError = true;
        environmentList.error = new Error("environment.list failed");
      },
    },
  ])("when $name", ({ arrange }) => {
    it("settles on No environment instead of holding the dashboard", async () => {
      negotiate(3);
      arrange();
      const { requests } = renderPanel();

      await screen.findByTestId("usage-cost-figure");
      expect(screen.queryByText("Loading usage…")).toBeNull();
      expect(
        screen.getByRole("combobox", { name: "Usage for" }).textContent,
      ).toBe("No environment");
      expect(requests.length).toBeGreaterThan(0);
      for (const request of requests) {
        expect(request.owner).toEqual({ kind: "none" });
      }
    });
  });
});
