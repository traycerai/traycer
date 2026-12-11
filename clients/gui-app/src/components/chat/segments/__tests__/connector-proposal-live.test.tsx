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
import type { ChatConnectorProposalRequest } from "@traycer/protocol/host/chat/connector-proposal";
import type {
  EnvironmentCloud,
  EnvironmentCloudSource,
} from "@traycer-clients/shared/environment/environment-cloud";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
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
  useAuthStore,
  type AuthContextMetadata,
  type AuthStatus,
} from "@/stores/auth/auth-store";

const EPIC_ID = "epic-1";
const CHAT_ID = "chat-1";
const HOST_ID = "host-1";
const BLOCK_ID = "block-1";
const ENVIRONMENT_ID = "env-1";
const VIEWER_ID = "viewer-1";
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
}

let previousAuth: AuthSnapshot | null = null;
let queryClient: QueryClient | null = null;

function releaseRegistration(): void {
  const unregister = registerUnifiedConnectorConnect(() => undefined);
  unregister();
}

beforeEach(() => {
  releaseRegistration();
  const state = useAuthStore.getState();
  previousAuth = {
    status: state.status,
    contextMetadata: state.contextMetadata,
  };
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: VIEWER_ID, username: "viewer" },
  });
});

afterEach(() => {
  cleanup();
  queryClient?.clear();
  queryClient = null;
  releaseRegistration();
  if (previousAuth !== null) {
    useAuthStore.setState({
      status: previousAuth.status,
      contextMetadata: previousAuth.contextMetadata,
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

function renderLive(props: {
  readonly blockId?: string;
  readonly environmentResolver: ProposalEnvironmentResolver;
  readonly servicesReader: ProposalServicesReader;
  readonly connect: UnifiedConnectorConnect | null | undefined;
  readonly dismiss:
    | ((request: ChatConnectorProposalRequest) => void)
    | undefined;
  readonly onOriginSignIn: boolean;
}): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
      mutations: { retry: false },
    },
  });
  queryClient = client;
  const cloudSource: EnvironmentCloudSource = () =>
    fakeCloud(props.onOriginSignIn);
  render(
    <QueryClientProvider client={client}>
      <ChatTileSessionContext
        value={{ epicId: EPIC_ID, address: CHAT_ID, hostId: HOST_ID }}
      >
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
      </ChatTileSessionContext>
    </QueryClientProvider>,
  );
  return client;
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

    expect(connect).toHaveBeenCalledTimes(1);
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
    expect(older).not.toHaveBeenCalled();
    expect(newer).toHaveBeenCalledTimes(1);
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
});
