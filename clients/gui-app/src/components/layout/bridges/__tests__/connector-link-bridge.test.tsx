import type { ConnectorLink } from "@traycer-clients/shared/platform/connector-link";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthService } from "@/lib/auth/auth-service";

// The bridge reads Personal's id as the app does, from `environment.list` on
// the signed-in account. Only that sign-in is a fake.
const host = vi.hoisted((): { auth: AuthService | null } => ({ auth: null }));
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostBinding: () => (host.auth === null ? null : { auth: host.auth }),
  };
});

import { createFakeEnvironmentCloudServices } from "../../../../../__tests__/create-fake-runner-host";
import { ConnectorLinkBridge } from "@/components/layout/bridges/connector-link-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useConnectorLinkStore } from "@/stores/settings/connector-link-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import type { SystemTabModalApi } from "@/stores/tabs/use-system-tab-modal";

const PERSONAL_ID = "environment-personal";
const TEAM_ID = "environment-team";

const initialAuth = useAuthStore.getState();
let queryClient = new QueryClient();

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  setSystemTabModalApi(null);
  useConnectorLinkStore.getState().clear();
  useSettingsEnvironmentPickStore.setState({ pick: null });
  useAuthStore.setState(initialAuth, true);
  host.auth = null;
});

function signIn(): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-me", username: "me" },
  });
}

/** The app around the bridge: the shell's links and Settings as they open. */
function mountBridge() {
  const listeners = new Set<(link: ConnectorLink) => void>();
  /** As the shells: the last link nobody heard goes to the next listener. */
  let kept: ConnectorLink | null = null;
  const { auth, runnerHost } = createFakeEnvironmentCloudServices({
    listEnvironments: () =>
      Promise.resolve({
        kind: "ok",
        list: {
          environments: [
            {
              environmentId: PERSONAL_ID,
              ownerKind: "user",
              ownerId: "user-me",
              roomId: "room-personal",
              label: "Personal",
            },
            {
              environmentId: TEAM_ID,
              ownerKind: "organization",
              ownerId: "team-acme",
              roomId: "room-team",
              label: "Acme",
            },
          ],
        },
      }),
    transport: () => Promise.resolve({ status: 404, text: "{}" }),
    runnerHostOverrides: {
      onConnectorLink: (handler) => {
        listeners.add(handler);
        const held = kept;
        kept = null;
        if (held !== null) handler(held);
        return { dispose: () => void listeners.delete(handler) };
      },
    },
  });
  host.auth = auth;
  /** Each opening of Settings: its section, and the environment it shows. */
  const opened: Array<{
    readonly section: string | null;
    readonly pick: unknown;
  }> = [];
  const openSettings: SystemTabModalApi["openSettings"] = (request) => {
    opened.push({
      section: request.section,
      pick: useSettingsEnvironmentPickStore.getState().pick,
    });
  };
  /** Settings can open from here on, as once the first-run tour is over. */
  const publishSettings = (): void => {
    act(() => setSystemTabModalApi(systemTabModalApiFixture(openSettings)));
  };
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostContext.Provider value={runnerHost}>
        <ConnectorLinkBridge />
      </RunnerHostContext.Provider>
    </QueryClientProvider>,
  );
  const send = (environmentId: string | null): void => {
    const link = { catalogueId: "gitlab", environmentId };
    act(() => {
      if (listeners.size === 0) kept = link;
      for (const listener of listeners) listener(link);
    });
  };
  return { view, opened, send, listeners, publishSettings };
}

const connectors = (pick: unknown) => ({ section: "mcp-servers", pick });

describe("<ConnectorLinkBridge />", () => {
  it("opens Connectors in the environment the app has open", () => {
    signIn();
    const { opened, send, publishSettings } = mountBridge();
    publishSettings();

    send(null);

    expect(opened).toEqual([connectors(null)]);
  });

  it.each([
    { title: "Personal", id: PERSONAL_ID, pick: { kind: "personal" } },
    {
      title: "a team",
      id: TEAM_ID,
      pick: { kind: "team", environmentId: TEAM_ID },
    },
  ])("opens Connectors in $title", async ({ id, pick }) => {
    signIn();
    const { opened, send, publishSettings } = mountBridge();
    publishSettings();

    send(id);

    await waitFor(() => expect(opened).toEqual([connectors(pick)]));
  });

  it("keeps the link for the page it opens", () => {
    signIn();
    const { send, publishSettings } = mountBridge();
    publishSettings();

    send(null);

    expect(useConnectorLinkStore.getState().link).toStrictEqual({
      catalogueId: "gitlab",
      environmentId: null,
    });
  });

  it("opens a link that came while signed out, once, after the sign-in", () => {
    const { opened, send, publishSettings } = mountBridge();
    publishSettings();
    send(null);
    expect(opened).toEqual([]);

    act(signIn);

    expect(opened).toEqual([connectors(null)]);
  });

  it("opens a link that came before Settings could open, once, when it can", () => {
    signIn();
    const { opened, send, publishSettings } = mountBridge();
    send(null);
    expect(opened).toEqual([]);

    publishSettings();

    expect(opened).toEqual([connectors(null)]);
  });

  it("opens again for the same link sent twice", () => {
    signIn();
    const { opened, send, publishSettings } = mountBridge();
    publishSettings();

    send(null);
    send(null);

    expect(opened).toHaveLength(2);
  });

  it("opens one link once, through a later sign-in", () => {
    signIn();
    const { opened, send, publishSettings } = mountBridge();
    publishSettings();
    send(null);

    act(() => useAuthStore.setState({ status: "signed-out" }));
    act(signIn);

    expect(opened).toHaveLength(1);
  });

  it.each([
    { title: "it unmounts", end: (unmount: () => void) => unmount() },
    {
      title: "the person signs out",
      end: () => useAuthStore.setState({ status: "signed-out" }),
    },
  ])("stops listening when $title", ({ end }) => {
    signIn();
    const { view, listeners, publishSettings } = mountBridge();
    publishSettings();
    expect(listeners.size).toBe(1);

    act(() => end(view.unmount));

    expect(listeners.size).toBe(0);
  });
});
