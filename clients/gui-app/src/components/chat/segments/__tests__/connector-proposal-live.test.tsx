import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentConnectorsResponse } from "@traycer/protocol/environment/connector-installs";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { ChatConnectorProposalRequest } from "@traycer/protocol/host/chat/connector-proposal";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
  type EnvironmentCloudSource,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import { ChatTranscriptProvider } from "@/components/chat/chat-transcript-context";
import {
  ConnectorProposalLive,
  type ProposalServicesReader,
} from "@/components/chat/segments/connector-proposal-live";
import {
  registerUnifiedConnectorConnect,
  type UnifiedConnectorConnect,
} from "@/components/chat/segments/connector-proposal-connect";
import type {
  ProposalEnvironmentAnswer,
  ProposalEnvironmentResolver,
} from "@/components/chat/segments/connector-proposal-policy";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { OwnEnvironmentAuthProvider } from "@/hooks/environment/__tests__/own-environment-auth-provider";
import {
  authnHostRowFixture,
  createOwnEnvironmentAuthRuntime,
  installOwnEnvironmentTransport,
  jsonResponse,
  signInOwnEnvironment,
  signInOwnEnvironmentAs,
  WINDOW_HOST,
  type OwnEnvironmentAuthRuntime,
  type OwnEnvironmentTransport,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import {
  useAuthStore,
  type AuthContextMetadata,
  type AuthProfile,
  type AuthStatus,
  type EpicShareableTeam,
} from "@/stores/auth/auth-store";

const EPIC_ID = "epic-1";
const CHAT_ID = "chat-1";
const HOST_ID = "host-1";
const BLOCK_ID = "block-1";
const ENVIRONMENT_ID = "env-1";
const VIEWER_ID = "user-1";
const CATALOGUE_ID = "slack";
const SERVER_ID = "11111111-1111-4111-8111-111111111111";

const ENVIRONMENT_QUERY = {
  taskId: EPIC_ID,
  chatId: CHAT_ID,
  ownerUserId: null,
} as const;

interface AuthSnapshot {
  readonly status: AuthStatus;
  readonly contextMetadata: AuthContextMetadata | null;
  readonly profile: AuthProfile | null;
  readonly shareableTeams: ReadonlyArray<EpicShareableTeam>;
}

let previousAuth: AuthSnapshot | null = null;
let queryClient: QueryClient | null = null;
let runtime: OwnEnvironmentAuthRuntime | null = null;
let transport: OwnEnvironmentTransport | null = null;

function releaseRegistration(): void {
  const unregister = registerUnifiedConnectorConnect(() => undefined);
  unregister();
}

beforeEach(async () => {
  releaseRegistration();
  const state = useAuthStore.getState();
  previousAuth = {
    status: state.status,
    contextMetadata: state.contextMetadata,
    profile: state.profile,
    shareableTeams: state.shareableTeams,
  };
  transport = installOwnEnvironmentTransport(() => undefined, {
    environments: [],
  });
  runtime = createOwnEnvironmentAuthRuntime();
  await signInOwnEnvironment(runtime);
});

afterEach(() => {
  cleanup();
  queryClient?.clear();
  queryClient = null;
  releaseRegistration();
  transport?.restore();
  transport = null;
  runtime?.dispose();
  runtime = null;
  resetNegotiatedManifests();
  if (previousAuth !== null) {
    useAuthStore.setState({
      status: previousAuth.status,
      contextMetadata: previousAuth.contextMetadata,
      profile: previousAuth.profile,
      shareableTeams: previousAuth.shareableTeams,
    });
    previousAuth = null;
  }
});

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: ((value: T) => void) | null = null;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return {
    promise,
    resolve: (value) => {
      if (resolve === null) throw new Error("deferred resolve missing");
      resolve(value);
    },
  };
}

function fakeCloud(onOriginSignIn: boolean): EnvironmentCloud {
  const transport: EnvironmentCloud["transport"] = () => {
    throw new Error("connector-services transport.send");
  };
  return {
    authnBaseUrl: "https://cloud.invalid",
    bearer: {
      kind: "cloud",
      getBearerToken: () => "test-bearer",
    },
    transport,
    onOriginSignIn: () => onOriginSignIn,
  };
}

