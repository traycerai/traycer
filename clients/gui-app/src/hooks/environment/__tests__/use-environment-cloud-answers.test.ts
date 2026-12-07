import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { useAuthStore } from "@/stores/auth/auth-store";
import { beginEnvironmentCloudAnswers } from "@/hooks/environment/use-environment-cloud";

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

beforeEach(() => {
  useAuthStore.setState({ status: "signed-in" });
});
afterEach(() => {
  useAuthStore.setState({ status: "signed-out" });
});

const answers = beginEnvironmentCloudAnswers(() => authn);
const idsOf = (rows: readonly { readonly hostId: string }[]): string[] =>
  rows.map((row) => row.hostId);

describe("environment.host.list and environment.history answers", () => {
  it("hide a computer with Remote access off on another computer and keep it on its own", async () => {
    const list = await answers.hostList(ENVIRONMENT_ID);
    const history = await answers.history({
      environmentId: ENVIRONMENT_ID,
      subject: null,
    });

    const listElsewhere = list.shown("other");
    const listOnC = list.shown(C.hostId);
    expect(idsOf(listElsewhere.hosts)).toEqual([A.hostId]);
    expect(listElsewhere.hidden.map((host) => host.hostId)).toEqual([C.hostId]);
    expect(idsOf(listOnC.hosts)).toEqual([A.hostId, C.hostId]);
    expect(listOnC.hidden.map((host) => host.hostId)).toEqual([]);
    expect(idsOf(history.shown("other").hostStates)).toEqual([A.hostId]);
    expect(idsOf(history.shown(C.hostId).hostStates)).toEqual([
      A.hostId,
      C.hostId,
    ]);
  });
});
