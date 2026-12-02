import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { callEnvironmentCloud } from "@/lib/environment/environment-cloud-calls";

const app = vi.hoisted(() => ({ localHostId: null as string | null }));
vi.mock("@/lib/host/local-host-id-snapshot", () => ({
  readLocalHostIdSnapshot: () => app.localHostId,
}));

const ENVIRONMENT_ID = "env-personal";
const A = { hostId: "host-a", hostName: "Studio Mac" } as const;
const C = { hostId: "host-c", hostName: "Garage PC" } as const;

function hostRow(
  host: { readonly hostId: string; readonly hostName: string },
  enabled: boolean,
): Record<string, unknown> {
  return {
    ...host,
    hostKind: "personal",
    reportedAt: 1_700_000_000_000,
    online: true,
    purgePending: false,
    items: [],
    remoteAccess: { enabled, epoch: 1 },
  };
}

// authn's hosts route lists A with Remote access on and C with it off; its
// history route lists both as hosts of the configuration.
const authn: EnvironmentCloud = {
  authnBaseUrl: "https://authn.example.test",
  bearer: { kind: "cloud", getBearerToken: () => "test-bearer" },
  onOriginSignIn: () => true,
  transport: ({ url }) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith(`/environments/${ENVIRONMENT_ID}/hosts`)) {
      return Promise.resolve({
        status: 200,
        text: JSON.stringify({ hosts: [hostRow(A, true), hostRow(C, false)] }),
      });
    }
    return Promise.resolve({
      status: 200,
      text: JSON.stringify({
        entries: [],
        readerScope: "full",
        hostStates: [A, C].map((host) => ({
          ...host,
          state: "applied",
          reason: null,
          at: 1_700_000_000_000,
          lastReportedAt: 1_700_000_000_000,
        })),
      }),
    });
  },
};

async function hostIdsSeenFrom(localHostId: string | null): Promise<{
  listed: string[];
  history: string[];
}> {
  app.localHostId = localHostId;
  const list = await callEnvironmentCloud(authn, "environment.host.list", {
    environmentId: ENVIRONMENT_ID,
  });
  const history = await callEnvironmentCloud(authn, "environment.history", {
    environmentId: ENVIRONMENT_ID,
    subject: null,
  });
  return {
    listed: list.hosts.map((host) => host.hostId),
    history: history.hostStates.map((host) => host.hostId),
  };
}

describe("environment.host.list and environment.history", () => {
  beforeEach(() => {
    app.localHostId = null;
  });
  afterEach(() => {
    app.localHostId = null;
  });

  it("name a computer with Remote access off only when this app runs on it", async () => {
    expect(await hostIdsSeenFrom("host-b")).toEqual({
      listed: [A.hostId],
      history: [A.hostId],
    });
    expect(await hostIdsSeenFrom(C.hostId)).toEqual({
      listed: [A.hostId, C.hostId],
      history: [A.hostId, C.hostId],
    });
  });
});
