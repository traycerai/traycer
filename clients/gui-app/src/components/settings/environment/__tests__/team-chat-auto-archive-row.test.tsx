import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "fake-indexeddb/auto";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
import { subscribeSignInReadsReask } from "@/lib/auth/sign-in-moves";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { authQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { profileResponse } from "./team-chat-auto-archive-test-support";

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
const signInReadUnsubscribers: Array<() => void> = [];

function renderRow(role: "admin" | "editor" | "viewer"): void {
  renderRowWith(
    role,
    new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    }),
  );
}

function renderRowWith(
  role: "admin" | "editor" | "viewer",
  queryClient: QueryClient,
): void {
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
  while (signInReadUnsubscribers.length > 0) signInReadUnsubscribers.pop()?.();
  while (services.length > 0) services.pop()?.dispose();
  while (fetchRestorers.length > 0) fetchRestorers.pop()?.();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  mocks.binding.current = null;
});

const VALIDATION_URL = "http://localhost:5005/api/v3/user/negotiated";

interface AuthenticatedRow {
  readonly host: MockRunnerHost;
  readonly service: AuthService;
  readonly queryClient: QueryClient;
  readonly queryKey: readonly unknown[];
  readonly readBearers: () => readonly string[];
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
        ? Promise.resolve(profileResponse("user-a"))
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
  const readBearers: string[] = [];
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
    (token, _teamId) => {
      readBearers.push(token);
      return read(readBearers.length, token);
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
  signInReadUnsubscribers.push(
    subscribeSignInReadsReask({ auth: service, queryClient }),
  );
  renderRowWith("editor", queryClient);
  return {
    host,
    service,
    queryClient,
    queryKey: authQueryKeys.teamChatAutoArchive(service, "user-a", "team-a"),
    readBearers: () => [...readBearers],
    readCount: () => readBearers.length,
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
    const row = await renderAuthenticatedRow(
      (_readNumber, bearer) =>
        Promise.resolve(
          bearer === "token-a2"
            ? { kind: "ok", record: SAVED }
            : { kind: "unauthorized" },
        ),
      true,
    );

    expect(await screen.findByText("Couldn't read this setting.")).toBeTruthy();
    expect(row.readCount()).toBe(2);
    expect(mainSwitch().hasAttribute("disabled")).toBe(true);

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
    expect(row.readBearers()).toEqual(["token-a", "token-a", "token-a2"]);
  });

