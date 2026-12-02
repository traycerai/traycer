import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "fake-indexeddb/auto";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { act } from "react";
import userEvent from "@testing-library/user-event";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type {
  TeamChatAutoArchiveReadResult,
  TeamChatAutoArchiveSetRequest,
  TeamChatAutoArchiveWriteResult,
} from "@traycer-clients/shared/host-client/team-chat-auto-archive";
import type {
  AuthEra,
  RequestContextProvider,
} from "@traycer-clients/shared/auth/request-context-provider";
import {
  AuthService,
  SupersededAuthEraError,
  type ChosenSignIn,
} from "@/lib/auth/auth-service";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { useAuthStore } from "@/stores/auth/auth-store";

const ERA: AuthEra = { identity: "user-a", credentialGeneration: 1 };
const CHOSEN: ChosenSignIn = { identityGeneration: 1, userId: "user-a" };

type CredentialSignals = Pick<
  RequestContextProvider,
  "onChange" | "onBearerRotated" | "onSessionVerified"
>;

/** No credential change ever happens under the fake. */
const NO_CREDENTIAL_CHANGE: CredentialSignals = {
  onChange: () => () => {},
  onBearerRotated: () => () => {},
  onSessionVerified: () => () => {},
};

interface RowAuth {
  getRequestContextProvider(): CredentialSignals;
  currentAuthEra(): AuthEra;
  chosenSignIn(): ChosenSignIn;
  getTeamChatAutoArchive(
    teamId: string,
    era: AuthEra,
  ): Promise<TeamChatAutoArchiveReadResult>;
  setTeamChatAutoArchive(
    teamId: string,
    request: TeamChatAutoArchiveSetRequest,
    chosenBy: ChosenSignIn,
  ): Promise<TeamChatAutoArchiveWriteResult>;
}

const mocks = vi.hoisted(() => ({
  read: vi.fn<
    (teamId: string, era: AuthEra) => Promise<TeamChatAutoArchiveReadResult>
  >(),
  write:
    vi.fn<
      (
        teamId: string,
        request: TeamChatAutoArchiveSetRequest,
        chosenBy: ChosenSignIn,
      ) => Promise<TeamChatAutoArchiveWriteResult>
    >(),
  list: { current: { environments: [] as unknown[] } },
  binding: { current: null as RowAuth | null },
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ auth: mocks.binding.current }),
}));
vi.mock("@/hooks/bots/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({ data: mocks.list.current }),
}));

import { TeamChatAutoArchiveRow } from "@/components/settings/environment/team-chat-auto-archive-row";

const ACME: EnvironmentDescriptorV11 = {
  environmentId: "env-a",
  ownerKind: "organization",
  ownerId: "team-a",
  roomId: "room-a",
  label: "Acme",
  effectiveRole: "editor",
  kind: "team",
  hostCount: 1,
  providerHandle: null,
};

const SAVED = {
  enabled: true,
  includeUserCreated: false,
  idleSeconds: 604_800,
  updatedAt: 1_763_100_000_000,
};

const services: AuthService[] = [];
const fetchRestorers: Array<() => void> = [];

function renderRow(role: "admin" | "editor" | "viewer"): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(<TeamChatAutoArchiveRow environmentId="env-a" role={role} />, {
    wrapper: (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    ),
  });
}

function mainSwitch(): HTMLElement {
  return screen.getByRole("switch", {
    name: "Archive idle agents automatically",
  });
}

beforeEach(() => {
  mocks.list.current = { environments: [ACME] };
  mocks.binding.current = {
    getRequestContextProvider: () => NO_CREDENTIAL_CHANGE,
    currentAuthEra: (): AuthEra => ERA,
    chosenSignIn: (): ChosenSignIn => CHOSEN,
    getTeamChatAutoArchive: mocks.read,
    setTeamChatAutoArchive: mocks.write,
  };
  mocks.read.mockReset();
  mocks.write.mockReset();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-a", username: "user-a" },
  });
});

afterEach(() => {
  cleanup();
  while (services.length > 0) services.pop()?.dispose();
  while (fetchRestorers.length > 0) fetchRestorers.pop()?.();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  mocks.binding.current = null;
});

