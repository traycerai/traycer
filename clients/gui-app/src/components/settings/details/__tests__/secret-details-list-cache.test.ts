/**
 * Details loads a removed secret through the real `loadSecretDetails`. The
 * list carries a host's failure (`failedAt`); the versions read (@1.1) does
 * not. The loader reads the list through the shared query cache so the page
 * and Details see one list: the structured removal, failure included, must
 * be in the cache under the list's method scope after the load, from one list
 * request and no more - and a list already in that cache never stands in for
 * the read, however fresh the client calls it.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  HostRpcError,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  mountTeamPage,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { loadSecretDetails } from "@/components/settings/details/secret-details-status";
import type { HostRpcRegistry } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { DetailsStatus } from "@/lib/settings-details-entry";
import { sandboxHostListItemFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { authQueryKeys } from "@/lib/query-keys";
import {
  beginEnvironmentCloudAnswers,
  beginEnvironmentCloudOperation,
  environmentCloudQuery,
} from "@/hooks/environment/use-environment-cloud";

type SecretsList = ResponseOfMethod<
  HostRpcRegistry,
  "environment.secrets.list"
>;

const AT = Date.UTC(2026, 9, 20, 9, 30);
const ENVIRONMENT = "env-a";
const SECRET = "sec-1";
const VIEWER = "user-me";

const REMOVED: SecretsList["removed"][number] = {
  id: SECRET,
  name: "STRIPE_KEY",
  removal: {
    outcome: "cleanup_requested",
    revokedAt: AT,
    destroyedAt: null,
    targets: [
      {
        target: "host",
        hostId: "host-a",
        hostName: "dev-box",
        state: "requested",
        at: AT,
        failedAt: AT,
      },
    ],
  },
};

const STATUS: DetailsStatus = {
  summary: "",
  currentVersion: null,
  changedBy: null,
  changedAt: null,
  reason: null,
  hosts: [],
};

const teamCloud = (): EnvironmentCloud =>
  requireTeamEnvironmentAuthnBinding().auth.environmentCloud();

/** The scope the page's own read of the list files its answer under. */
const listScope = (): readonly unknown[] =>
  environmentCloudQuery(
    "environment.secrets.list",
    { environmentId: ENVIRONMENT },
    VIEWER,
    [],
  ).queryKey.slice(0, 3);

/**
 * The whole key the page's own read files its answer under: the viewer is
 * part of it (`useEnvironmentSecretsQuery`'s `cacheKeyIdentity`), because a
 * configuration-scoped list is one viewer's answer.
 */
const listKey = (): readonly unknown[] =>
  environmentCloudQuery(
    "environment.secrets.list",
    { environmentId: ENVIRONMENT },
    VIEWER,
    [],
  ).queryKey;

const mountDetails = (onList: (() => void) | null): TeamPageHarness =>
  mountTeamPage(poolSource("editor"), {
    "environment.list": () => ({ environments: [] }),
    "environment.secrets.list": () => {
      onList?.();
      return { secrets: [], removed: [REMOVED] };
    },
    // The versions read (@1.1) carries no host failure.
    "environment.secrets.versions": () => ({
      versions: [],
      removal: {
        ...REMOVED.removal,
        targets: REMOVED.removal.targets.map((target) => ({
          target: target.target,
          hostId: target.hostId,
          hostName: target.hostName,
          state: target.state,
          at: target.at,
        })),
      },
    }),
  });

beforeEach(() => {
  useAuthStore.setState({
    contextMetadata: { userId: VIEWER, username: "me" },
  });
});

afterEach(() => {
  resetTeamPageHarness();
  useAuthStore.setState({ contextMetadata: null });
});

