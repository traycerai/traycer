/**
 * The website's attempt store under the app's own connect code, on a host that
 * takes no returns from the OS. Only authn's answers and the host around the
 * store are doubled.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { useUnifiedConnectorConnect } from "@/components/chat/segments/connector-proposal-connect";
import { ConnectorAttempt } from "@/components/settings/environment/connector-attempt";
import { retireSignedOutConnections } from "@/components/settings/environment/connector-return-broker";
import { connectFromSettings } from "@/components/settings/environment/unified-connector-connect";
import { UnifiedConnectorConnectMount } from "@/components/settings/environment/unified-connector-connect-mount";
import { useConnectorReturn } from "@/components/settings/environment/use-connector-return";
import { OwnEnvironmentAuthProvider } from "@/hooks/environment/__tests__/own-environment-auth-provider";
import {
  createOwnEnvironmentAuthRuntime,
  installOwnEnvironmentTransport,
  jsonResponse,
  signInOwnEnvironmentAs,
  type OwnEnvironmentTransportRequest,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import { setWebApp } from "@/lib/mobile-app";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { WebConnectorReturnStore } from "../../../../../../web/src/web-connector-return-store";

const ENVIRONMENT = "/api/v3/environments/env-1";
const RETURNS = `${ENVIRONMENT}/connector-returns`;
const PHASE_ID = "22222222-2222-4222-8222-222222222222";
const LAUNCH_NONCE = "A".repeat(43);

const SLACK: EnvironmentConnectorSummary = {
  catalogueId: "slack",
  tools: null,
  events: { status: "disconnected", installs: [] },
  actionSnapshot: { tools: null, install: null },
};

function token(claims: Record<string, string>): string {
  const part = (value: Record<string, string>) => btoa(JSON.stringify(value));
  return `${part({ alg: "RS256" })}.${part(claims)}.signature`.replaceAll(
    "=",
    "",
  );
}

/** The two answers of the website's host that connecting turns on. */
function websiteHost(store: WebConnectorReturnStore): MockRunnerHost {
  const base = new MockRunnerHost({
    signInUrl: "https://traycer.test/sign-in",
    authnBaseUrl: "https://authn.traycer.test",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  return new Proxy(base, {
    get(target, property, receiver) {
      if (property === "connectorReturnStore") return store;
      if (property === "connectorReturnScheme") return null;
      const value: unknown = Reflect.get(target, property, receiver);
      return value;
    },
  });
}

/** Authn's side of one Slack connect; `prepared` keeps what the app sent. */
function authnRoute(prepared: unknown[]) {
  return (request: OwnEnvironmentTransportRequest): Response | undefined => {
    const path = request.url.pathname;
    if (path === `${ENVIRONMENT}/connector-services`) {
      return jsonResponse(200, { connectors: [SLACK] });
    }
    if (path === `${RETURNS}/capabilities`) {
      return jsonResponse(200, {
        version: 1,
        providers: ["slack"],
        fixedMcpCatalogueIds: [],
      });
    }
    if (!path.startsWith(`${RETURNS}/`)) return undefined;
    if (typeof request.body !== "string") return undefined;
    const body = z
      .looseObject({ attemptId: z.string() })
      .parse(JSON.parse(request.body));
    const attempt = {
      attemptId: body.attemptId,
      expiresAtMs: Date.now() + 60_000,
    };
    if (path === `${RETURNS}/slack/prepare`) {
      prepared.push(body);
      return jsonResponse(200, attempt);
    }
    if (path !== `${RETURNS}/slack/start`) return undefined;
    return jsonResponse(200, {
      ...attempt,
      phaseId: PHASE_ID,
      result: {
        kind: "authorize",
        url: "https://slack.com/oauth/v2/authorize?client_id=1",
        launchNonce: LAUNCH_NONCE,
      },
    });
  };
}

/** Enabled once the app has registered its way of connecting. */
function ConnectReady() {
  const connect = useUnifiedConnectorConnect();
  return <button disabled={connect === null}>Connect is ready</button>;
}

/** Slack's row while an attempt of it is there. */
function SlackRow() {
  const view = useConnectorReturn("env-1", "slack", null);
  return view === null ? null : (
    <ConnectorAttempt
      view={view}
      title="Slack"
      catalogueId="slack"
      bots={null}
      onCopyRequest={null}
    />
  );
}

describe("connecting from the website", () => {
  const restores: Array<() => void> = [];

  afterEach(() => {
    cleanup();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    retireSignedOutConnections();
    for (const restore of restores.splice(0)) restore();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it("opens the sign-in in a new tab and asks for the return code", async () => {
    setWebApp(true);
    restores.push(() => setWebApp(false));
    const prepared: unknown[] = [];
    const transport = installOwnEnvironmentTransport(authnRoute(prepared), {
      environments: [],
    });
    const runtime = createOwnEnvironmentAuthRuntime();
    restores.push(transport.restore, runtime.dispose);
    await signInOwnEnvironmentAs(
      runtime,
      "user-1",
      token({ id: "user-1", familyId: "family-1" }),
    );
    const store = new WebConnectorReturnStore();
    const host = websiteHost(store);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RunnerHostContext.Provider value={host}>
          <OwnEnvironmentAuthProvider binding={runtime.binding}>
            <UnifiedConnectorConnectMount />
            <ConnectReady />
            <SlackRow />
          </OwnEnvironmentAuthProvider>
        </RunnerHostContext.Provider>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Connect is ready" }),
      ).toHaveProperty("disabled", false),
    );
    const cloud = runtime.auth.environmentCloud();
    const refused = vi.fn();

    await act(() =>
      connectFromSettings({
        environmentId: "env-1",
        cloud,
        name: "Slack",
        current: () => true,
        lifetime: () => true,
        refused,
        read: null,
        needsBots: false,
        target: { kind: "service", row: SLACK },
      }),
    );

    // No return reaches a tab from the OS, so the row asks for the code openly.
    expect(await screen.findByLabelText("Return code")).toBeDefined();
    expect(
      screen.getByText(
        "Sign in at Slack in the new tab, then type the code it shows here",
      ),
    ).toBeDefined();
    fireEvent.keyDown(screen.getByRole("button", { name: "Having trouble?" }), {
      key: "Enter",
    });
    await screen.findByRole("menuitem", { name: "Copy link" });
    expect(
      screen.queryByRole("menuitem", { name: "Enter return code" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Cancel", hidden: true }),
    ).toBeDefined();
    expect(refused).not.toHaveBeenCalled();
    expect(prepared).toEqual([expect.objectContaining({ scheme: null })]);
    // The website's own launch page, which hands the tab on to the provider.
    expect(host.openedExternalLinks).toEqual([
      `https://traycer.test/connect/launch#${LAUNCH_NONCE}`,
    ]);
    await expect(
      store.restore({
        userId: "user-1",
        familyId: "family-1",
      }),
    ).resolves.toHaveLength(1);
  });
});
