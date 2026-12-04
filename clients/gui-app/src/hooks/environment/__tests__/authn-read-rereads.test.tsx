import "../../../../__tests__/test-browser-apis";

const scopeOverrides = vi.hoisted((): { current: Record<string, unknown> } => ({
  current: {},
}));
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const useHostScope = () => hostScopeFixture(scopeOverrides.current);
  return {
    useHostScope,
    useHostScopeFor: useHostScope,
    usePersonalHostScope: useHostScope,
    WINDOW_HOST_SELECTION: {
      scopedHostId: null,
      setScopedHostId: () => undefined,
    },
  };
});

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import { useSecretsRead } from "@/hooks/environment/use-environment-secrets-calls";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  mountTeamPage,
  mountVerifiedTeamProvidersPage,
  poolSource,
  personalPoolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { subscribeSignInReadsReask } from "@/lib/auth/sign-in-moves";

const LOCAL_HOST_ID = mockLocalHostEntry.hostId;
const ENVIRONMENT_ID = "env-personal";
const SECRET_ID = "sec-1";
const cloudViewer = vi.hoisted(() => ({ current: "user-me" }));
const signInReadSubscriptions: Array<() => void> = [];

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => cloudViewer.current,
}));

afterEach(() => {
  cleanup();
  for (const unsubscribe of signInReadSubscriptions.splice(0)) unsubscribe();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  scopeOverrides.current = {};
  cloudViewer.current = "user-me";
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

function RotationReader(props: { readonly secretId: string }): ReactNode {
  useSecretsRead({
    method: "environment.secrets.rotation",
    params: { environmentId: ENVIRONMENT_ID, secretId: props.secretId },
    enabled: true,
    poll: false,
  });
  return null;
}

function SecretsListReader(): ReactNode {
  useSecretsRead({
    method: "environment.secrets.list",
    params: { environmentId: ENVIRONMENT_ID },
    enabled: true,
    poll: false,
  });
  return null;
}

function VisibleRotationReader(): ReactNode {
  const query = useSecretsRead({
    method: "environment.secrets.rotation",
    params: { environmentId: "env-a", secretId: "RECOVERED" },
    enabled: true,
    poll: false,
  });
  let answer = "pending";
  if (query.isError) answer = "unread";
  else if (query.data !== undefined) answer = "read";
  return <p data-testid="rotation-read-answer">{answer}</p>;
}

function mountWindowHost(revision: { current: number }): TeamPageHarness {
  const harness = mountTeamPage(personalPoolSource(), {
    "environment.status": () =>
      environmentStatusFixture({
        principal: { kind: "personal" },
        receivedRevision: revision.current,
        appliedRevision: revision.current,
      }),
    "environment.localOverrides": () => ({ overrides: [] }),
    "environment.list": () => ({
      environments: [
        {
          environmentId: ENVIRONMENT_ID,
          ownerKind: "user",
          ownerId: "user-me",
          roomId: "room-personal",
          label: "Personal",
          effectiveRole: "owner",
          kind: "personal",
          hostCount: 1,
          providerHandle: null,
        },
      ],
    }),
    "environment.secrets.list": () => ({ secrets: [], removed: [] }),
    "environment.secrets.rotation": () => ({
      rotation: null,
      lastVerify: null,
    }),
  });
  recordNegotiatedHostManifest(LOCAL_HOST_ID, {
    "environment.status": { major: 1, minor: 1 },
    "environment.localOverrides": { major: 1, minor: 0 },
  });
  scopeOverrides.current = {
    host: hostScopeOptionFixture({ hostId: LOCAL_HOST_ID }),
    hostId: LOCAL_HOST_ID,
    status: "ready",
    client: requireTeamHostClient(),
  };
  return harness;
}

function readsOf(harness: TeamPageHarness, method: string): number {
  return harness.paramsOf(method).length;
}

function rotationReadsOf(harness: TeamPageHarness, secretId: string): number {
  return harness
    .paramsOf("environment.secrets.rotation")
    .filter(
      (params) =>
        typeof params === "object" &&
        params !== null &&
        "secretId" in params &&
        params.secretId === secretId,
    ).length;
}

describe("a Personal page on a computer that runs Personal", () => {
  it("reads a secret's rotation from authn again when the host status's revision moves", async () => {
    const revision = { current: 1 };
    const harness = mountWindowHost(revision);
    useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });
    render(
      <PersonalPageFrame section="shell">
        <RotationReader secretId={SECRET_ID} />
      </PersonalPageFrame>,
      { wrapper: harness.Wrapper },
    );
    await waitFor(() => {
      expect(readsOf(harness, "environment.secrets.rotation")).toBe(1);
      expect(readsOf(harness, "environment.list")).toBeGreaterThan(0);
    });
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    const before = readsOf(harness, "environment.secrets.rotation");

    revision.current = 2;
    await harness.queryClient.invalidateQueries({
      queryKey: hostQueryKeys.methodScope(LOCAL_HOST_ID, "environment.status"),
    });

    await waitFor(() => {
      expect(readsOf(harness, "environment.secrets.rotation")).toBeGreaterThan(
        before,
      );
    });
  });
});