const VALIDATION_URL = "http://localhost:5005/api/v3/user/negotiated";

function profileResponse(): Response {
  return new Response(
    JSON.stringify({
      user: {
        id: "user-a",
        name: "user-a",
        providerId: "gh-user-a",
        providerHandle: "user-a",
        providerType: "GITHUB",
        email: "user-a@example.com",
        avatarUrl: null,
        activatedAt: null,
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
        lastSeenAt: null,
        privacyMode: false,
        isLearningEnabled: true,
      },
      userSubscription: {
        id: "sub-user-a",
        userID: "user-a",
        orgID: null,
        teamID: null,
        customerId: "cus-user-a",
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
        subscriptionExpiry: null,
        trialEndsAt: null,
        subscriptionStatus: "FREE",
        hasPaymentMethod: false,
        isInTrial: false,
        rechargeRateSeconds: 0,
      },
      teamSubscriptions: [],
      payAsYouGoUsage: { allowPayAsYouGo: false },
    }),
    {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "x-traycer-user-record-version": "2.0",
      },
    },
  );
}

interface AuthenticatedRow {
  readonly host: MockRunnerHost;
  readonly service: AuthService;
  readonly readCount: () => number;
  readonly didSupersedeRead: () => boolean;
}

async function renderAuthenticatedRow(
  read: (
    readNumber: number,
    bearer: string,
  ) => Promise<TeamChatAutoArchiveReadResult>,
  retry: boolean,
): Promise<AuthenticatedRow> {
  const originalFetch = globalThis.fetch;
  fetchRestorers.push(() => {
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      writable: true,
      value: originalFetch,
    });
  });
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: (input: unknown): Promise<Response> =>
      String(input) === VALIDATION_URL
        ? Promise.resolve(profileResponse())
        : Promise.resolve(new Response(null, { status: 500 })),
  });
  const host = new MockRunnerHost({
    signInUrl:
      "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const service = new AuthService({ runnerHost: host });
  services.push(service);
  let reads = 0;
  let didSupersedeRead = false;
  const getTeamChatAutoArchive = service.getTeamChatAutoArchive.bind(service);
  vi.spyOn(service, "getTeamChatAutoArchive").mockImplementation(
    async (...args) => {
      try {
        return await getTeamChatAutoArchive(...args);
      } catch (error) {
        if (error instanceof SupersededAuthEraError) didSupersedeRead = true;
        throw error;
      }
    },
  );
  vi.spyOn(host, "getTeamChatAutoArchive").mockImplementation(
    (_token, _teamId) => {
      reads += 1;
      return read(reads, service.getCurrentSessionSnapshot().token);
    },
  );
  await host.tokenStore.signIn(
    { token: "token-a", refreshToken: "token-a-refresh" },
    { id: "user-a", email: "user-a@example.com", name: "user-a" },
  );
  await service.start();
  mocks.binding.current = service;
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        // The app's hash: a live service in a key is named by identity.
        queryKeyHashFn: hashAppQueryKey,
        retry: retry ? 1 : false,
        retryDelay: 0,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
      },
      mutations: { retry: false },
    },
  });
  render(<TeamChatAutoArchiveRow environmentId="env-a" role="editor" />, {
    wrapper: (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    ),
  });
  return {
    host,
    service,
    readCount: () => reads,
    didSupersedeRead: () => didSupersedeRead,
  };
}