  it("re-reads when a bearer rotates during an in-flight read superseded by that rotation", async () => {
    const firstRead: { release: (() => void) | null } = { release: null };
    const row = await renderAuthenticatedRow(
      (readNumber, bearer) =>
        readNumber === 1
          ? new Promise((resolve) => {
              firstRead.release = () => resolve({ kind: "unauthorized" });
            })
          : Promise.resolve(
              bearer === "token-a2"
                ? { kind: "ok", record: SAVED }
                : { kind: "unauthorized" },
            ),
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
    firstRead.release?.();

    expect(
      await screen.findByText("Include chats members started"),
    ).toBeTruthy();
    expect(mainSwitch().getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByText("Couldn't read this setting.")).toBeNull();
    expect(row.readCount()).toBe(2);
    expect(row.didSupersedeRead()).toBe(true);
    expect(row.readBearers()).toEqual(["token-a", "token-a2"]);
  });

  it("retries one cycle after a same-user rotation while unauthorized remains", async () => {
    const row = await renderAuthenticatedRow(
      () => Promise.resolve({ kind: "unauthorized" }),
      true,
    );
    expect(await screen.findByText("Couldn't read this setting.")).toBeTruthy();
    expect(row.readBearers()).toEqual(["token-a", "token-a"]);

    await row.host.tokenStore.signIn(
      { token: "token-a2", refreshToken: "token-a2-refresh" },
      { id: "user-a", email: "user-a@example.com", name: "user-a" },
    );
    await vi.waitFor(() => {
      expect(row.service.getCurrentSessionSnapshot().token).toBe("token-a2");
    });
    await waitFor(() => {
      expect(row.readBearers()).toEqual([
        "token-a",
        "token-a",
        "token-a2",
        "token-a2",
      ]);
      expect(row.queryClient.isFetching()).toBe(0);
    });
    expect(row.readCount()).toBe(4);
    expect(mainSwitch().hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Couldn't read this setting.")).toBeTruthy();
  });

  it("re-reads a rejected in-flight request after a same-user rotation", async () => {
    const firstRead: {
      reject: (() => void) | null;
    } = { reject: null };
    const row = await renderAuthenticatedRow(
      (readNumber, bearer) =>
        readNumber === 1
          ? new Promise((_resolve, reject) => {
              firstRead.reject = () => reject(new Error("IPC request failed"));
            })
          : Promise.resolve(
              bearer === "token-a2"
                ? { kind: "ok", record: SAVED }
                : { kind: "unauthorized" },
            ),
      false,
    );
    await vi.waitFor(() => expect(row.readBearers()).toEqual(["token-a"]));

    await row.host.tokenStore.signIn(
      { token: "token-a2", refreshToken: "token-a2-refresh" },
      { id: "user-a", email: "user-a@example.com", name: "user-a" },
    );
    await vi.waitFor(() => {
      expect(row.service.getCurrentSessionSnapshot().token).toBe("token-a2");
    });
    firstRead.reject?.();

    expect(
      await screen.findByText("Include chats members started"),
    ).toBeTruthy();
    expect(mainSwitch().getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByText("Couldn't read this setting.")).toBeNull();
    expect(row.readBearers()).toEqual(["token-a", "token-a2"]);
  });

  it("joins the cached-data read across two same-user rotations", async () => {
    const firstRotatedRead: { release: (() => void) | null } = {
      release: null,
    };
    const secondRotatedRead: { release: (() => void) | null } = {
      release: null,
    };
    const row = await renderAuthenticatedRow((readNumber, bearer) => {
      if (readNumber === 1)
        return Promise.resolve({ kind: "ok", record: SAVED });
      if (readNumber === 2) return Promise.resolve({ kind: "unauthorized" });
      if (readNumber === 3)
        return new Promise((resolve) => {
          firstRotatedRead.release = () =>
            resolve({ kind: "unauthorized" });
        });
      return new Promise((resolve) => {
        secondRotatedRead.release = () =>
          resolve(
            bearer === "token-a3"
              ? { kind: "ok", record: SAVED }
              : { kind: "unauthorized" },
          );
      });
    }, false);

    expect(
      await screen.findByText("Include chats members started"),
    ).toBeTruthy();
    await row.queryClient.refetchQueries({
      queryKey: row.queryKey,
      exact: true,
    });
    expect(row.queryClient.getQueryData(row.queryKey)).toEqual(SAVED);
    expect(row.readBearers()).toEqual(["token-a", "token-a"]);

    await row.host.tokenStore.signIn(
      { token: "token-a2", refreshToken: "token-a2-refresh" },
      { id: "user-a", email: "user-a@example.com", name: "user-a" },
    );
    await vi.waitFor(() => {
      expect(row.service.getCurrentSessionSnapshot().token).toBe("token-a2");
      expect(row.readBearers()).toEqual(["token-a", "token-a", "token-a2"]);
    });
    expect(row.queryClient.getQueryState(row.queryKey)?.status).toBe("error");

    await row.host.tokenStore.signIn(
      { token: "token-a3", refreshToken: "token-a3-refresh" },
      { id: "user-a", email: "user-a@example.com", name: "user-a" },
    );
    await vi.waitFor(() =>
      expect(row.service.getCurrentSessionSnapshot().token).toBe("token-a3"),
    );
    expect(row.readBearers()).toEqual([
      "token-a",
      "token-a",
      "token-a2",
    ]);
    firstRotatedRead.release?.();
    await vi.waitFor(() =>
      expect(row.readBearers()).toEqual([
        "token-a",
        "token-a",
        "token-a2",
        "token-a3",
      ]),
    );
    expect(row.readBearers().filter((bearer) => bearer === "token-a3")).toHaveLength(1);
    secondRotatedRead.release?.();

    await waitFor(() => {
      expect(row.readBearers()).toEqual([
        "token-a",
        "token-a",
        "token-a2",
        "token-a3",
      ]);
      expect(row.queryClient.isFetching()).toBe(0);
      expect(row.queryClient.getQueryState(row.queryKey)?.status).toBe(
        "success",
      );
    });
    expect(row.queryClient.getQueryData(row.queryKey)).toEqual(SAVED);
    expect(mainSwitch().hasAttribute("disabled")).toBe(false);
    expect(mainSwitch().getAttribute("aria-checked")).toBe("true");
    expect(row.didSupersedeRead()).toBe(true);
  });
});