function listed(
  catalogueId: string,
  toolsStatus: "connected" | "disconnected",
): EnvironmentConnectorsResponse {
  return {
    connectors: [
      {
        catalogueId,
        tools:
          toolsStatus === "connected"
            ? { status: "connected", serverId: SERVER_ID }
            : { status: "disconnected", serverId: null },
        events: null,
      },
    ],
  };
}

interface LiveRender {
  readonly queryClient: QueryClient;
  rebind(binding: HostRuntimeBinding<HostRpcRegistry>): void;
}

function renderLive(props: {
  readonly blockId?: string;
  readonly environmentResolver: ProposalEnvironmentResolver | undefined;
  readonly servicesReader: ProposalServicesReader;
  readonly connect: UnifiedConnectorConnect | null | undefined;
  readonly dismiss:
    | ((request: ChatConnectorProposalRequest) => void)
    | undefined;
  readonly onOriginSignIn: boolean;
  readonly transcriptHostId?: string;
  readonly binding?: HostRuntimeBinding<HostRpcRegistry>;
}): LiveRender {
  if (runtime === null) throw new Error("auth runtime was not started");
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
      mutations: { retry: false },
    },
  });
  queryClient = client;
  const cloudSource: EnvironmentCloudSource = () =>
    fakeCloud(props.onOriginSignIn);
  const holder: { binding: HostRuntimeBinding<HostRpcRegistry> } = {
    binding: props.binding ?? runtime.binding,
  };
  const transcriptHostId = props.transcriptHostId;
  const tree = (): ReactNode => (
    <QueryClientProvider client={client}>
      <OwnEnvironmentAuthProvider binding={holder.binding}>
        <ChatTileSessionContext
          value={{ epicId: EPIC_ID, address: CHAT_ID, hostId: HOST_ID }}
        >
          <TranscriptHost hostId={transcriptHostId}>
            <ConnectorProposalLive
              blockId={props.blockId ?? BLOCK_ID}
              catalogueId={CATALOGUE_ID}
              dismissed={false}
              environmentResolver={props.environmentResolver}
              servicesReader={props.servicesReader}
              connect={props.connect}
              dismiss={props.dismiss}
              cloudSource={cloudSource}
            />
          </TranscriptHost>
        </ChatTileSessionContext>
      </OwnEnvironmentAuthProvider>
    </QueryClientProvider>
  );
  const rendered = render(tree());
  return {
    queryClient: client,
    rebind(binding: HostRuntimeBinding<HostRpcRegistry>): void {
      holder.binding = binding;
      rendered.rerender(tree());
    },
  };
}

function TranscriptHost(props: {
  readonly hostId: string | undefined;
  readonly children: ReactNode;
}): ReactNode {
  if (props.hostId === undefined) return props.children;
  return (
    <ChatTranscriptProvider
      value={{ chatId: CHAT_ID, hostId: props.hostId, payerHostId: null }}
    >
      {props.children}
    </ChatTranscriptProvider>
  );
}

interface ReaderProbe {
  readonly reader: ProposalServicesReader;
  readonly count: () => number;
}

function readerProbe(
  response: EnvironmentConnectorsResponse | null,
): ReaderProbe {
  let count = 0;
  return {
    count: () => count,
    reader: () => {
      count += 1;
      if (response === null) {
        return Promise.reject(new Error("connector services were read"));
      }
      return Promise.resolve(response);
    },
  };
}

function environmentAnswer(environmentId: string): ProposalEnvironmentResolver {
  return {
    resolve: () => Promise.resolve({ kind: "environment", environmentId }),
  };
}

const PERSONAL_ID = "env-personal";
const TEAM_A_ID = "env-team-a";
const TEAM_B_ID = "env-team-b";