describe("TeamChatAutoArchiveRow", () => {
  it("shows a team that never saved one off, and an Editor's switch saves it on", async () => {
    mocks.read.mockResolvedValue({ kind: "ok", record: null });
    mocks.write.mockResolvedValue({
      kind: "ok",
      record: { ...SAVED, idleSeconds: 3600, updatedAt: 1 },
    });
    renderRow("editor");

    await waitFor(() =>
      expect(mainSwitch().hasAttribute("disabled")).toBe(false),
    );
    expect(mainSwitch().getAttribute("aria-checked")).toBe("false");
    expect(mocks.read).toHaveBeenCalledWith("team-a", ERA);
    expect(
      screen.getByText("Tidy up chats agents started once they go quiet."),
    ).toBeTruthy();

    await userEvent.click(mainSwitch());

    expect(mocks.write).toHaveBeenCalledExactlyOnceWith(
      "team-a",
      { enabled: true, includeUserCreated: false, idleSeconds: 3600 },
      CHOSEN,
    );
    expect(
      await screen.findByText("Include chats members started"),
    ).toBeTruthy();
    expect(
      screen.getByText("Terminal agent chats count as started by a member"),
    ).toBeTruthy();
  });

  it("shows a reader who may not change it the saved value with every control greyed out", async () => {
    mocks.read.mockResolvedValue({ kind: "ok", record: SAVED });
    renderRow("viewer");

    expect(
      await screen.findByText("Include chats members started"),
    ).toBeTruthy();
    expect(mainSwitch().getAttribute("aria-checked")).toBe("true");
    for (const control of screen.getAllByRole("switch")) {
      expect(control.hasAttribute("disabled")).toBe(true);
    }
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("says the read failed without naming a host when the read is refused", async () => {
    mocks.read.mockResolvedValue({ kind: "forbidden" });
    renderRow("admin");

    expect(await screen.findByText("Couldn't read this setting.")).toBeTruthy();
    expect(screen.queryByText(/from this host/)).toBeNull();
    expect(mainSwitch().hasAttribute("disabled")).toBe(true);
  });

  it("retries an unauthorized read after the same user's bearer rotates", async () => {
    let recovered = false;
    const row = await renderAuthenticatedRow(
      async () =>
        recovered
          ? { kind: "ok", record: SAVED }
          : { kind: "unauthorized" },
      true,
    );

    expect(await screen.findByText("Couldn't read this setting.")).toBeTruthy();
    expect(row.readCount()).toBe(2);
    expect(mainSwitch().hasAttribute("disabled")).toBe(true);

    recovered = true;
    await row.host.tokenStore.signIn(
      { token: "token-a2", refreshToken: "token-a2-refresh" },
      { id: "user-a", email: "user-a@example.com", name: "user-a" },
    );
    await vi.waitFor(() => {
      expect(row.service.getCurrentSessionSnapshot().token).toBe("token-a2");
    });

    await waitFor(() => {
      expect(mainSwitch().hasAttribute("disabled")).toBe(false);
      expect(mainSwitch().getAttribute("aria-checked")).toBe("true");
    });
    expect(screen.queryByText("Couldn't read this setting.")).toBeNull();
  });

  it("re-reads when a bearer rotates during an in-flight read superseded by that rotation", async () => {
    let releaseFirstRead: (() => void) | null = null;
    const row = await renderAuthenticatedRow(
      (readNumber) =>
        readNumber === 1
          ? new Promise((resolve) => {
              releaseFirstRead = () => resolve({ kind: "unauthorized" });
            })
          : Promise.resolve({ kind: "ok", record: SAVED }),
      false,
    );
    await vi.waitFor(() => expect(row.readCount()).toBe(1));

    await row.host.tokenStore.signIn(
      { token: "token-a2", refreshToken: "token-a2-refresh" },
      { id: "user-a", email: "user-a@example.com", name: "user-a" },
    );
    await vi.waitFor(() => {
      expect(row.service.getCurrentSessionSnapshot().token).toBe("token-a2");
    });
    releaseFirstRead?.();

    expect(
      await screen.findByText("Include chats members started"),
    ).toBeTruthy();
    expect(mainSwitch().getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByText("Couldn't read this setting.")).toBeNull();
    expect(row.readCount()).toBe(2);
    expect(row.didSupersedeRead()).toBe(true);
  });

  it("does not retry an unchanged unauthorized read after its retry window", async () => {
    const row = await renderAuthenticatedRow(
      async () => ({ kind: "unauthorized" }),
      true,
    );
    expect(await screen.findByText("Couldn't read this setting.")).toBeTruthy();
    expect(row.readCount()).toBe(2);

    vi.useFakeTimers();
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(row.readCount()).toBe(2);
    expect(mainSwitch().hasAttribute("disabled")).toBe(true);
  });
});
