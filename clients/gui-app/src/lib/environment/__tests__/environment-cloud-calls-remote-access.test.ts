import { describe, expect, it, vi } from "vitest";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { callEnvironmentCloud } from "@/lib/environment/environment-cloud-calls";

const readLocalHostId = vi.hoisted(() => vi.fn((): string | null => null));
vi.mock("@/lib/host/local-host-id-snapshot", () => ({
  readLocalHostIdSnapshot: readLocalHostId,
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
    remoteAccess: { enabled },
  };
}

// authn lists A with Remote access on and C with it off, in both answers.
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
        hostStates: [
          { ...A, remoteAccess: { enabled: true } },
          { ...C, remoteAccess: { enabled: false } },
        ].map((host) => ({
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

describe("environment.host.list and environment.history", () => {
  it("answer every host with its Remote access and do not read this app's own computer", async () => {
    const list = await callEnvironmentCloud(authn, "environment.host.list", {
      environmentId: ENVIRONMENT_ID,
    });
    const history = await callEnvironmentCloud(authn, "environment.history", {
      environmentId: ENVIRONMENT_ID,
      subject: null,
    });

    expect(
      list.hosts.map((host): [string, unknown] => [
        host.hostId,
        host.remoteAccess,
      ]),
    ).toEqual([
      [A.hostId, { enabled: true }],
      [C.hostId, { enabled: false }],
    ]);
    expect(
      history.hostStates.map((host) => [host.hostId, host.remoteAccess]),
    ).toEqual([
      [A.hostId, { enabled: true }],
      [C.hostId, { enabled: false }],
    ]);
    expect(readLocalHostId).not.toHaveBeenCalled();
  });
});
