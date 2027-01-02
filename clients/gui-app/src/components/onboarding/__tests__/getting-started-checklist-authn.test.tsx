import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ReactNode } from "react";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { RunnerHostContext } from "@/providers/runner-host-context";
import {
  BUYING_CASES,
  enterBuyingCase,
  leaveBuyingCase,
} from "../../../../__tests__/buying-cases";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { useGettingStartedChecklist } from "@/components/onboarding/getting-started-checklist";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import {
  authnHostRowFixture,
  authnSecretRowFixture,
  createOwnEnvironmentAuthRuntime,
  installOwnEnvironmentTransport,
  jsonResponse,
  PROFILE,
  signInOwnEnvironment,
  type OwnEnvironmentAuthRuntime,
  type OwnEnvironmentRoute,
  type OwnEnvironmentTransport,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import { OwnEnvironmentAuthProvider } from "@/hooks/environment/__tests__/own-environment-auth-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { useSecretsListNow } from "@/hooks/environment/team/use-secrets-query";
import {
  ACME_ACCOUNT,
  chooseAcme,
} from "@/hooks/sandboxes/__tests__/sandbox-payer-fixture";
import { teamSubscription } from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { TraycerTeamSubscription } from "@traycer/protocol/auth";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

const HOST_ID = "host-onboarding";
const PERSONAL_ID = "env-personal";
const TEAM_ID = "env-team";

const hostBoundary = vi.hoisted(
  (): {
    client: HostClient<HostRpcRegistry> | null;
  } => ({ client: null }),
);

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useOptionalHostClient: () => hostBoundary.client,
  };
});
const guideFacts = vi.hoisted(
  (): {
    tasks: ReadonlyArray<object>;
    personalHosts: ReadonlyArray<{
      readonly hostId: string;
      readonly kind: "personal" | "sandbox";
    }>;
    /** What `GET /api/sandboxes` answers. */
    sandboxes: ReadonlyArray<SandboxSummary>;
  } => ({ tasks: [], personalHosts: [], sandboxes: [] }),
);

vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({ tasks: guideFacts.tasks }),
}));
vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => ({
    useHostsRunningPersonal: () => ({
      hosts: guideFacts.personalHosts,
      state: "ready",
      collisions: [],
      retry: () => undefined,
    }),
  }),
);
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: null }),
  useAuthUserWhen: () => ({ data: null }),
}));
vi.mock("@/lib/sandboxes/staged-sandbox-in-window", async () => {
  const { useStagedSandbox } =
    await import("@/stores/composer/staged-sandbox-store");
  return {
    sandboxIsStagedInThisWindow: () => false,
    useStagedSandboxInThisWindow: () => useStagedSandbox("start-page"),
  };
});
vi.mock("@/components/settings/move/this-computer", () => ({
  useThisComputer: () => ({
    hostId: null,
    hostName: "this computer",
    client: null,
  }),
}));
vi.mock("@/components/settings/move/use-this-computers-move", () => ({
  useThisComputersMove: () => "unknown",
}));

const authnHostRecord = authnHostRowFixture({
  hostId: HOST_ID,
  hostName: "window host",
  hostPlatform: "linux",
  enrolledByUserId: null,
  hostKind: "personal",
  boundAt: null,
  online: true,
  reportedAt: null,
  items: [],
  hasLocalRow: null,
});

const secret = {
  secretId: "secret-1",
  name: "DEPLOY_KEY",
  kind: "api_key",
  protocol: null,
  destinations: [],
  currentVersionId: "version-1",
  revoked: false,
  updatedAt: 1,
  variables: [],
};

const personalDirectory = {
  environments: [
    {
      environmentId: PERSONAL_ID,
      ownerKind: "user",
      ownerId: "user-1",
      roomId: "room-personal",
      label: "Personal",
    },
  ],
};

const teamDirectory = {
  environments: [
    {
      environmentId: TEAM_ID,
      ownerKind: "organization",
      ownerId: "team-1",
      roomId: "room-team",
      label: "Acme",
    },
  ],
};

