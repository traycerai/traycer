// What a support report reads of a computer's replaced secrets, and when: only
// while a report that carries its environment is open, added as it is sent.
interface ReaderHarness {
  hostId: string;
  methods: Set<string>;
  client: HostClient<HostRpcRegistry> | null;
}

const harness = vi.hoisted((): ReaderHarness => ({
  hostId: "host-env",
  methods: new Set<string>(),
  client: null,
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => harness.hostId,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => harness.client,
}));

vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: (_hostId: string | null, method: string) =>
    harness.methods.has(method),
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  configure,
  getConfig,
  render,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  EnvironmentSecretV12,
  EnvironmentSecretsRotationResponse,
  EnvironmentStatusResponseV12,
} from "@traycer/protocol/host/environment-schemas";
import {
  RETIRED_PROVIDER_VARIABLES,
  RETIRED_SECRET_ROW_FIELDS,
} from "@traycer/protocol/host/released-wire-rows";
import { authnSecret } from "@/components/settings/environment/__tests__/team-environment-cloud-handlers";
import {
  authnHostRowFixture,
  createOwnEnvironmentAuthRuntime,
  installOwnEnvironmentTransport,
  jsonResponse,
  signInOwnEnvironment,
  type OwnEnvironmentAuthRuntime,
  type OwnEnvironmentTransport,
  type OwnEnvironmentTransportRequest,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import { OwnEnvironmentAuthProvider } from "@/hooks/environment/__tests__/own-environment-auth-provider";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import {
  createReportIssueDraftContext,
  serializeReportIssuePrivateDiagnostics,
  type ReportIssueDraftContext,
} from "@/lib/report-issue-draft-context";
import {
  __resetSupportContextRegistryForTests,
  getSupportEnvironmentSection,
  knownField,
  useSupportContextRegistry,
} from "@/lib/support-context-registry";
import type { SupportEnvironmentRotation } from "@/lib/support-environment-section";
import { SupportEnvironmentBridge } from "@/providers/support-environment-bridge";
import { SupportRotationsRead } from "@/providers/support-rotations-read";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";

const HOST_ID = "host-env";
const TEAM_ENV_ID = "env-window-host";
const PERSONAL_ENV_ID = "env-personal";
const TEAM_NAME = "Acme Robotics ZZ_TEAM_NAME";

type EnvironmentStatusPrincipal = NonNullable<
  EnvironmentStatusResponseV12["principal"]
>;
type Rotation = NonNullable<EnvironmentSecretsRotationResponse["rotation"]>;

function secret(secretId: string, updatedAt: number): EnvironmentSecretV12 {
  return {
    ...RETIRED_SECRET_ROW_FIELDS,
    providerVariables: [...RETIRED_PROVIDER_VARIABLES],
    secretId,
    name: `NAME_${secretId}`,
    kind: "api_key",
    protocol: "https",
    destinations: ["api.stripe.com"],
    currentVersionId: "ver-2",
    revoked: false,
    updatedAt,
    variables: [],
  };
}

function rotation(state: Rotation["state"]): Rotation {
  return {
    rotationId: "rot-1",
    fromVersionId: "ver-1",
    toVersionId: "ver-2",
    state,
    issuedAt: 1_700_000_000_000,
    producers: [
      {
        producer: "worker",
        workerClass: "sandbox",
        incarnation: "inc-1",
        status: "acknowledged",
        evidence: [{ kind: "session_closed", count: 2 }],
      },
      {
        producer: "host",
        hostId: "host-9",
        incarnation: null,
        status: "applies_on_resume",
        evidence: null,
      },
    ],
  };
}

function rotationAnswer(state: Rotation["state"]): Response {
  return jsonResponse(200, { rotation: rotation(state), lastVerify: null });
}

function listAnswer(secrets: readonly EnvironmentSecretV12[]): Response {
  return jsonResponse(200, { secrets: secrets.map(authnSecret) });
}

/** Rotation answers a case lets through itself, by secret. */
function heldRotations(): {
  readonly answer: (secretId: string) => Promise<Response>;
  readonly release: (secretId: string, response: Response) => void;
} {
  const held = new Map<string, PromiseWithResolvers<Response>>();
  return {
    answer: (secretId) => {
      const pending = Promise.withResolvers<Response>();
      held.set(secretId, pending);
      return pending.promise;
    },
    release: (secretId, response) => {
      const pending = held.get(secretId);
      if (pending === undefined) throw new Error(`${secretId} was not asked`);
      pending.resolve(response);
    },
  };
}

interface AuthnSecrets {
  list: (environmentId: string) => Response | Promise<Response>;
  rotation: (secretId: string) => Response | Promise<Response>;
  hosts: (environmentId: string) => Response;
}

const AUTHN_HOST = authnHostRowFixture({
  hostId: HOST_ID,
  hostName: "window host",
  hostKind: "personal",
  hostPlatform: "linux",
  enrolledByUserId: null,
  boundAt: null,
  hasLocalRow: null,
});

let authRuntime: OwnEnvironmentAuthRuntime;
let authnTransport: OwnEnvironmentTransport;
let authn: AuthnSecrets;
let directory: {
  environments: ReadonlyArray<{
    readonly environmentId: string;
    readonly ownerKind: "user" | "organization";
    readonly ownerId: string;
    readonly roomId: string;
    readonly label: string;
  }>;
};

function route(
  request: OwnEnvironmentTransportRequest,
): Response | Promise<Response> | undefined {
  const path = request.url.pathname;
  if (path.endsWith("/hosts")) {
    return authn.hosts(path.split("/").at(-2) ?? "");
  }
  if (path.endsWith("/members")) {
    return jsonResponse(200, { viewer: { effectiveRole: "editor" } });
  }
  if (path.endsWith("/secrets")) {
    return authn.list(path.split("/").at(-2) ?? "");
  }
  if (path.endsWith("/rotation")) {
    return authn.rotation(path.split("/").at(-2) ?? "");
  }
  return undefined;
}

function secretRequests(): readonly OwnEnvironmentTransportRequest[] {
  return authnTransport.requests.filter((request) =>
    request.url.pathname.includes("/secrets"),
  );
}

function secretPaths(): readonly string[] {
  return secretRequests().map((request) =>
    request.url.pathname.replace("/api/v3/environments/", ""),
  );
}

/** The secrets whose state was asked, in the order asked. */
function asked(): readonly string[] {
  return secretPaths().flatMap((path) =>
    path.endsWith("/rotation") ? [path.split("/").at(-2) ?? ""] : [],
  );
}

interface Mounted {
  readonly queryClient: QueryClient;
  /** The signed-in part of the app goes; what is above the error screen stays. */
  readonly crash: () => void;
}

function mount(principal: "team" | "personal" | null): Mounted {
  harness.methods.add("environment.status");
  harness.methods.add("environment.setup.attempts");
  const named: Record<"team" | "personal", EnvironmentStatusPrincipal> = {
    team: { kind: "team", teamName: TEAM_NAME },
    personal: { kind: "personal" },
  };
  const { client } = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "environment.status": () =>
        environmentStatusFixture({
          principal: principal === null ? null : named[principal],
        }),
      "environment.setup.attempts": () => ({ attempts: [] }),
    },
  });
  harness.client = client;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const tree = (signedInPart: boolean): ReactNode => (
    <OwnEnvironmentAuthProvider binding={authRuntime.binding}>
      <QueryClientProvider client={queryClient}>
        {signedInPart ? <SupportEnvironmentBridge /> : null}
        <SupportRotationsRead />
      </QueryClientProvider>
    </OwnEnvironmentAuthProvider>
  );
  const view = render(tree(true));
  return { queryClient, crash: () => view.rerender(tree(false)) };
}

