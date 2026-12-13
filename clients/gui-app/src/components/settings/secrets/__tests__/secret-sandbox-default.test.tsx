// The form's links are not opened here; the mock only keeps the real opener
// (which needs the app shell) out of the render.
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => vi.fn(),
}));
vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => ({
    useHostsRunningPersonal: () => ({
      hosts: [],
      state: "ready",
      collisions: [],
      retry: () => undefined,
    }),
  }),
);
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));

import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { EnvironmentSecretV12 } from "@traycer/protocol/host/environment-schemas";
import {
  mountTeamPage,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { SecretsPage } from "@/components/settings/secrets/secrets-page";
import type { HostRpcRegistry } from "@/lib/host";
import { SECRETS_EMPTY_TEXT } from "@/lib/sandboxes/secrets-page-copy";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { secretRowFixture } from "./secret-row-test-support";

/**
 * A saved secret's "Every sandbox gets it" is a switch in its Details: it
 * reads the value authn lists, writes it through authn's edit on the person's
 * sign-in, and shows the list's answer once it re-reads.
 */

interface Host {
  secret: EnvironmentSecretV12;
}

function handlersFor(host: Host): MockHandlerMap<HostRpcRegistry> {
  return {
    "environment.list": () => ({ environments: [] }),
    "environment.secrets.list": () => ({
      secrets: [host.secret],
      removed: [],
    }),
    "environment.secrets.versions": () => ({ versions: [], removal: null }),
    "environment.secrets.rotation": () => ({
      rotation: null,
      lastVerify: null,
    }),
    "environment.secrets.setSandboxDefault": (request) => {
      host.secret = {
        ...host.secret,
        sandboxesByDefault: request.sandboxesByDefault,
      };
      return { sandboxesByDefault: request.sandboxesByDefault };
    },
  };
}

function mountSecret(host: Host): TeamPageHarness {
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "team", environmentId: "env-a" },
  });
  const harness = mountTeamPage(poolSource("editor"), handlersFor(host));
  const client = requireTeamHostClient();
  render(
    <SecretsPage
      client={client}
      hostId={client.getActiveHostId()}
      emptyText={SECRETS_EMPTY_TEXT}
      hostName={(hostId) => hostId}
    />,
    { wrapper: harness.Wrapper },
  );
  return harness;
}

async function openDetails(): Promise<HTMLElement> {
  await userEvent
    .setup()
    .click(await screen.findByRole("button", { name: "Details" }));
  return screen.findByTestId("secret-details-controls");
}

function authnEdits(harness: TeamPageHarness): unknown[] {
  return harness.cloudRequests
    .filter(
      (request) =>
        request.method === "PATCH" &&
        new URL(request.url).pathname ===
          "/api/v3/environments/env-a/secrets/sec-1",
    )
    .map((request) => request.body);
}

beforeEach(() => {
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

describe("a saved secret's Every sandbox gets it, in its Details", () => {
  it("shows the saved value, writes the change to authn, and shows the value the list re-reads", async () => {
    const host: Host = {
      secret: secretRowFixture({ sandboxesByDefault: true }),
    };
    const harness = mountSecret(host);
    const controls = await openDetails();
    const sandboxSwitch = within(controls).getByRole("switch", {
      name: "Every sandbox gets it",
    });
    expect(sandboxSwitch.getAttribute("aria-checked")).toBe("true");

    await userEvent.setup().click(sandboxSwitch);

    await waitFor(() => {
      expect(
        within(screen.getByTestId("secret-details-controls"))
          .getByRole("switch", { name: "Every sandbox gets it" })
          .getAttribute("aria-checked"),
      ).toBe("false");
    });
    expect(authnEdits(harness)).toEqual([{ sandboxesByDefault: false }]);
    expect(harness.paramsOf("environment.secrets.setSandboxDefault")).toEqual([
      { secretId: "sec-1", sandboxesByDefault: false, environmentId: "env-a" },
    ]);
  });

  it("keeps the saved value and says why when authn refuses the change", async () => {
    const host: Host = {
      secret: secretRowFixture({ sandboxesByDefault: false }),
    };
    const harness = mountSecret(host);
    harness.cloudResponses.set(
      "PATCH /api/v3/environments/env-a/secrets/sec-1",
      () => ({
        status: 400,
        text: JSON.stringify({
          code: "policy_not_supported",
          message: "a github secret is managed by its own flow",
        }),
      }),
    );
    const controls = await openDetails();
    const sandboxSwitch = within(controls).getByRole("switch", {
      name: "Every sandbox gets it",
    });

    await userEvent.setup().click(sandboxSwitch);

    expect((await within(controls).findByRole("alert")).textContent).toBe(
      "a github secret is managed by its own flow",
    );
    expect(sandboxSwitch.getAttribute("aria-checked")).toBe("false");
    expect(sandboxSwitch.hasAttribute("disabled")).toBe(false);
  });

  it.each([
    { kind: "github", sandboxesByDefault: true },
    { kind: "harness", sandboxesByDefault: false },
    { kind: "api_key", sandboxesByDefault: undefined },
  ])(
    "offers no switch for a $kind secret whose default is $sandboxesByDefault",
    async ({ kind, sandboxesByDefault }) => {
      mountSecret({
        secret: secretRowFixture({ kind, sandboxesByDefault }),
      });
      const controls = await openDetails();

      expect(within(controls).queryByRole("switch")).toBeNull();
    },
  );
});