let runtime: OwnEnvironmentAuthRuntime;
let transport: OwnEnvironmentTransport;
let route: OwnEnvironmentRoute;
let secretsAnswer: () => Response;
let profileTeams: ReadonlyArray<TraycerTeamSubscription>;

/** A row as a server older than `view=connector` sends it: every field. */
const secretRow = authnSecretRowFixture({
  id: secret.secretId,
  name: secret.name,
  kind: secret.kind,
  protocol: secret.kind,
  hosts: secret.destinations,
  currentVersionId: secret.currentVersionId,
  updatedAt: secret.updatedAt,
  variables: [],
});

function mountChecklist(
  handlers: MockHandlerMap<HostRpcRegistry>,
  hostBound: boolean,
): QueryClient {
  const client = hostBound
    ? buildEnvironmentClient({ hostId: HOST_ID, handlers }).client
    : null;
  hostBoundary.client = client;
  if (client !== null) {
    recordNegotiatedHostMethods(HOST_ID, [
      "environment.status",
      "providers.list",
    ]);
  }
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <OwnEnvironmentAuthProvider binding={runtime.binding}>
      <QueryClientProvider client={queryClient}>
        <GuideSecretCard />
      </QueryClientProvider>
    </OwnEnvironmentAuthProvider>,
  );
  return queryClient;
}

function GuideSecretCard(): ReactNode {
  const checklist = useGettingStartedChecklist();
  const entry = checklist.entries.find(({ card }) => card.id === "secret");
  return (
    <output data-testid="guide-secret-card">
      {entry === undefined ? "not shown" : String(entry.presentation.done)}
    </output>
  );
}

function GuideCount(): ReactNode {
  const { complete, guideCount } = useGettingStartedChecklist();
  return (
    <output data-testid="guide-steps-left">
      {String(guideCount - complete)}
    </output>
  );
}

function secretListQueries(): string[] {
  return transport.requests
    .filter((request) => request.url.pathname.endsWith("/secrets"))
    .map((request) => request.url.search);
}

function authnRequestsFor(path: string): string[] {
  return transport.requests
    .filter((request) => request.url.pathname.endsWith(path))
    .map((request) => request.url.pathname);
}

beforeEach(async () => {
  secretsAnswer = () => jsonResponse(200, { secrets: [secretRow] });
  profileTeams = [];
  route = (request) => {
    const path = request.url.pathname;
    if (path === "/api/v3/user/negotiated") {
      return jsonResponse(200, {
        ...PROFILE,
        teamSubscriptions: profileTeams,
      });
    }
    const environmentId = path.split("/")[4];
    if (path === "/api/sandboxes" && request.method === "GET") {
      return jsonResponse(200, { sandboxes: guideFacts.sandboxes });
    }
    if (path.endsWith("/hosts") && request.method === "GET") {
      return jsonResponse(200, {
        hosts:
          environmentId === PERSONAL_ID || environmentId === TEAM_ID
            ? [authnHostRecord]
            : [],
      });
    }
    if (path.endsWith("/members") && request.method === "GET") {
      return jsonResponse(200, { viewer: { effectiveRole: "editor" } });
    }
    if (path.endsWith("/secrets") && request.method === "GET") {
      return secretsAnswer();
    }
    return undefined;
  };
  transport = installOwnEnvironmentTransport(route, personalDirectory);
  runtime = createOwnEnvironmentAuthRuntime();
  await signInOwnEnvironment(runtime);
  useAuthStore.setState({ shareableTeams: [] });
});

afterEach(() => {
  guideFacts.tasks = [];
  guideFacts.personalHosts = [];
  guideFacts.sandboxes = [];
  cleanup();
  transport.restore();
  runtime.dispose();
  hostBoundary.client = null;
  useAuthStore.setState({ status: "signed-out" });
  resetNegotiatedManifests();
});

