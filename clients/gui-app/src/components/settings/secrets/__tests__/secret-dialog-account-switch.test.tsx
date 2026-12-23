/**
 * A secrets dialog's notes and typed values stay with the account that made
 * them: switching accounts under an open page leaves neither on screen.
 */
// The form's links are not opened here; the mock only keeps the real opener
// (which needs the app shell) out of the render.
const openLinkMock = vi.hoisted(() => vi.fn<OpenLink>());
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => openLinkMock,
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
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => {
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  return {
    ...(await importOriginal<
      typeof import("@/hooks/chats/use-cloud-chat-queries")
    >()),
    useCloudChatViewerId: () =>
      useAuthStore((state) => state.contextMetadata?.userId ?? ""),
  };
});

import { onlineManager } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type {
  EnvironmentSecretV12,
  EnvironmentSecretsCreateResponse,
  EnvironmentSecretsReplaceValueResponse,
  EnvironmentSecretsRotationResponse,
  SecretVerifyResult,
  SecretVersion,
} from "@traycer/protocol/host/environment-schemas";
import {
  controlTeamSignIn,
  mountTeamPage,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { SecretsPage } from "@/components/settings/secrets/secrets-page";
import type { HostRpcRegistry } from "@/lib/host";
import type { OpenLink } from "@/lib/links/open-link";
import { SECRETS_EMPTY_TEXT } from "@/lib/sandboxes/secrets-page-copy";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  RETIRED_PROVIDER_VARIABLES,
  RETIRED_SECRET_ROW_FIELDS,
} from "@traycer/protocol/host/released-wire-rows";

/**
 * A team's Add a secret (Verify and Save) and Replace value are the app's own
 * calls to authn on the person's sign-in: each request names the team's
 * environment, the mutation's variables never carry the typed value, the
 * button stays disabled while the request is in flight, and a save re-reads
 * the team's secrets.
 */

const AT = Date.UTC(2026, 9, 20, 9, 30);
const TYPED_VALUE = 'team"s\\ecret-UNIQUE-4410';

function secretFixture(): EnvironmentSecretV12 {
  return {
    ...RETIRED_SECRET_ROW_FIELDS,
    providerVariables: [...RETIRED_PROVIDER_VARIABLES],
    secretId: "sec-1",
    name: "STRIPE_KEY",
    kind: "api_key",
    protocol: null,
    destinations: [],
    currentVersionId: "ver-2",
    revoked: false,
    updatedAt: AT,
    variables: [],
  };
}

function versionsFixture(): SecretVersion[] {
  return [
    {
      versionId: "ver-2",
      ordinal: 2,
      createdAt: AT,
      supersededAt: null,
      destroyedAt: null,
      current: true,
      rotationState: null,
    },
  ];
}

/** A host answer the test releases by hand, so the in-flight state is seen. */
interface Held<Response> {
  readonly promise: Promise<Response>;
  readonly release: (response: Response) => void;
}

function held<Response>(): Held<Response> {
  let release: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

interface TeamSecretsHost {
  readonly create: Held<EnvironmentSecretsCreateResponse>;
  readonly verify: Held<SecretVerifyResult>;
  readonly replace: Held<EnvironmentSecretsReplaceValueResponse>;
  rotation: EnvironmentSecretsRotationResponse["rotation"];
}

function teamSecretsHost(): TeamSecretsHost {
  return {
    create: held(),
    verify: held(),
    replace: held(),
    rotation: null,
  };
}

function handlersFor(host: TeamSecretsHost): MockHandlerMap<HostRpcRegistry> {
  return {
    "environment.list": () => ({ environments: [] }),
    "environment.secrets.list": () => ({
      secrets: [secretFixture()],
      removed: [],
    }),
    "environment.secrets.versions": () => ({
      versions: versionsFixture(),
      removal: null,
    }),
    "environment.secrets.rotation": () => ({
      rotation: host.rotation,
      lastVerify: null,
    }),
    "environment.secrets.create": () => host.create.promise,
    "environment.secrets.verify": () => host.verify.promise,
    "environment.secrets.replaceValue": () => host.replace.promise,
  };
}

function renderPage(harness: TeamPageHarness): void {
  const client = requireTeamHostClient();
  render(
    <SecretsPage
      client={client}
      hostId={client.getActiveHostId()}
      emptyText={SECRETS_EMPTY_TEXT}
      hostName={(hostId) => hostId}
      onHeaderActionChange={() => undefined}
    />,
    { wrapper: harness.Wrapper },
  );
}

function mountTeam(host: TeamSecretsHost): TeamPageHarness {
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "team", environmentId: "env-a" },
  });
  const harness = mountTeamPage(poolSource("editor"), handlersFor(host));
  renderPage(harness);
  return harness;
}

function buttonOf(testId: string): HTMLButtonElement {
  const element = screen.getByTestId(testId);
  if (!(element instanceof HTMLButtonElement)) {
    throw new Error(`${testId} is not a button`);
  }
  return element;
}

async function openFilledApiKeyForm(): Promise<void> {
  fireEvent.click(await screen.findByTestId("secrets-add"));
  fireEvent.click(await screen.findByTestId("secret-kind-option-api_key"));
  fireEvent.change(await screen.findByTestId("secret-form-name"), {
    target: { value: "STRIPE_KEY" },
  });
  fireEvent.change(screen.getByTestId("secret-form-hosts"), {
    target: { value: "api.stripe.com" },
  });
  fireEvent.change(screen.getByTestId("secret-form-value"), {
    target: { value: TYPED_VALUE },
  });
}

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  resetTeamPageHarness();
});

describe("a secrets dialog's notes when the account switches under the open page", () => {
  it("leaves neither A's note nor A's typed name and value for B", async () => {
    const host = teamSecretsHost();
    const harness = mountTeam(host);
    const signIn = controlTeamSignIn(harness);
    signIn.switchTo("user-me");
    await openFilledApiKeyForm();
    fireEvent.click(buttonOf("secret-form-continue"));
    const save = await screen.findByTestId("secret-save");
    onlineManager.setOnline(false);
    fireEvent.click(save);
    await waitFor(() =>
      expect(harness.queryClient.isMutating()).toBeGreaterThan(0),
    );
    signIn.reenter();
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    expect((await screen.findByTestId("secret-save-note")).textContent).toBe(
      "Couldn't save this secret.",
    );

    signIn.switchTo("user-b");

    await waitFor(() =>
      expect(screen.queryByTestId("secret-save-note")).toBeNull(),
    );
    expect(screen.queryByDisplayValue("STRIPE_KEY")).toBeNull();
    expect(screen.queryByDisplayValue(TYPED_VALUE)).toBeNull();
    expect(harness.paramsOf("environment.secrets.create")).toEqual([]);
  });
});