async function computerAnswered(): Promise<void> {
  await waitFor(() => {
    expect(getSupportEnvironmentSection().status).toBe("known");
  });
}

function openReport(): ReportIssueDraftContext {
  const draft = createReportIssueDraftContext({
    title: "It broke",
    message: null,
    code: null,
    source: null,
    capture: null,
  });
  act(() => useDesktopDialogStore.getState().openReportIssueDraft(draft));
  return draft;
}

function closeReport(): void {
  act(() => {
    const { reportIssueDraftId, closeReportIssueDraft } =
      useDesktopDialogStore.getState();
    closeReportIssueDraft(reportIssueDraftId);
  });
}

/** The environment as the report would be sent now. */
function sent(draft: ReportIssueDraftContext) {
  const field = serializeReportIssuePrivateDiagnostics(
    draft.privateDiagnostics,
  ).environment;
  if (field.status === "unavailable") {
    throw new Error("the report carries no environment");
  }
  return field.value;
}

function rows(
  draft: ReportIssueDraftContext,
): readonly (readonly [string, string])[] | null {
  const rotations: readonly SupportEnvironmentRotation[] | null =
    sent(draft).rotations;
  return rotations === null
    ? null
    : rotations.map((row) => [row.secretName, row.state] as const);
}

/** Nothing is still being read: what was going to be asked has been. */
async function readsSettled(queryClient: QueryClient): Promise<void> {
  await waitFor(() => {
    expect(queryClient.isFetching()).toBe(0);
  });
}