describe("the Guide's secret card through authn", () => {
  it("checks a live Personal secret even when the host does not serve the secrets-list method", async () => {
    const hostSecrets: string[] = [];
    const handlers: MockHandlerMap<HostRpcRegistry> = {
      "environment.status": () =>
        environmentStatusFixture({
          principal: { kind: "personal" },
        }),
      "providers.list": () => ({ providers: [], native: null }),
      "environment.secrets.list": () => {
        hostSecrets.push("list");
        return { secrets: [], removed: [] };
      },
    };
    mountChecklist(handlers, true);

    await waitFor(() => {
      expect(screen.getByTestId("guide-secret-card").textContent).toBe("true");
    });
    expect(authnRequestsFor("/" + PERSONAL_ID + "/secrets")).toEqual([
      "/api/v3/environments/" + PERSONAL_ID + "/secrets",
    ]);
    expect(hostSecrets).toEqual([]);
  });

  it("names the host's own team environment in its onboarding secrets read", async () => {
    useAuthStore.setState({
      shareableTeams: [{ teamId: "team-1", slug: "acme", avatarUrl: null }],
    });
    const hostSecrets: string[] = [];
    const handlers: MockHandlerMap<HostRpcRegistry> = {
      "environment.status": () =>
        environmentStatusFixture({
          principal: { kind: "team", teamName: "Acme" },
        }),
      "providers.list": () => ({ providers: [], native: null }),
      "environment.secrets.list": () => {
        hostSecrets.push("list");
        return { secrets: [], removed: [] };
      },
    };
    transport.restore();
    transport = installOwnEnvironmentTransport(route, teamDirectory);
    mountChecklist(handlers, true);

    await waitFor(() => {
      expect(screen.getByTestId("guide-secret-card").textContent).toBe("true");
    });
    const secretReads = transport.requests
      .filter(
        (request) =>
          request.method === "GET" && request.url.pathname.endsWith("/secrets"),
      )
      .map((request) => request.url.pathname);
    expect(secretReads).not.toHaveLength(0);
    expect(
      secretReads.every(
        (path) => path === "/api/v3/environments/" + TEAM_ID + "/secrets",
      ),
    ).toBe(true);
    expect(hostSecrets).toEqual([]);
  });

  it("leaves the card out on a computer in no environment, and asks for no secrets", async () => {
    mountChecklist(
      {
        "environment.status": () =>
          environmentStatusFixture({ principal: null }),
        "providers.list": () => ({ providers: [], native: null }),
      },
      true,
    );

    await waitFor(() => {
      expect(screen.getByTestId("guide-secret-card").textContent).toBe(
        "not shown",
      );
    });
    expect(authnRequestsFor("/secrets")).toEqual([]);
  });

  it("checks Personal's secret on the cloud with no computer, from the account's environment list", async () => {
    mountTestSelectionAuthority({ hosts: [] });
    mountChecklist({}, false);

    await waitFor(() => {
      expect(screen.getByTestId("guide-secret-card").textContent).toBe("true");
    });
    expect(authnRequestsFor("/" + PERSONAL_ID + "/secrets")).toEqual([
      "/api/v3/environments/" + PERSONAL_ID + "/secrets",
    ]);
  });

  /** The rail and the card on the cloud with no computer, both on Personal. */
  function mountRailAndCard(): {
    readonly queryClient: QueryClient;
    readonly wrapper: (props: { readonly children: ReactNode }) => ReactNode;
  } {
    mountTestSelectionAuthority({ hosts: [] });
    hostBoundary.client = null;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <OwnEnvironmentAuthProvider binding={runtime.binding}>
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      </OwnEnvironmentAuthProvider>
    );
    render(
      <>
        <GuideCount />
        <GuideSecretCard />
      </>,
      { wrapper },
    );
    return { queryClient, wrapper };
  }

  function card(): string | null {
    return screen.getByTestId("guide-secret-card").textContent;
  }

  it("asks the shorter list once for the rail and the card, and follows a first and a last secret", async () => {
    secretsAnswer = () => jsonResponse(200, { secrets: [] });
    const { queryClient } = mountRailAndCard();
    await waitFor(() => {
      expect(secretListQueries()).toHaveLength(1);
      expect(queryClient.isFetching()).toBe(0);
    });
    expect(card()).toBe("false");
    expect(secretListQueries()).toEqual(["?view=connector"]);

    secretsAnswer = () => jsonResponse(200, { secrets: [secretRow] });
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => {
      expect(card()).toBe("true");
    });

    secretsAnswer = () => jsonResponse(200, { secrets: [] });
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => {
      expect(card()).toBe("false");
    });
    expect(new Set(secretListQueries())).toEqual(new Set(["?view=connector"]));
  });

  it("asks the shorter list again when a save has read the whole list itself", async () => {
    const { wrapper } = mountRailAndCard();
    // Saved where no page holds the whole list, as in a chat.
    const save = renderHook(() => useSecretsListNow(), { wrapper });
    await waitFor(() => {
      expect(card()).toBe("true");
    });

    secretsAnswer = () => jsonResponse(200, { secrets: [], removed: [] });
    await act(() =>
      save.result.current.readNow(PERSONAL_ID, () =>
        Promise.resolve({ secrets: [], removed: [] }),
      ),
    );

    await waitFor(() => {
      expect(card()).toBe("false");
    });
  });

  it("reads an older server's full rows, and a failed read as not started until a later one answers", async () => {
    secretsAnswer = () => jsonResponse(503, {});
    const { queryClient } = mountRailAndCard();
    await waitFor(() => {
      expect(secretListQueries()).toHaveLength(1);
      expect(queryClient.isFetching()).toBe(0);
    });
    expect(card()).toBe("false");

    // Ignoring `view=connector`, it sends the removed names beside the rows.
    secretsAnswer = () =>
      jsonResponse(200, {
        secrets: [secretRow],
        removed: [{ id: "removed-1", name: "OLD_KEY" }],
      });
    await act(() => queryClient.invalidateQueries());

    await waitFor(() => {
      expect(card()).toBe("true");
    });
    expect(new Set(secretListQueries())).toEqual(new Set(["?view=connector"]));
  });

  /** The Guide on the cloud with no computer, this computer the first host. */
  function mountGuideOnCloud(second: {
    readonly hostId: string;
    readonly kind: "personal" | "sandbox";
  }): QueryClient {
    guideFacts.tasks = [{}];
    guideFacts.personalHosts = [
      { hostId: "this-computer", kind: "personal" },
      second,
    ];
    mountTestSelectionAuthority({ hosts: [] });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    hostBoundary.client = null;
    render(
      <OwnEnvironmentAuthProvider binding={runtime.binding}>
        <QueryClientProvider client={queryClient}>
          <GuideCount />
          <GuideSecretCard />
        </QueryClientProvider>
      </OwnEnvironmentAuthProvider>,
    );
    return queryClient;
  }

  it.each([
    { second: "a second computer", kind: "personal" as const, sandboxes: [] },
    {
      second: "an ordinary sandbox",
      kind: "sandbox" as const,
      sandboxes: [sandboxSummaryFixture({ hostId: "second-host" })],
    },
  ])(
    "has no step left on the cloud once the secret is the last one, the second host $second",
    async ({ kind, sandboxes }) => {
      guideFacts.sandboxes = sandboxes;
      mountGuideOnCloud({ hostId: "second-host", kind });

      await waitFor(() => {
        expect(screen.getByTestId("guide-steps-left").textContent).toBe("0");
      });
    },
  );

  it.each([
    {
      second: "the Automations host",
      sandboxes: [
        sandboxSummaryFixture({ hostId: "second-host", kind: "automation" }),
      ],
    },
    { second: "a sandbox the list has no row for", sandboxes: [] },
  ])(
    "leaves a step open when the second host is $second",
    async ({ sandboxes }) => {
      guideFacts.sandboxes = sandboxes;
      const queryClient = mountGuideOnCloud({
        hostId: "second-host",
        kind: "sandbox",
      });

      // Every other step has its answer, the sandbox list included.
      await waitFor(() => {
        expect(screen.getByTestId("guide-secret-card").textContent).toBe(
          "true",
        );
        expect(authnRequestsFor("/api/sandboxes")).not.toHaveLength(0);
        expect(queryClient.isFetching()).toBe(0);
      });
      expect(screen.getByTestId("guide-steps-left").textContent).toBe("1");
    },
  );
});