describe("loadSecretDetails for a removed secret whose host failed", () => {
  it("keeps the failure line and leaves the list, failure included, in the shared cache after one list request", async () => {
    const harness = mountDetails(null);
    // The harness collects an unobserved query at once; the cache is read
    // after the load, so keep what the load put there.
    harness.queryClient.setDefaultOptions({
      queries: { retry: false, gcTime: Infinity },
    });

    const loaded = await loadSecretDetails(
      { environmentId: ENVIRONMENT, kind: "secret", key: SECRET },
      {
        auth: null,
        environmentCloud: beginEnvironmentCloudOperation(teamCloud, () =>
          Promise.resolve(),
        ),
        environmentAnswers: beginEnvironmentCloudAnswers(teamCloud),
        queryClient: harness.queryClient,
        directory: null,
      },
      STATUS,
    );

    expect(loaded.status.summary).toContain("dev-box couldn't delete its copy");
    const cached = harness.queryClient.getQueriesData<SecretsList>({
      queryKey: listScope(),
    });
    // Under the page's own whole key, and ONLY there: a second entry of our
    // own would be one no observer ever refetches, which a sweep over this
    // scope would go on reading after the page's answer had moved on.
    expect(cached.map(([key]) => key)).toEqual([listKey()]);
    expect(cached.flatMap(([, list]) => list?.removed ?? [])).toEqual([
      REMOVED,
    ]);
    expect(harness.paramsOf("environment.secrets.list")).toEqual([
      { environmentId: ENVIRONMENT },
    ]);
    expect(harness.paramsOf("environment.secrets.versions")).toHaveLength(1);
  });

  it("asks authn for the list even when the cache holds one the client calls fresh", async () => {
    const harness = mountDetails(null);
    // The app's own client holds a read fresh for a minute
    // (`createAppQueryClient`). Details authorizes its read on every open, so
    // a cache hit must not stand in for it.
    harness.queryClient.setDefaultOptions({
      queries: { retry: false, gcTime: Infinity, staleTime: 60_000 },
    });
    harness.queryClient.setQueryData<SecretsList>(listKey(), {
      secrets: [],
      removed: [],
    });

    const loaded = await loadSecretDetails(
      { environmentId: ENVIRONMENT, kind: "secret", key: SECRET },
      {
        auth: null,
        environmentCloud: beginEnvironmentCloudOperation(teamCloud, () =>
          Promise.resolve(),
        ),
        environmentAnswers: beginEnvironmentCloudAnswers(teamCloud),
        queryClient: harness.queryClient,
        directory: null,
      },
      STATUS,
    );

    expect(harness.paramsOf("environment.secrets.list")).toEqual([
      { environmentId: ENVIRONMENT },
    ]);
    expect(loaded.status.summary).toContain("dev-box couldn't delete its copy");
  });

  it("does not send the versions read after sign-in changes between list and versions", async () => {
    let onOriginSignIn = true;
    const harness = mountDetails(() => {
      onOriginSignIn = false;
    });
    const baseCloud =
      requireTeamEnvironmentAuthnBinding().auth.environmentCloud();

    const signInMoves = (): EnvironmentCloud => ({
      ...baseCloud,
      onOriginSignIn: () => onOriginSignIn,
    });

    const loaded = loadSecretDetails(
      { environmentId: ENVIRONMENT, kind: "secret", key: SECRET },
      {
        auth: null,
        environmentCloud: beginEnvironmentCloudOperation(signInMoves, () =>
          Promise.resolve(),
        ),
        environmentAnswers: beginEnvironmentCloudAnswers(signInMoves),
        queryClient: harness.queryClient,
        directory: null,
      },
      STATUS,
    );

    const failure = loaded.catch((error: unknown) => error);
    const error = await failure;
    expect(error).toBeInstanceOf(HostRpcError);
    expect(error).toMatchObject({
      method: "environment.secrets.versions",
      message: "Connect to manage secrets.",
    });
    expect(harness.paramsOf("environment.secrets.list")).toEqual([
      { environmentId: ENVIRONMENT },
    ]);
    expect(harness.paramsOf("environment.secrets.versions")).toEqual([]);
  });
});

describe("loadSecretDetails for a removal that waits only on a host that is off", () => {
  it("says it deletes its copy when it next starts and offers no Retry", async () => {
    const owed = {
      ...REMOVED.removal,
      targets: REMOVED.removal.targets.map((target) => ({
        ...target,
        failedAt: null,
      })),
    };
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.list": () => ({ environments: [] }),
      "environment.secrets.list": () => ({
        secrets: [],
        removed: [{ ...REMOVED, removal: owed }],
      }),
      "environment.secrets.versions": () => ({ versions: [], removal: owed }),
    });
    harness.queryClient.setDefaultOptions({
      queries: { retry: false, gcTime: Infinity },
    });
    // The viewer's registry, as the app last read it: dev-box is off.
    harness.queryClient.setQueryData(
      authQueryKeys.registeredHosts(
        requireTeamEnvironmentAuthnBinding().auth,
        VIEWER,
      ),
      { hosts: [sandboxHostListItemFixture("host-a", "stopped", false)] },
    );

    const loaded = await loadSecretDetails(
      { environmentId: ENVIRONMENT, kind: "secret", key: SECRET },
      {
        auth: null,
        environmentCloud: beginEnvironmentCloudOperation(teamCloud, () =>
          Promise.resolve(),
        ),
        environmentAnswers: beginEnvironmentCloudAnswers(teamCloud),
        queryClient: harness.queryClient,
        directory: null,
      },
      STATUS,
    );

    expect(loaded.status.summary).toBe(
      "Cleanup requested · 1 that is off deletes its copy when it next starts",
    );
    expect(loaded.status.retryable).toBe(false);
  });
});