/** The computer's environment is noted, which is what a report reads from. */
async function environmentNamed(): Promise<void> {
  await waitFor(() => {
    expect(
      useSupportContextRegistry.getState().reportedEnvironment,
    ).not.toBeNull();
  });
}

const testingLibraryTimeout = getConfig().asyncUtilTimeout;

beforeEach(async () => {
  // Each step waits on a sign-in and several reads, which a loaded machine
  // does not finish in Testing Library's one second.
  configure({ asyncUtilTimeout: 15_000 });
  harness.hostId = HOST_ID;
  harness.methods.clear();
  harness.client = null;
  authn = {
    list: () => listAnswer([secret("sec-1", 1)]),
    rotation: () => rotationAnswer("enforced"),
    hosts: () => jsonResponse(200, { hosts: [AUTHN_HOST] }),
  };
  directory = {
    environments: [
      {
        environmentId: TEAM_ENV_ID,
        ownerKind: "organization",
        ownerId: "team-1",
        roomId: "room-team",
        label: "Acme",
      },
    ],
  };
  authnTransport = installOwnEnvironmentTransport(route, directory);
  authRuntime = createOwnEnvironmentAuthRuntime();
  await signInOwnEnvironment(authRuntime);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  authnTransport.restore();
  authRuntime.dispose();
  __resetSupportContextRegistryForTests();
  useDesktopDialogStore.setState(useDesktopDialogStore.getInitialState(), true);
  configure({ asyncUtilTimeout: testingLibraryTimeout });
});