describe("a Local row's page", () => {
  it("reads authn's secrets and the rotation its page shows again on focus, and not a rotation nobody observes", async () => {
    const harness = mountWindowHost({ current: 1 });
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: LOCAL_HOST_ID, hostName: "Studio" },
    });
    const page = (shown: boolean): ReactNode => (
      <PersonalPageFrame section="secrets">
        <SecretsListReader />
        <RotationReader secretId="SHOWN" />
        {shown ? <RotationReader secretId="UNOBSERVED" /> : null}
      </PersonalPageFrame>
    );
    const view = render(page(true), { wrapper: harness.Wrapper });
    await waitFor(() => {
      expect(readsOf(harness, "environment.secrets.list")).toBe(1);
      expect(rotationReadsOf(harness, "SHOWN")).toBe(1);
      expect(rotationReadsOf(harness, "UNOBSERVED")).toBe(1);
    });
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    view.rerender(page(false));

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => {
      expect(readsOf(harness, "environment.secrets.list")).toBe(2);
      expect(rotationReadsOf(harness, "SHOWN")).toBe(2);
    });
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    expect(rotationReadsOf(harness, "UNOBSERVED")).toBe(1);
  });

  it("re-reads a secret rotation answer under the refreshed bearer", async () => {
    let reads = 0;
    const harness = mountVerifiedTeamProvidersPage(poolSource("editor"), {
      "environment.list": () => ({ environments: [] }),
      "environment.secrets.rotation": () => {
        reads += 1;
        if (reads === 1) throw new Error("The rotation read was refused.");
        return { rotation: null, lastVerify: null };
      },
    });
    await waitFor(() =>
      expect(harness.auth.currentAuthEra().identity).toBe("team-test-user"),
    );
    const fixture = createAuthenticatedUserFixture(undefined);
    const user = {
      ...fixture,
      user: { ...fixture.user, id: "team-test-user" },
      userSubscription: {
        ...fixture.userSubscription,
        userID: "team-test-user",
      },
    };
    const refreshBearer = (token: string): void =>
      harness.auth.applyExternalSession({
        status: "signed-in",
        token,
        profile: {
          userId: "team-test-user",
          userName: "Team Test User",
          email: "team-test@example.invalid",
          avatarUrl: null,
        },
        user,
      });
    refreshBearer("token-a");
    cloudViewer.current = "team-test-user";
    signInReadSubscriptions.push(
      subscribeSignInReadsReask({
        auth: harness.auth,
        queryClient: harness.queryClient,
      }),
    );

    render(<VisibleRotationReader />, { wrapper: harness.Wrapper });
    await waitFor(() =>
      expect(screen.getByTestId("rotation-read-answer").textContent).toBe(
        "unread",
      ),
    );

    refreshBearer("token-a2");

    await waitFor(() =>
      expect(screen.getByTestId("rotation-read-answer").textContent).toBe(
        "read",
      ),
    );
    const rotationRequests = harness.cloudRequests.filter((request) =>
      new URL(request.url).pathname.endsWith("/rotation"),
    );
    expect(
      rotationRequests.map((request) => request.headers.authorization),
    ).toEqual(["Bearer token-a", "Bearer token-a2"]);
  });
});