describe("who the Guide's credits card is about", () => {
  const PERSONAL = { type: "PERSONAL" } as const;
  const created: StagedSandboxTarget = {
    kind: "new",
    configuration: { kind: "personal" },
    shape: {
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
      diskMb: null,
      region: "us-east",
      idleMinutes: 15,
      destroyAfterRestingMinutes: null,
    },
    name: "",
    wakeString: null,
  };
  const sleeping: StagedSandboxTarget = {
    kind: "existing",
    hostId: "host-sbx-1",
    sandboxId: "sbx_1",
    name: "build-box",
    configuration: { kind: "personal" },
    verb: "resume",
  };

  function CreditsPayer(): ReactNode {
    const { entries } = useGettingStartedChecklist();
    const entry = entries.find(({ card }) => card.id === "credits");
    return (
      <output data-testid="credits-payer">
        {JSON.stringify(entry?.credits?.payer)}
      </output>
    );
  }

  it.each([
    {
      name: "a new one on the default account",
      target: created,
      payerTeamId: undefined,
      payer: ACME_ACCOUNT,
    },
    {
      name: "a new one the person pays for themselves",
      target: { ...created, account: PERSONAL },
      payerTeamId: undefined,
      payer: PERSONAL,
    },
    {
      name: "a sleeping one its row says the team pays for",
      target: sleeping,
      payerTeamId: ACME_ACCOUNT.teamId,
      payer: ACME_ACCOUNT,
    },
    {
      name: "a sleeping one its owner pays for",
      target: sleeping,
      payerTeamId: undefined,
      payer: PERSONAL,
    },
  ])(
    "names who pays for $name, with a team chosen",
    async ({ target, payerTeamId, payer }) => {
      chooseAcme();
      profileTeams = [teamSubscription(100)];
      guideFacts.sandboxes = [
        sandboxSummaryFixture({ id: "sbx_1", payerTeamId }),
      ];
      mountTestSelectionAuthority({ hosts: [] });
      useStagedSandboxStore.getState().stage("start-page", target);
      onTestFinished(() => {
        useStagedSandboxStore.getState().clear("start-page");
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      render(
        <OwnEnvironmentAuthProvider binding={runtime.binding}>
          <QueryClientProvider client={queryClient}>
            <CreditsPayer />
          </QueryClientProvider>
        </OwnEnvironmentAuthProvider>,
      );
      await waitFor(() => {
        expect(authnRequestsFor("/api/sandboxes")).not.toHaveLength(0);
        expect(queryClient.isFetching()).toBe(0);
      });
      expect(screen.getByTestId("credits-payer").textContent).toBe(
        JSON.stringify(payer),
      );
    },
  );

  it.each(BUYING_CASES)(
    "has a card to add them on $name only where the app may lead there",
    async (buyingCase) => {
      const runnerHost = createFakeRunnerHost({
        appStorefront: enterBuyingCase(buyingCase),
      });
      onTestFinished(leaveBuyingCase);
      chooseAcme();
      profileTeams = [teamSubscription(100)];
      guideFacts.sandboxes = [sandboxSummaryFixture({ id: "sbx_1" })];
      mountTestSelectionAuthority({ hosts: [] });
      useStagedSandboxStore.getState().stage("start-page", created);
      onTestFinished(() => {
        useStagedSandboxStore.getState().clear("start-page");
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      render(
        <RunnerHostContext value={runnerHost}>
          <OwnEnvironmentAuthProvider binding={runtime.binding}>
            <QueryClientProvider client={queryClient}>
              <CreditsPayer />
            </QueryClientProvider>
          </OwnEnvironmentAuthProvider>
        </RunnerHostContext>,
      );
      await waitFor(() => {
        expect(authnRequestsFor("/api/sandboxes")).not.toHaveLength(0);
        expect(queryClient.isFetching()).toBe(0);
      });

      expect(screen.getByTestId("credits-payer").textContent).toBe(
        buyingCase.offer === "link" ? JSON.stringify(ACME_ACCOUNT) : "",
      );
    },
  );
});