describe("a support report's replaced secrets", () => {
  it("asks for no secret until a report is open, a refresh of everything included", async () => {
    const { queryClient } = mount("team");
    await computerAnswered();
    await environmentNamed();
    await readsSettled(queryClient);
    await act(() => queryClient.invalidateQueries());
    await readsSettled(queryClient);
    expect(secretPaths()).toEqual([]);

    openReport();

    await waitFor(() => {
      expect(asked()).toEqual(["sec-1"]);
    });
    expect(secretPaths()).toEqual([
      `${TEAM_ENV_ID}/secrets`,
      `${TEAM_ENV_ID}/secrets/sec-1/rotation`,
    ]);
  });

  it.each([
    ["team", TEAM_ENV_ID],
    ["personal", PERSONAL_ENV_ID],
  ] as const)(
    "sends a %s computer's secret with each producer of its replacement",
    async (principal, environmentId) => {
      if (principal === "personal") {
        authnTransport.restore();
        authnTransport = installOwnEnvironmentTransport(route, {
          environments: [
            {
              environmentId: PERSONAL_ENV_ID,
              ownerKind: "user",
              ownerId: "user-1",
              roomId: "room-personal",
              label: "Personal",
            },
          ],
        });
      }
      mount(principal);
      await computerAnswered();

      const draft = openReport();

      await waitFor(() => {
        expect(sent(draft).rotations).toHaveLength(1);
      });
      expect(sent(draft)).toMatchObject({
        hostId: HOST_ID,
        principal,
        setupAttempts: [],
      });
      expect(sent(draft).rotations).toEqual([
        {
          secretName: "NAME_sec-1",
          state: "enforced",
          producers: [
            {
              producer: "worker",
              workerClass: "sandbox",
              hostId: null,
              hostName: null,
              status: "acknowledged",
              evidence: [{ kind: "session_closed", count: 2 }],
            },
            {
              producer: "host",
              workerClass: null,
              hostId: "host-9",
              hostName: null,
              status: "applies_on_resume",
              evidence: null,
            },
          ],
        },
      ]);
      expect(secretPaths()).toEqual([
        `${environmentId}/secrets`,
        `${environmentId}/secrets/sec-1/rotation`,
      ]);
      // The team travels as a category; its name does not.
      expect(JSON.stringify(sent(draft))).not.toContain(TEAM_NAME);
    },
  );

  it("asks the last changed secrets first, four at a time, and leaves out one that fails", async () => {
    const held = heldRotations();
    authn.list = () =>
      listAnswer([1, 6, 3, 5, 2, 4].map((at) => secret(`sec-${at}`, at)));
    authn.rotation = held.answer;
    mount("team");
    await computerAnswered();
    const draft = openReport();

    await waitFor(() => {
      expect(asked()).toHaveLength(4);
    });
    expect(asked()).toEqual(["sec-6", "sec-5", "sec-4", "sec-3"]);

    held.release("sec-5", rotationAnswer("enforced"));
    await waitFor(() => {
      expect(asked()).toHaveLength(5);
    });
    expect(asked()[4]).toBe("sec-2");
    // Send now: what has answered goes, and nothing is waited for.
    expect(rows(draft)).toEqual([["NAME_sec-5", "enforced"]]);

    held.release("sec-6", jsonResponse(503, {}));
    await waitFor(() => {
      expect(asked()).toHaveLength(6);
    });
    for (const id of ["sec-4", "sec-3", "sec-2", "sec-1"]) {
      held.release(id, rotationAnswer("enforced"));
    }

    await waitFor(() => {
      expect(rows(draft)?.map(([name]) => name)).toEqual([
        "NAME_sec-5",
        "NAME_sec-4",
        "NAME_sec-3",
        "NAME_sec-2",
        "NAME_sec-1",
      ]);
    });
  });

  it("stops the list read when the report closes", async () => {
    authn.list = () => new Promise<Response>(() => undefined);
    mount("team");
    await computerAnswered();
    openReport();
    await waitFor(() => {
      expect(secretRequests()).toHaveLength(1);
    });
    expect(secretRequests()[0]?.signal?.aborted).toBe(false);

    closeReport();

    expect(secretRequests()[0]?.signal?.aborted).toBe(true);
  });

  it("asks for no more states once the report closes, and the next one starts from nothing", async () => {
    const held = heldRotations();
    authn.list = () =>
      listAnswer([1, 2, 3, 4, 5, 6].map((at) => secret(`sec-${at}`, at)));
    authn.rotation = held.answer;
    mount("team");
    await computerAnswered();
    const first = openReport();
    await waitFor(() => {
      expect(asked()).toHaveLength(4);
    });
    held.release("sec-6", rotationAnswer("enforced"));
    await waitFor(() => {
      expect(rows(first)).toHaveLength(1);
      expect(asked()).toHaveLength(5);
    });

    closeReport();
    const list = Promise.withResolvers<Response>();
    authn.list = () => list.promise;
    const second = openReport();
    expect(rows(second)).toBeNull();
    for (const id of ["sec-5", "sec-4", "sec-3", "sec-2"]) {
      held.release(id, rotationAnswer("enforced"));
    }
    list.resolve(listAnswer([secret("sec-9", 9)]));

    await waitFor(() => {
      expect(asked()).toContain("sec-9");
    });
    expect(asked().slice(5)).toEqual(["sec-9"]);
    expect(rows(second)).toEqual([]);
    held.release("sec-9", rotationAnswer("enforced"));
    await waitFor(() => {
      expect(rows(second)).toEqual([["NAME_sec-9", "enforced"]]);
    });
  });

  it("still reads on the error screen", async () => {
    const view = mount("team");
    await computerAnswered();
    await environmentNamed();
    await readsSettled(view.queryClient);
    view.crash();
    expect(secretPaths()).toEqual([]);

    const draft = openReport();

    await waitFor(() => {
      expect(rows(draft)).toEqual([["NAME_sec-1", "enforced"]]);
    });
  });

  it("is sent without rotations before the list answers, and without another computer's", async () => {
    const list = Promise.withResolvers<Response>();
    authn.list = () => list.promise;
    mount("team");
    await computerAnswered();
    const draft = openReport();
    await waitFor(() => {
      expect(secretRequests()).toHaveLength(1);
    });
    expect(rows(draft)).toBeNull();

    list.resolve(listAnswer([secret("sec-1", 1)]));
    await waitFor(() => {
      expect(rows(draft)).toEqual([["NAME_sec-1", "enforced"]]);
    });

    const elsewhere = serializeReportIssuePrivateDiagnostics({
      ...draft.privateDiagnostics,
      environment: knownField({
        ...sent(draft),
        hostId: "host-other",
        rotations: null,
      }),
    }).environment;
    expect(elsewhere).toMatchObject({
      status: "known",
      value: { hostId: "host-other", rotations: null },
    });
  });

  it("omits rotations from a moved computer's new environment on an earlier report", async () => {
    const movedEnvId = "env-team-moved";
    useAuthStore.setState({
      shareableTeams: [
        { teamId: "team-1", slug: "acme", avatarUrl: null },
        { teamId: "team-2", slug: "moved", avatarUrl: null },
      ],
    });
    authnTransport.restore();
    authnTransport = installOwnEnvironmentTransport(route, {
      environments: [
        {
          environmentId: TEAM_ENV_ID,
          ownerKind: "organization",
          ownerId: "team-1",
          roomId: "room-team",
          label: "Acme",
        },
        {
          environmentId: movedEnvId,
          ownerKind: "organization",
          ownerId: "team-2",
          roomId: "room-moved",
          label: "Moved",
        },
      ],
    });
    let currentEnvId = TEAM_ENV_ID;
    authn.hosts = (environmentId) =>
      jsonResponse(200, {
        hosts: environmentId === currentEnvId ? [AUTHN_HOST] : [],
      });
    authn.list = (environmentId) =>
      listAnswer([
        secret(environmentId === movedEnvId ? "sec-moved" : "sec-old", 1),
      ]);
    const { queryClient } = mount("team");
    await computerAnswered();
    await environmentNamed();
    const first = openReport();
    await waitFor(() => {
      expect(rows(first)).toEqual([["NAME_sec-old", "enforced"]]);
    });

    currentEnvId = movedEnvId;
    await act(() =>
      queryClient.refetchQueries({
        predicate: (query) => query.queryKey.includes("environment.host.list"),
      }),
    );
    await waitFor(() => {
      expect(useSupportContextRegistry.getState().reportedEnvironment).toEqual({
        hostId: HOST_ID,
        environmentId: movedEnvId,
      });
    });
    await readsSettled(queryClient);

    expect(
      secretPaths().some((path) => path.startsWith(`${movedEnvId}/`)),
    ).toBe(false);
    expect(rows(first)).toBeNull();

    const second = openReport();
    await waitFor(() => {
      expect(rows(second)).toEqual([["NAME_sec-moved", "enforced"]]);
    });
    expect(rows(first)).toBeNull();
  });

  it("keeps each answer until a new one replaces it when the list is read again", async () => {
    let secrets = [secret("sec-1", 3), secret("sec-2", 2), secret("sec-3", 1)];
    authn.list = () => listAnswer(secrets);
    authn.rotation = () => rotationAnswer("enforcing");
    const { queryClient } = mount("team");
    await computerAnswered();
    const draft = openReport();
    await waitFor(() => {
      expect(rows(draft)).toHaveLength(3);
    });

    const held = heldRotations();
    secrets = [secret("sec-1", 3), secret("sec-3", 1)];
    authn.rotation = held.answer;
    act(() => {
      void queryClient.invalidateQueries();
    });
    await waitFor(() => {
      expect(asked()).toHaveLength(5);
    });

    expect(rows(draft)).toEqual([
      ["NAME_sec-1", "enforcing"],
      ["NAME_sec-3", "enforcing"],
    ]);
    held.release("sec-1", rotationAnswer("enforced"));
    held.release("sec-3", jsonResponse(503, {}));
    await waitFor(() => {
      expect(rows(draft)).toEqual([
        ["NAME_sec-1", "enforced"],
        ["NAME_sec-3", "enforcing"],
      ]);
    });
  });

  it("asks each secret's state once, a replacement still moving included", async () => {
    authn.list = () => listAnswer([secret("sec-1", 2), secret("sec-2", 1)]);
    authn.rotation = (secretId) =>
      rotationAnswer(secretId === "sec-1" ? "accepted" : "enforced");
    // Before the mount, so the clock owns any timer a read arms.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mount("team");
    await computerAnswered();
    const draft = openReport();
    await waitFor(() => {
      expect(rows(draft)).toHaveLength(2);
    });

    await act(() => vi.advanceTimersByTimeAsync(10_000));

    expect(asked()).toEqual(["sec-1", "sec-2"]);
  });

  it("reads secrets only after the failed team host list's retry names the environment", async () => {
    const environmentB = "env-team-b";
    useAuthStore.setState({
      shareableTeams: [
        { teamId: "team-a", slug: "a", avatarUrl: null },
        { teamId: "team-b", slug: "b", avatarUrl: null },
      ],
    });
    authnTransport.restore();
    authnTransport = installOwnEnvironmentTransport(route, {
      environments: ["a", "b"].map((team) => ({
        environmentId: `env-team-${team}`,
        ownerKind: "organization",
        ownerId: `team-${team}`,
        roomId: `room-${team}`,
        label: team,
      })),
    });
    let environmentBFails = true;
    authn.hosts = (environmentId) => {
      if (environmentId !== environmentB) {
        return jsonResponse(200, { hosts: [] });
      }
      return environmentBFails
        ? jsonResponse(503, {})
        : jsonResponse(200, { hosts: [AUTHN_HOST] });
    };
    const { queryClient } = mount("team");
    await computerAnswered();
    const draft = openReport();
    await waitFor(() => {
      expect(
        queryClient.getQueryCache().findAll({
          predicate: (query) =>
            query.queryKey.includes("environment.host.list") &&
            query.state.status === "error",
        }),
      ).toHaveLength(1);
    });
    expect(secretPaths()).toEqual([]);
    expect(rows(draft)).toBeNull();

    environmentBFails = false;
    await act(() =>
      queryClient.refetchQueries({
        predicate: (query) =>
          query.queryKey.includes("environment.host.list") &&
          query.state.status === "error",
      }),
    );

    await waitFor(() => {
      expect(rows(draft)).toHaveLength(1);
    });
    expect(secretPaths()).toEqual([
      `${environmentB}/secrets`,
      `${environmentB}/secrets/sec-1/rotation`,
    ]);
  });

  it.each([
    ["every team's host list leaves the computer out", "team", "/hosts"],
    ["the computer names no principal", null, null],
    ["Personal's directory read failed", "personal", "/api/environments"],
  ] as const)("reads no secret when %s", async (_case, principal, asks) => {
    authn.hosts = () => jsonResponse(200, { hosts: [] });
    if (principal === "personal") {
      authnTransport.restore();
      authnTransport = installOwnEnvironmentTransport(
        (request) =>
          request.url.pathname === "/api/environments"
            ? jsonResponse(503, {})
            : route(request),
        directory,
      );
    }
    const { queryClient } = mount(principal);
    await computerAnswered();
    const draft = openReport();
    // The read that fails to name an environment has gone out and answered.
    if (asks !== null) {
      await waitFor(() => {
        expect(
          authnTransport.requests.some((request) =>
            request.url.pathname.endsWith(asks),
          ),
        ).toBe(true);
      });
    }
    await readsSettled(queryClient);

    expect(secretPaths()).toEqual([]);
    expect(rows(draft)).toBeNull();
  });
});
