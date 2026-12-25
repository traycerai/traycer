import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useConfigurationRevision } from "@/hooks/environment/use-configuration-revision";
import { useEnvironmentStatusRead } from "@/hooks/environment/use-environment-reads";
import { useHostQuery } from "@/hooks/host/use-host-query";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  mountTeamPage,
  personalPoolSource,
  resetTeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";

// Personal's id is read from `environment.list` under the signed-in viewer.
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));

const HOST_ID = "host-a";
const PERSONAL = { environmentId: "env-personal" } as const;

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  resetNegotiatedManifests();
});

/** The Personal page's readers of the status and of the revision, beside a list it shows. */
function PersonalReaders(props: {
  readonly client: HostClient<HostRpcRegistry>;
}): ReactNode {
  const status = useEnvironmentStatusRead(props.client, HOST_ID, true);
  useConfigurationRevision(PERSONAL.environmentId, "personal");
  useHostQuery<HostRpcRegistry, "environment.configuration.mcpServers.list">({
    cacheKeyIdentity: undefined,
    client: props.client,
    method: "environment.configuration.mcpServers.list",
    params: PERSONAL,
    options: {},
  });
  return (
    <p data-testid="revision">{String(status.data?.receivedRevision ?? "")}</p>
  );
}

describe("a Personal revision change", () => {
  it.each([
    { moved: "the revision alone", reported: 1, reads: 1 },
    { moved: "the revision and the computer's report", reported: 2, reads: 2 },
  ])(
    "rereads the Personal MCP servers $reads times for $moved",
    async ({ reported, reads }) => {
      let reportedRevision = 1;
      let configurationRevision = 1;
      let listAsked = 0;
      let mcpAsked = 0;
      const handlers: MockHandlerMap<HostRpcRegistry> = {
        "environment.status": () =>
          environmentStatusFixture({
            principal: { kind: "personal" },
            receivedRevision: reportedRevision,
            appliedRevision: reportedRevision,
          }),
        "environment.configuration.revision": () => ({
          revision: String(configurationRevision),
        }),
        "environment.list": () => {
          listAsked += 1;
          return {
            environments: [
              {
                environmentId: "env-personal",
                ownerKind: "user" as const,
                ownerId: "user-me",
                roomId: "room-personal",
                label: "Personal",
                effectiveRole: "owner" as const,
                kind: "personal" as const,
                hostCount: 1,
                providerHandle: null,
              },
            ],
          };
        },
        "environment.configuration.mcpServers.list": () => {
          mcpAsked += 1;
          return { servers: [] };
        },
      };
      const { client } = buildEnvironmentClient({ hostId: HOST_ID, handlers });
      const harness = mountTeamPage(personalPoolSource(), handlers);
      recordNegotiatedHostManifest(HOST_ID, {
        "environment.status": { major: 1, minor: 1 },
      });
      render(
        <harness.Wrapper>
          <PersonalReaders client={client} />
        </harness.Wrapper>,
      );
      await waitFor(() => {
        expect(screen.getByTestId("revision").textContent).toBe("1");
        expect(mcpAsked).toBeGreaterThan(0);
        // Personal's id has been read, so the next revision can name it.
        expect(listAsked).toBe(1);
        expect(harness.queryClient.isFetching()).toBe(0);
      });
      const opening = mcpAsked;

      // The next poll of each.
      configurationRevision = 2;
      reportedRevision = reported;
      await harness.queryClient.invalidateQueries({
        predicate: ({ queryKey }) =>
          ["environment.status", "environment.configuration.revision"].some(
            (method) => hostQueryKeys.matchesMethodOnAnyHost(queryKey, method),
          ),
      });

      await waitFor(() => {
        expect(screen.getByTestId("revision").textContent).toBe(
          String(reported),
        );
        expect(mcpAsked - opening).toBe(reads);
        expect(harness.queryClient.isFetching()).toBe(0);
      });
    },
  );
});
