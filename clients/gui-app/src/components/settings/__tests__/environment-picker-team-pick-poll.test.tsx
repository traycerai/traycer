import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Component, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { EnvironmentPicker } from "@/components/settings/environment-picker";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { useHostScope } from "@/components/settings/host-scope/use-host-scope";
import { OwnEnvironmentAuthProvider } from "@/hooks/environment/__tests__/own-environment-auth-provider";
import {
  authnHostRowFixture,
  createOwnEnvironmentAuthRuntime,
  installOwnEnvironmentTransport,
  jsonResponse,
  signInOwnEnvironment,
  WINDOW_HOST,
  type OwnEnvironmentAuthRuntime,
  type OwnEnvironmentTransport,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import { useHostOwnEnvironment } from "@/hooks/environment/use-host-own-environment";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

// The window's computer list and the runner host are the shell's: the suite
// names one computer and leaves everything the picker and the page read from
// the account (its lists, its sign-in) real.
vi.mock("@/providers/use-runner-host", () => {
  const runnerHost = {
    selectionAuthority: { activate: () => Promise.resolve({ ok: true }) },
    hostManagement: null,
  };
  return {
    useRunnerHost: () => runnerHost,
    useRunnerHostOrNull: () => runnerHost,
  };
});
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture: option } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    useHostOptions: () =>
      hostOptionsFixture({
        hosts: [option({ hostId: "host-window" })],
        activeHostId: "host-window",
      }),
  };
});

const TEAM_ID = "env-team-made-up";

const DIRECTORY: EnvironmentListResponseV11 = {
  environments: [
    {
      environmentId: TEAM_ID,
      ownerKind: "organization",
      ownerId: "team-1",
      roomId: "room-team",
      label: "Team Made Up",
      effectiveRole: "owner",
      kind: "team",
      hostCount: 1,
      providerHandle: null,
    },
  ],
};

let runtime: OwnEnvironmentAuthRuntime;
let transport: OwnEnvironmentTransport;
const crashes: Error[] = [];

class CrashScreen extends Component<
  { readonly children: ReactNode },
  { readonly crashed: boolean }
> {
  state = { crashed: false };
  static getDerivedStateFromError(): { crashed: boolean } {
    return { crashed: true };
  }
  componentDidCatch(error: Error): void {
    crashes.push(error);
  }
  render(): ReactNode {
    return this.state.crashed ? (
      <p>Something went wrong</p>
    ) : (
      this.props.children
    );
  }
}

/** What the app mounts for the window's own host, beside everything else. */
function WindowOwnEnvironment(): ReactNode {
  const { client } = buildEnvironmentClient({
    hostId: WINDOW_HOST,
    handlers: {
      "environment.status": () =>
        environmentStatusFixture({
          principal: { kind: "team", teamName: "Team Made Up" },
        }),
    },
  });
  useHostOwnEnvironment(client, WINDOW_HOST, true);
  return null;
}

/** The page a pick shows: the scope `HostSettingsPanelInner` reads. */
function PickedPage(): ReactNode {
  const scope = useHostScope();
  const pick = useSettingsEnvironmentPickStore((state) => state.pick);
  return (
    <p data-testid="picked-page">{`${pick?.kind ?? "none"}|${String(scope.hosts.length)}`}</p>
  );
}

function mount(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const windowHost = hostScopeOptionFixture({ hostId: WINDOW_HOST });
  render(
    <OwnEnvironmentAuthProvider binding={runtime.binding}>
      <QueryClientProvider client={queryClient}>
        <CrashScreen>
          <WindowOwnEnvironment />
          <EnvironmentPicker
            scope={hostScopeFixture({
              hosts: [windowHost],
              host: windowHost,
              activeHostId: WINDOW_HOST,
            })}
          />
          <PickedPage />
        </CrashScreen>
      </QueryClientProvider>
    </OwnEnvironmentAuthProvider>,
  );
}

beforeEach(async () => {
  crashes.length = 0;
  transport = installOwnEnvironmentTransport((request) => {
    const path = request.url.pathname;
    if (path === "/api/environments") {
      return jsonResponse(200, { environments: DIRECTORY.environments });
    }
    if (path.endsWith("/hosts") && request.method === "GET") {
      return jsonResponse(200, {
        hosts: [
          authnHostRowFixture({ hostId: WINDOW_HOST, hostName: "Window host" }),
        ],
      });
    }
    if (path.endsWith("/members") && request.method === "GET") {
      return jsonResponse(200, { viewer: { effectiveRole: "owner" } });
    }
    return undefined;
  }, DIRECTORY);
  runtime = createOwnEnvironmentAuthRuntime();
  await signInOwnEnvironment(runtime);
  useAuthStore.setState({
    shareableTeams: [
      { teamId: "team-1", slug: "team-made-up", avatarUrl: null },
    ],
  });
  recordNegotiatedHostMethods(WINDOW_HOST, ["environment.status"]);
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    defaultPick: PERSONAL_PICK,
  });
});

afterEach(() => {
  cleanup();
  transport.restore();
  runtime.dispose();
  useAuthStore.setState({ status: "signed-out", shareableTeams: [] });
  useSettingsHostScopeStore.getState().reset();
  resetNegotiatedManifests();
});

describe("picking a team in the environment picker", () => {
  it("keeps the window and shows the team's page while the app also reads the team's host list", async () => {
    mount();
    // The app's own read has built the team's entry before the person picks:
    // the pick then moves the settings scope's host-list observer
    // (`useHostScope`) onto an entry that already exists.
    await waitFor(() => {
      expect(
        transport.requests.some(
          (request) =>
            request.url.pathname === `/api/v3/environments/${TEAM_ID}/hosts`,
        ),
      ).toBe(true);
    });

    fireEvent.pointerDown(screen.getByTestId("environment-picker-trigger"), {
      button: 0,
      ctrlKey: false,
      pointerType: "mouse",
    });
    fireEvent.click(await screen.findByTestId(`environment-team-${TEAM_ID}`));

    expect(crashes).toEqual([]);
    await waitFor(() => {
      expect(screen.getByTestId("picked-page").textContent).toMatch(/^team\|/);
    });
  });
});