const windowHost = authnHostRowFixture({
  hostId: WINDOW_HOST,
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

const personalDirectory: EnvironmentListResponseV11 = {
  environments: [
    {
      environmentId: PERSONAL_ID,
      ownerKind: "user",
      ownerId: VIEWER_ID,
      roomId: "room-personal",
      label: "Personal",
      effectiveRole: "owner",
      kind: "personal",
      hostCount: 1,
      providerHandle: null,
    },
  ],
};

const teamDirectory: EnvironmentListResponseV11 = {
  environments: [
    {
      environmentId: TEAM_A_ID,
      ownerKind: "organization",
      ownerId: "team-1",
      roomId: "room-a",
      label: "Team A",
      effectiveRole: "owner",
      kind: "team",
      hostCount: 1,
      providerHandle: null,
    },
    {
      environmentId: TEAM_B_ID,
      ownerKind: "organization",
      ownerId: "team-2",
      roomId: "room-b",
      label: "Team B",
      effectiveRole: "owner",
      kind: "team",
      hostCount: 1,
      providerHandle: null,
    },
  ],
};

function serveDirectory(
  directory: EnvironmentListResponseV11,
  route: (url: URL, method: string) => Response | undefined,
): void {
  transport?.restore();
  transport = installOwnEnvironmentTransport(
    (request) => {
      const routed = route(request.url, request.method);
      if (routed !== undefined) return routed;
      if (request.url.pathname === "/api/environments") {
        return jsonResponse(200, { environments: directory.environments });
      }
      return undefined;
    },
    { environments: directory.environments },
  );
}

function placementBinding(
  handlers: MockHandlerMap<HostRpcRegistry>,
  methods: readonly string[],
): HostRuntimeBinding<HostRpcRegistry> {
  if (runtime === null) throw new Error("auth runtime was not started");
  const built = buildEnvironmentClient({ hostId: WINDOW_HOST, handlers });
  recordNegotiatedHostMethods(WINDOW_HOST, methods);
  return { ...runtime.binding, hostClient: built.spine, hostId: WINDOW_HOST };
}

function expectNoUrlOrReason(): void {
  expect(document.body.textContent).not.toMatch(/https?:\/\//);
  expect(document.body.textContent).not.toMatch(/reason/i);
}

async function settleResolver(
  gate: Deferred<ProposalEnvironmentAnswer>,
  answer: ProposalEnvironmentAnswer,
): Promise<void> {
  await act(async () => {
    gate.resolve(answer);
    await gate.promise;
  });
  await act(async () => {
    await Promise.resolve();
  });
}

describe("ConnectorProposalLive", () => {
  it("shows Slack with Dismiss when the resolver is unavailable", async () => {
    const gate = deferred<ProposalEnvironmentAnswer>();
    const resolve = vi.fn(() => gate.promise);
    const services = readerProbe(null);
    const connect = vi.fn<UnifiedConnectorConnect>();
    renderLive({
      environmentResolver: { resolve },
      servicesReader: services.reader,
      connect,
      dismiss: vi.fn(),
      onOriginSignIn: true,
    });

    await waitFor(() => {
      expect(resolve).toHaveBeenCalledWith(ENVIRONMENT_QUERY);
    });
    await settleResolver(gate, { kind: "unavailable" });

    expect(screen.getByText("Slack")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    expect(services.count()).toBe(0);
    expect(connect).not.toHaveBeenCalled();
    expectNoUrlOrReason();
  });

  it("does not read services when origin sign-in is false", async () => {
    const gate = deferred<ProposalEnvironmentAnswer>();
    const resolve = vi.fn(() => gate.promise);
    const services = readerProbe(null);
    renderLive({
      environmentResolver: { resolve },
      servicesReader: services.reader,
      connect: vi.fn(),
      dismiss: vi.fn(),
      onOriginSignIn: false,
    });

    await waitFor(() => {
      expect(resolve).toHaveBeenCalledWith(ENVIRONMENT_QUERY);
    });
    await settleResolver(gate, {
      kind: "environment",
      environmentId: ENVIRONMENT_ID,
    });

    expect(services.count()).toBe(0);
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("does not read services when the viewer is empty", async () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "", username: "viewer" },
    });
    const gate = deferred<ProposalEnvironmentAnswer>();
    const resolve = vi.fn(() => gate.promise);
    const services = readerProbe(null);
    renderLive({
      environmentResolver: { resolve },
      servicesReader: services.reader,
      connect: vi.fn(),
      dismiss: vi.fn(),
      onOriginSignIn: true,
    });

    await waitFor(() => {
      expect(resolve).toHaveBeenCalledWith(ENVIRONMENT_QUERY);
    });
    await settleResolver(gate, {
      kind: "environment",
      environmentId: ENVIRONMENT_ID,
    });

    expect(services.count()).toBe(0);
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("does not read services when the status is not signed-in", async () => {
    useAuthStore.setState({ status: "signed-out" });
    const gate = deferred<ProposalEnvironmentAnswer>();
    const resolve = vi.fn(() => gate.promise);
    const services = readerProbe(null);
    renderLive({
      environmentResolver: { resolve },
      servicesReader: services.reader,
      connect: vi.fn(),
      dismiss: vi.fn(),
      onOriginSignIn: true,
    });

    await waitFor(() => {
      expect(resolve).toHaveBeenCalledWith(ENVIRONMENT_QUERY);
    });
    await settleResolver(gate, {
      kind: "environment",
      environmentId: ENVIRONMENT_ID,
    });

    expect(services.count()).toBe(0);
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("hides the card when the list omits the catalogue id", async () => {
    const services = readerProbe(listed("github", "connected"));
    renderLive({
      environmentResolver: {
        resolve: () =>
          Promise.resolve({
            kind: "environment",
            environmentId: ENVIRONMENT_ID,
          }),
      },
      servicesReader: services.reader,
      connect: vi.fn(),
      dismiss: vi.fn(),
      onOriginSignIn: true,
    });

    await waitFor(() => {
      expect(services.count()).toBeGreaterThan(0);
      expect(screen.queryByTestId("connector-proposal")).toBeNull();
    });
    expect(screen.queryByText("Slack")).toBeNull();
    expectNoUrlOrReason();
  });

  it("shows Connected and does not call connect when tools are connected", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    const services = readerProbe(listed(CATALOGUE_ID, "connected"));
    renderLive({
      environmentResolver: {
        resolve: () =>
          Promise.resolve({
            kind: "environment",
            environmentId: ENVIRONMENT_ID,
          }),
      },
      servicesReader: services.reader,
      connect,
      dismiss: vi.fn(),
      onOriginSignIn: true,
    });

    await waitFor(() => {
      expect(screen.getByText("Connected")).toBeTruthy();
    });
    expect(screen.getByText("Slack")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(connect).not.toHaveBeenCalled();
    expectNoUrlOrReason();
  });

  it("calls connect with the environment and catalogue only after click", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    const services = readerProbe(listed(CATALOGUE_ID, "disconnected"));
    renderLive({
      environmentResolver: {
        resolve: () =>
          Promise.resolve({
            kind: "environment",
            environmentId: ENVIRONMENT_ID,
          }),
      },
      servicesReader: services.reader,
      connect,
      dismiss: vi.fn(),
      onOriginSignIn: true,
    });

    const button = await screen.findByRole("button", { name: "Connect" });
    expect(connect).not.toHaveBeenCalled();
    fireEvent.click(button);

    await waitFor(() => {
      expect(connect).toHaveBeenCalledTimes(1);
    });
    expect(connect).toHaveBeenCalledWith({
      environmentId: ENVIRONMENT_ID,
      catalogueId: CATALOGUE_ID,
    });
    expectNoUrlOrReason();
  });

  it("leaves Connect disabled when connect is null", async () => {
    const dismiss = vi.fn();
    const services = readerProbe(listed(CATALOGUE_ID, "disconnected"));
    renderLive({
      environmentResolver: {
        resolve: () =>
          Promise.resolve({
            kind: "environment",
            environmentId: ENVIRONMENT_ID,
          }),
      },
      servicesReader: services.reader,
      connect: null,
      dismiss,
      onOriginSignIn: true,
    });

    const button = await screen.findByRole("button", { name: "Connect" });
    expect(button).toHaveProperty("disabled", true);
    fireEvent.click(button);
    expect(dismiss).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Connect" })).toBe(button);
    expectNoUrlOrReason();
  });

  it("dismisses with the block id only after click", async () => {
    const dismiss = vi.fn();
    const blockId = "block-dismiss";
    renderLive({
      blockId,
      environmentResolver: {
        resolve: () => Promise.resolve({ kind: "unavailable" }),
      },
      servicesReader: readerProbe(null).reader,
      connect: vi.fn(),
      dismiss,
      onOriginSignIn: true,
    });

    const button = await screen.findByRole("button", { name: "Dismiss" });
    expect(dismiss).not.toHaveBeenCalled();
    fireEvent.click(button);

    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(dismiss).toHaveBeenCalledWith({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      blockId,
      action: "dismiss",
    });
    expectNoUrlOrReason();
  });

  it("enables Connect from the registration and keeps a newer one", async () => {
    const services = readerProbe(listed(CATALOGUE_ID, "disconnected"));
    renderLive({
      environmentResolver: {
        resolve: () =>
          Promise.resolve({
            kind: "environment",
            environmentId: ENVIRONMENT_ID,
          }),
      },
      servicesReader: services.reader,
      connect: undefined,
      dismiss: vi.fn(),
      onOriginSignIn: true,
    });

    const button = await screen.findByRole("button", { name: "Connect" });
    expect(button).toHaveProperty("disabled", true);

    const older = vi.fn<UnifiedConnectorConnect>();
    const newer = vi.fn<UnifiedConnectorConnect>();
    let unregisterOlder: () => void = () => undefined;
    let unregisterNewer: () => void = () => undefined;
    act(() => {
      unregisterOlder = registerUnifiedConnectorConnect(older);
    });
    expect(screen.getByRole("button", { name: "Connect" })).toHaveProperty(
      "disabled",
      false,
    );

    act(() => {
      unregisterNewer = registerUnifiedConnectorConnect(newer);
    });
    act(() => {
      unregisterOlder();
    });
    expect(screen.getByRole("button", { name: "Connect" })).toHaveProperty(
      "disabled",
      false,
    );

    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => {
      expect(newer).toHaveBeenCalledTimes(1);
    });
    expect(older).not.toHaveBeenCalled();
    expect(newer).toHaveBeenCalledWith({
      environmentId: ENVIRONMENT_ID,
      catalogueId: CATALOGUE_ID,
    });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Connect" })).toHaveProperty(
        "disabled",
        false,
      );
    });
    act(() => {
      unregisterNewer();
    });
    expect(screen.getByRole("button", { name: "Connect" })).toHaveProperty(
      "disabled",
      true,
    );
    expectNoUrlOrReason();
  });

  it("drops Connected when the viewer signs out", async () => {
    const services = readerProbe(listed(CATALOGUE_ID, "connected"));
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      servicesReader: services.reader,
      connect: vi.fn(),
      dismiss: vi.fn(),
      onOriginSignIn: true,
    });
    expect(await screen.findByText("Connected")).toBeTruthy();

    act(() => {
      useAuthStore.setState({ status: "signed-out" });
    });

    await waitFor(() => {
      expect(screen.queryByText("Connected")).toBeNull();
    });
    expect(services.count()).toBe(1);
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expectNoUrlOrReason();
  });

  it("does not keep Connected across a same-viewer sign-in", async () => {
    const fresh = deferred<EnvironmentConnectorsResponse>();
    let calls = 0;
    const reader: ProposalServicesReader = () => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve(listed(CATALOGUE_ID, "connected"));
      }
      return fresh.promise;
    };
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      servicesReader: reader,
      connect: vi.fn(),
      dismiss: vi.fn(),
      onOriginSignIn: true,
    });
    expect(await screen.findByText("Connected")).toBeTruthy();
    if (runtime === null) throw new Error("auth runtime was not started");
    const signedIn = runtime;

    await act(async () => {
      await signInOwnEnvironmentAs(signedIn, VIEWER_ID, "user-1-next-token");
    });
    await waitFor(() => {
      expect(screen.queryByText("Connected")).toBeNull();
      expect(calls).toBeGreaterThanOrEqual(2);
    });

    await act(async () => {
      fresh.resolve(listed(CATALOGUE_ID, "connected"));
      await fresh.promise;
    });
    expect(await screen.findByText("Connected")).toBeTruthy();
    expectNoUrlOrReason();
  });

  it("does not reuse Connected after a store-only unverified round trip", async () => {
    const fresh = deferred<EnvironmentConnectorsResponse>();
    let calls = 0;
    const reader: ProposalServicesReader = () => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve(listed(CATALOGUE_ID, "connected"));
      }
      return fresh.promise;
    };
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      servicesReader: reader,
      connect: vi.fn(),
      dismiss: vi.fn(),
      onOriginSignIn: true,
    });
    expect(await screen.findByText("Connected")).toBeTruthy();
    const generation = runtime?.auth.currentAuthEra().credentialGeneration;

    act(() => {
      useAuthStore.setState({ status: "unverified" });
    });
    await waitFor(() => {
      expect(screen.queryByText("Connected")).toBeNull();
    });
    expect(calls).toBe(1);

    act(() => {
      useAuthStore.setState({ status: "signed-in" });
    });
    await waitFor(() => {
      expect(calls).toBeGreaterThanOrEqual(2);
    });
    expect(screen.queryByText("Connected")).toBeNull();
    expect(runtime?.auth.currentAuthEra().credentialGeneration).toBe(
      generation,
    );

    await act(async () => {
      fresh.resolve(listed(CATALOGUE_ID, "disconnected"));
      await fresh.promise;
    });
    expect(await screen.findByRole("button", { name: "Connect" })).toBeTruthy();
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("hides Connected after an access refusal until a fresh list", async () => {
    let mode: "connected" | "refused" | "fresh" = "connected";
    const reader: ProposalServicesReader = () => {
      if (mode === "refused") {
        return Promise.reject(
          new EnvironmentCloudError(
            "unauthorized",
            "Could not read connectors.",
          ),
        );
      }
      if (mode === "fresh") {
        return Promise.resolve(listed(CATALOGUE_ID, "disconnected"));
      }
      return Promise.resolve(listed(CATALOGUE_ID, "connected"));
    };
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      servicesReader: reader,
      connect: vi.fn(),
      dismiss: vi.fn(),
      onOriginSignIn: true,
    });
    expect(await screen.findByText("Connected")).toBeTruthy();

    mode = "refused";
    await act(async () => {
      await live.queryClient.invalidateQueries({
        queryKey: ["connector-proposal", "services"],
      });
    });
    await waitFor(() => {
      expect(screen.queryByText("Connected")).toBeNull();
    });
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();

    mode = "fresh";
    await act(async () => {
      await live.queryClient.invalidateQueries({
        queryKey: ["connector-proposal", "services"],
      });
    });
    expect(await screen.findByRole("button", { name: "Connect" })).toBeTruthy();
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("keeps a fresh list when an older refused read settles later", async () => {
    const held = deferred<void>();
    let calls = 0;
    const reader: ProposalServicesReader = () => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve(listed(CATALOGUE_ID, "connected"));
      }
      if (calls === 2) {
        return held.promise.then(() =>
          Promise.reject(
            new EnvironmentCloudError(
              "forbidden",
              "Could not read connectors.",
            ),
          ),
        );
      }
      return Promise.resolve(listed(CATALOGUE_ID, "disconnected"));
    };
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      servicesReader: reader,
      connect: vi.fn(),
      dismiss: vi.fn(),
      onOriginSignIn: true,
    });
    expect(await screen.findByText("Connected")).toBeTruthy();

    let older = Promise.resolve();
    act(() => {
      older = live.queryClient.invalidateQueries({
        queryKey: ["connector-proposal", "services"],
      });
    });
    await waitFor(() => {
      expect(calls).toBe(2);
    });
    await act(async () => {
      await live.queryClient.invalidateQueries({
        queryKey: ["connector-proposal", "services"],
      });
    });
    expect(await screen.findByRole("button", { name: "Connect" })).toBeTruthy();

    await act(async () => {
      held.resolve(undefined);
      await older;
    });
    expect(screen.getByRole("button", { name: "Connect" })).toBeTruthy();
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("does not let an old-generation refusal hide the new sign-in", async () => {
    const held = deferred<void>();
    let calls = 0;
    const reader: ProposalServicesReader = () => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve(listed(CATALOGUE_ID, "connected"));
      }
      if (calls === 2) {
        return held.promise.then(() =>
          Promise.reject(
            new EnvironmentCloudError(
              "unauthorized",
              "Could not read connectors.",
            ),
          ),
        );
      }
      return Promise.resolve(listed(CATALOGUE_ID, "disconnected"));
    };
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      servicesReader: reader,
      connect: vi.fn(),
      dismiss: vi.fn(),
      onOriginSignIn: true,
    });
    expect(await screen.findByText("Connected")).toBeTruthy();
    if (runtime === null) throw new Error("auth runtime was not started");
    const signedIn = runtime;

    act(() => {
      void live.queryClient.invalidateQueries({
        queryKey: ["connector-proposal", "services"],
      });
    });
    await waitFor(() => {
      expect(calls).toBe(2);
    });
    await act(async () => {
      await signInOwnEnvironmentAs(signedIn, VIEWER_ID, "user-1-rotated-token");
    });
    expect(await screen.findByRole("button", { name: "Connect" })).toBeTruthy();

    await act(async () => {
      held.resolve(undefined);
      await held.promise;
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Connect" })).toBeTruthy();
    });
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("does not reuse Connected when the same viewer gets a new auth service", async () => {
    const fresh = deferred<EnvironmentConnectorsResponse>();
    let calls = 0;
    const reader: ProposalServicesReader = () => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve(listed(CATALOGUE_ID, "connected"));
      }
      return fresh.promise;
    };
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      servicesReader: reader,
      connect: vi.fn(),
      dismiss: vi.fn(),
      onOriginSignIn: true,
    });
    expect(await screen.findByText("Connected")).toBeTruthy();
    const previous = runtime;
    const next = createOwnEnvironmentAuthRuntime();
    await signInOwnEnvironment(next);
    runtime = next;
    live.rebind(next.binding);
    previous?.dispose();

    await waitFor(() => {
      expect(screen.queryByText("Connected")).toBeNull();
      expect(calls).toBeGreaterThanOrEqual(2);
    });
    await act(async () => {
      fresh.resolve(listed(CATALOGUE_ID, "connected"));
      await fresh.promise;
    });
    expect(await screen.findByText("Connected")).toBeTruthy();
    expectNoUrlOrReason();
  });

  it("connects a member computer to the environment that lists it", async () => {
    const seen: string[] = [];
    const connect = vi.fn<UnifiedConnectorConnect>();
    serveDirectory(personalDirectory, (url, method) => {
      if (url.pathname.endsWith("/hosts") && method === "GET") {
        return jsonResponse(200, { hosts: [windowHost] });
      }
      if (url.pathname.endsWith("/members") && method === "GET") {
        return jsonResponse(200, { viewer: { effectiveRole: "owner" } });
      }
      return undefined;
    });
    useAuthStore.setState({ shareableTeams: [] });
    renderLive({
      environmentResolver: undefined,
      servicesReader: (_cloud, environmentId) => {
        seen.push(environmentId);
        return Promise.resolve(listed(CATALOGUE_ID, "disconnected"));
      },
      connect,
      dismiss: vi.fn(),
      onOriginSignIn: true,
      transcriptHostId: WINDOW_HOST,
      binding: placementBinding(
        {
          "environment.status": () =>
            environmentStatusFixture({ principal: { kind: "personal" } }),
        },
        ["environment.status"],
      ),
    });

    const button = await screen.findByRole("button", { name: "Connect" });
    expect(seen).toEqual([PERSONAL_ID]);
    fireEvent.click(button);
    await waitFor(() => {
      expect(connect).toHaveBeenCalledTimes(1);
    });
    expect(connect).toHaveBeenCalledWith({
      environmentId: PERSONAL_ID,
      catalogueId: CATALOGUE_ID,
    });
    expectNoUrlOrReason();
  });

  it("connects the named team computer, not the session host", async () => {
    const seen: string[] = [];
    const connect = vi.fn<UnifiedConnectorConnect>();
    serveDirectory(teamDirectory, (url, method) => {
      if (url.pathname.endsWith("/hosts") && method === "GET") {
        const environmentId = url.pathname.split("/")[4];
        return jsonResponse(200, {
          hosts: environmentId === TEAM_B_ID ? [windowHost] : [],
        });
      }
      if (url.pathname.endsWith("/members") && method === "GET") {
        return jsonResponse(200, { viewer: { effectiveRole: "editor" } });
      }
      return undefined;
    });
    useAuthStore.setState({
      shareableTeams: [
        { teamId: "team-1", slug: "team-a", avatarUrl: null },
        { teamId: "team-2", slug: "team-b", avatarUrl: null },
      ],
    });
    const named = placementBinding(
      {
        "environment.status": () =>
          environmentStatusFixture({
            principal: { kind: "team", teamName: "Team B" },
          }),
      },
      ["environment.status"],
    );
    renderLive({
      environmentResolver: undefined,
      servicesReader: (_cloud, environmentId) => {
        seen.push(environmentId);
        return Promise.resolve(listed(CATALOGUE_ID, "disconnected"));
      },
      connect,
      dismiss: vi.fn(),
      onOriginSignIn: true,
      transcriptHostId: WINDOW_HOST,
      binding: { ...named, hostId: HOST_ID },
    });

    const button = await screen.findByRole("button", { name: "Connect" });
    expect(seen).toEqual([TEAM_B_ID]);
    fireEvent.click(button);
    await waitFor(() => {
      expect(connect).toHaveBeenCalledTimes(1);
    });
    expect(connect).toHaveBeenCalledWith({
      environmentId: TEAM_B_ID,
      catalogueId: CATALOGUE_ID,
    });
    expectNoUrlOrReason();
  });

  it("sends nothing for a computer that is not a member", async () => {
    const services = readerProbe(listed(CATALOGUE_ID, "disconnected"));
    const connect = vi.fn<UnifiedConnectorConnect>();
    serveDirectory(teamDirectory, (url, method) => {
      if (url.pathname.endsWith("/hosts") && method === "GET") {
        return jsonResponse(200, { hosts: [] });
      }
      if (url.pathname.endsWith("/members") && method === "GET") {
        return jsonResponse(200, { viewer: { effectiveRole: "editor" } });
      }
      return undefined;
    });
    useAuthStore.setState({
      shareableTeams: [
        { teamId: "team-1", slug: "team-a", avatarUrl: null },
        { teamId: "team-2", slug: "team-b", avatarUrl: null },
      ],
    });
    const live = renderLive({
      environmentResolver: undefined,
      servicesReader: services.reader,
      connect,
      dismiss: vi.fn(),
      onOriginSignIn: true,
      transcriptHostId: WINDOW_HOST,
      binding: placementBinding(
        {
          "environment.status": () =>
            environmentStatusFixture({
              principal: { kind: "team", teamName: "Team B" },
            }),
        },
        ["environment.status"],
      ),
    });

    await waitFor(() => {
      const lists = live.queryClient.getQueryCache().findAll({
        predicate: (query) => query.queryKey.includes("environment.host.list"),
      });
      expect(lists.length).toBeGreaterThan(0);
      expect(lists.every((query) => query.state.status === "success")).toBe(
        true,
      );
    });
    expect(services.count()).toBe(0);
    expect(connect).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    expectNoUrlOrReason();
  });

  it("sends nothing when the chat names no computer", async () => {
    const services = readerProbe(listed(CATALOGUE_ID, "disconnected"));
    const connect = vi.fn<UnifiedConnectorConnect>();
    renderLive({
      environmentResolver: undefined,
      servicesReader: services.reader,
      connect,
      dismiss: vi.fn(),
      onOriginSignIn: true,
    });

    expect(await screen.findByText("Slack")).toBeTruthy();
    expect(services.count()).toBe(0);
    expect(connect).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    expectNoUrlOrReason();
  });

  it("sends nothing while the computer's environment is still unresolved", async () => {
    const services = readerProbe(listed(CATALOGUE_ID, "disconnected"));
    const connect = vi.fn<UnifiedConnectorConnect>();
    const live = renderLive({
      environmentResolver: undefined,
      servicesReader: services.reader,
      connect,
      dismiss: vi.fn(),
      onOriginSignIn: true,
      transcriptHostId: WINDOW_HOST,
      binding: placementBinding(
        {
          "environment.status": () => new Promise(() => undefined),
        },
        ["environment.status"],
      ),
    });

    expect(await screen.findByText("Slack")).toBeTruthy();
    await waitFor(() => {
      const pending = live.queryClient.getQueryCache().findAll({
        predicate: (query) =>
          query.state.fetchStatus === "fetching" &&
          query.queryKey.includes("environment.status"),
      });
      expect(pending.length).toBeGreaterThan(0);
    });
    expect(services.count()).toBe(0);
    expect(connect).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expectNoUrlOrReason();
  });
});
