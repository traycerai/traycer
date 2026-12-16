import { useEffect, useState, type ReactNode } from "react";
import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { HostRuntimeProvider, useHostBinding, useHostClient } from "@/lib/host";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { TextOnlyBoxGate } from "../text-only-box";

/**
 * A text-only box (`TextOnlyBoxGate`) reaches no host through any client it
 * resolves below: the app-wide client, a client named for a host, and the
 * tab's. What a client answers locally stays the real client's.
 */

const HOST_ID = mockLocalHostEntry.hostId;

interface Resolved {
  mounts: number;
  clients: Readonly<
    Record<"app" | "named" | "tab", HostClient<HostRpcRegistry>>
  > | null;
}

const resolved: Resolved = { mounts: 0, clients: null };
const messengers: Array<MockHostMessenger<HostRpcRegistry>> = [];

function callsMade(): number {
  return messengers.reduce((total, next) => total + next.calls.length, 0);
}

function Probe(): ReactNode {
  const app = useHostClient();
  const named = useHostClientForHostId(HOST_ID);
  const tab = useTabHostClient();
  useEffect(() => {
    resolved.mounts += 1;
  }, []);
  useEffect(() => {
    resolved.clients =
      named === null || tab === null ? null : { app, named, tab };
  }, [app, named, tab]);
  return null;
}

function Ready(props: { readonly children: ReactNode }): ReactNode {
  const binding = useHostBinding();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || binding === null) return;
    const stop = binding.hostClient.onChange(() => setReady(true));
    binding.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
    return stop;
  }, [binding, ready]);
  return ready ? props.children : null;
}

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/host",
    version: "0.0.0-fixture",
    pid: 1,
    systemHostName: "fixture",
    displayName: "This computer",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: true,
  traycerCli: undefined,
});

function messengerFactory(): MockHostMessenger<HostRpcRegistry> {
  const next = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "text-only-request",
    handlers: { "terminal.kill": () => ({ killed: true }) },
  });
  messengers.push(next);
  return next;
}

function tree(textOnly: boolean): ReactNode {
  return (
    <RunnerHostContext.Provider value={runnerHost}>
      <QueryClientProvider client={queryClient}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={null}
        >
          <Ready>
            <TabHostContext value={HOST_ID}>
              <TextOnlyBoxGate textOnly={textOnly}>
                <Probe />
              </TextOnlyBoxGate>
            </TabHostContext>
          </Ready>
        </HostRuntimeProvider>
      </QueryClientProvider>
    </RunnerHostContext.Provider>
  );
}

const queryClient = new QueryClient();
const PARAMS = { sessionId: "session-a" };

beforeEach(() => {
  resolved.mounts = 0;
  resolved.clients = null;
  messengers.length = 0;
  mountTestSelectionAuthority({
    hosts: [
      { hostId: HOST_ID, kind: "remote", teamOwned: false, route: "relay" },
    ],
    readyComputers: [HOST_ID],
    pool: "disabled",
  });
});

afterEach(() => {
  cleanup();
  useSelectionAuthorityStore.getState().reset();
});

async function mountedClients() {
  await waitFor(() => expect(resolved.clients).not.toBeNull());
  const clients = resolved.clients;
  if (clients === null) throw new Error("no clients resolved");
  return clients;
}

type Clients = NonNullable<Resolved["clients"]>;

/** Sends by method name alone, through each of the three clients. */
function unaddressedSends(clients: Clients): ReadonlyArray<Promise<unknown>> {
  return [clients.app, clients.named, clients.tab].flatMap((client) => [
    client.request("terminal.kill", PARAMS),
    client.requestWithIdempotencyKey("terminal.kill", PARAMS, "key-1"),
  ]);
}

/** Sends to a host row the caller names, through each of the three clients. */
function namedRowSends(clients: Clients): ReadonlyArray<Promise<unknown>> {
  const entry = clients.named.getActiveHost();
  if (entry === null) throw new Error("the named client names no host row");
  return [clients.app, clients.named, clients.tab].map((client) =>
    client.requestFor(entry, "terminal.kill", PARAMS),
  );
}

function allRejected(outcomes: ReadonlyArray<PromiseSettledResult<unknown>>) {
  return outcomes.every((outcome) => outcome.status === "rejected");
}

describe("TextOnlyBoxGate", () => {
  it("refuses a send by method name through the app-wide, named and tab clients, and still names the host", async () => {
    render(tree(true));
    const clients = await mountedClients();

    const outcomes = await Promise.allSettled(unaddressedSends(clients));

    expect(allRejected(outcomes)).toBe(true);
    expect(callsMade()).toBe(0);
    expect(clients.named.getActiveHostId()).toBe(HOST_ID);
    expect(clients.tab.getActiveHostId()).toBe(HOST_ID);
  });

  it("refuses a send to a host row the caller names, through each client", async () => {
    render(tree(true));
    const clients = await mountedClients();

    const outcomes = await Promise.allSettled(namedRowSends(clients));

    expect(allRejected(outcomes)).toBe(true);
    expect(callsMade()).toBe(0);
  });

  it("sends the same calls once it is off, with the same elements mounted", async () => {
    const view = render(tree(true));
    await mountedClients();
    expect(resolved.mounts).toBe(1);

    view.rerender(tree(false));
    const clients = await mountedClients();
    const outcomes = await Promise.allSettled([
      ...unaddressedSends(clients),
      ...namedRowSends(clients),
    ]);

    expect(outcomes.every((outcome) => outcome.status === "fulfilled")).toBe(
      true,
    );
    expect(callsMade()).toBe(9);
    expect(resolved.mounts).toBe(1);
  });
});
