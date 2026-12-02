// Which computers Personal's row names is `environment.host.list`'s answer,
// read through the real hook from authn's hosts route; only that HTTP
// boundary, the signed-in viewer and this app's own computer are the suite's.
const app = vi.hoisted(
  (): {
    /** The host id of the computer this app runs on, `null` on none. */
    localHostId: string | null;
    /** The `hosts` array authn's `GET /environments/:id/hosts` answers. */
    hostRows: unknown[];
  } => ({ localHostId: null, hostRows: [] }),
);
vi.mock("@/lib/host/local-host-id-snapshot", () => ({
  readLocalHostIdSnapshot: () => app.localHostId,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => null,
  useHostBinding: () => ({
    hostClient: null,
    auth: {
      environmentCloud: () => ({
        authnBaseUrl: "https://authn.example.test",
        bearer: { kind: "cloud", getBearerToken: () => "picker-test-bearer" },
        onOriginSignIn: () => true,
        transport: (request: { readonly url: string }) =>
          Promise.resolve(
            new URL(request.url).pathname.endsWith(
              "/environments/env-personal/hosts",
            )
              ? { status: 200, text: JSON.stringify({ hosts: app.hostRows }) }
              : { status: 404, text: "{}" },
          ),
      }),
    },
  }),
}));
// The account's host list is not under test: no computer is read firsthand.
vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => {
    const { hostScopeFixture } =
      await import("@/components/settings/host-scope/host-scope-fixture");
    return {
      ...(await importOriginal<
        typeof import("@/components/settings/host-scope/use-host-scope")
      >()),
      useHostScopeFor: () => hostScopeFixture({ hosts: [] }),
    };
  },
);
vi.mock("@/hooks/environment/use-registered-host-environment-statuses", () => ({
  useRegisteredHostEnvironmentStatuses: () => new Map(),
}));
vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersions: () => new Map(),
}));
vi.mock("@/hooks/environment/use-environment-invitations", () => ({
  useEnvironmentInvitationsQuery: () => ({ data: { invitations: [] } }),
  useEnvironmentInvitationsEntryHash: () => "invitations-entry",
  useEnvironmentInvitationAcceptMutation: () => ({
    isPending: false,
    mutate: () => undefined,
  }),
}));
vi.mock("@/hooks/bots/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    error: null,
    data: {
      environments: [
        {
          environmentId: "env-personal",
          ownerKind: "user",
          label: "Personal",
        },
      ],
    },
  }),
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EnvironmentPicker } from "@/components/settings/environment-picker";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

const WINDOW_HOST_ID = "host-window";
const A = { hostId: "host-a", hostName: "Studio Mac" } as const;
const C = { hostId: "host-c", hostName: "Garage PC" } as const;

/** One of authn's host rows for Personal: a computer that has reported. */
function authnRow(
  host: { readonly hostId: string; readonly hostName: string },
  extra: Record<string, unknown>,
): Record<string, unknown> {
  return {
    ...host,
    hostKind: "personal",
    reportedAt: 1_700_000_000_000,
    online: true,
    purgePending: false,
    items: [],
    hasLocalRow: false,
    ...extra,
  };
}

const remoteOn = { remoteAccess: { enabled: true, epoch: 3 } };
const remoteOff = { remoteAccess: { enabled: false, epoch: 4 } };

/** Opens the menu and returns what Personal's row reads once the list answers. */
async function personalRowText(): Promise<string> {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const host = hostScopeOptionFixture({
    hostId: WINDOW_HOST_ID,
    name: "Window box",
  });
  render(
    <QueryClientProvider client={queryClient}>
      <EnvironmentPicker
        scope={hostScopeFixture({
          hosts: [host],
          host,
          activeHostId: WINDOW_HOST_ID,
        })}
      />
    </QueryClientProvider>,
  );
  fireEvent.pointerDown(screen.getByTestId("environment-picker-trigger"), {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });
  const row = await screen.findByTestId("environment-picker-personal");
  await vi.waitFor(() => {
    expect(row.textContent).not.toBe("Personalyour settings");
  });
  return row.textContent;
}

beforeEach(() => {
  app.localHostId = WINDOW_HOST_ID;
  app.hostRows = [];
  useAuthStore.setState({ status: "signed-in" });
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    defaultPick: PERSONAL_PICK,
  });
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ status: "signed-out" });
});

describe("<EnvironmentPicker /> and a computer with Remote access off", () => {
  it("does not name it under Personal on another computer", async () => {
    app.hostRows = [authnRow(A, remoteOn), authnRow(C, remoteOff)];
    expect(await personalRowText()).toBe(
      "Personalyour settings · on Studio Mac",
    );
  });

  it("names it under Personal on that computer itself", async () => {
    app.localHostId = C.hostId;
    app.hostRows = [authnRow(A, remoteOn), authnRow(C, remoteOff)];
    expect(await personalRowText()).toBe(
      "Personalyour settings · on Studio Mac, Garage PC",
    );
  });

  it("still names a sandbox and a computer whose row carries no Remote access", async () => {
    app.hostRows = [
      authnRow(A, { remoteAccess: undefined }),
      authnRow(
        { hostId: "sandbox-s", hostName: "Build sandbox" },
        { hostKind: "sandbox", remoteAccess: null },
      ),
      authnRow(C, remoteOff),
    ];
    expect(await personalRowText()).toBe(
      "Personalyour settings · on Studio Mac, Build sandbox",
    );
  });
});
