import "../../../../../__tests__/test-browser-apis";
import { useContext } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { EnvironmentHostRecordV12 } from "@traycer/protocol/host/environment/contracts";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import {
  HostRpcError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { ENVIRONMENT_CLOUD_QUERY_SCOPE } from "@/hooks/environment/use-environment-cloud";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  negotiateMethodsOn,
  providerState,
  reachableHost,
  teamEnvironments,
} from "./mcp-skills-test-support";
import {
  mountTeamPageThroughBoundary,
  requireTeamHostClient,
  requireViewingHostClient,
  resetTeamPageHarness,
  admitCurrentUserToTeamWindow,
  hostIdsOf,
  registerBorrowableRemoteSession,
  TEAM_TEST_VIEWER,
} from "./team-configuration-test-support";
import { pickProvider } from "@/components/settings/panels/__tests__/provider-switcher-test-support";

// A team page reads through the team's viewing host. The host list names who
// may be viewed and polls slowly; a read the viewing host could not answer for
// want of a connection asks for the list at once. The host list and the reads
// are stood in; the binding, the viewing-host hook, the list query and the
// page are real.
vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/host/runtime")>();
  const useHostBinding = () => {
    const provided = useContext(original.HostRuntimeContext);
    return (
      provided ?? {
        hostId: "host-local",
        hostClient: requireTeamHostClient(),
      }
    );
  };
  return {
    ...original,
    useHostBinding,
    useHostClient: () => useHostBinding().hostClient,
  };
});
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: (await import("@/lib/host/runtime")).useHostClient,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => TEAM_TEST_VIEWER,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => {
    if (hostId === null) return null;
    return hostId === mockRemoteHostEntry.hostId
      ? requireViewingHostClient()
      : requireTeamHostClient().createRequesterForHostId(hostId);
  },
}));

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
});

function transportFailure(method: string): RetryableTransportError {
  return new RetryableTransportError({
    replaySafetyFromKey: false,
    code: "RPC_ERROR",
    message: "The relay did not answer.",
    requestId: "req-away",
    method,
    fatalDetails: null,
  });
}

function refusal(method: string): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message: "The host refused the read.",
    requestId: "req-refused",
    method,
    fatalDetails: null,
  });
}

const viewingHost: EnvironmentHostRecordV12 = {
  ...reachableHost,
  hostId: mockRemoteHostEntry.hostId,
  hostLabel: "Team box",
};

/**
 * A team page whose inventory names `viewingHost` reachable until the list is
 * asked a second time, when it names it offline. `secondAnswer` settles when
 * the second ask is answered; `answers` counts every answer so far.
 */
async function mountPage(
  providersList: () => ResponseOfMethod<HostRpcRegistry, "providers.list">,
) {
  let answers = 0;
  let inventoryAnswersAtProviderRead = 0;
  let release: () => void = () => undefined;
  const secondAnswer = new Promise<void>((resolve) => {
    release = resolve;
  });
  const harness = mountTeamPageThroughBoundary(
    "editor",
    {
      "environment.host.list": () => {
        answers += 1;
        if (answers === 2) release();
        return {
          hosts: [{ ...viewingHost, reachable: answers < 2 }],
        };
      },
      "environment.list": () => teamEnvironments,
      "environment.plans.list": () => ({ plans: [] }),
      "providers.list": () => {
        inventoryAnswersAtProviderRead = answers;
        return providersList();
      },
    },
    "providers",
  );
  harness.queryClient.setQueryDefaults(
    hostQueryKeys.methodScope(
      ENVIRONMENT_CLOUD_QUERY_SCOPE,
      "environment.host.list",
    ),
    { staleTime: Infinity },
  );
  await waitFor(() => {
    expect(useAuthStore.getState().contextMetadata?.userId).toBe(
      TEAM_TEST_VIEWER,
    );
  });
  admitCurrentUserToTeamWindow();
  registerBorrowableRemoteSession(viewingHost.hostId);
  negotiateMethodsOn(viewingHost.hostId, {
    "providers.list": { major: 10, minor: 20 },
  });
  render(<EnvironmentProviderSource />, {
    wrapper: (props) => (
      <harness.Wrapper>
        <RunnerHostProvider runnerHost={harness.runnerHost}>
          {props.children}
        </RunnerHostProvider>
      </harness.Wrapper>
    ),
  });
  await screen.findByTestId("provider-switcher");
  pickProvider("Claude Code");
  return {
    harness,
    secondAnswer,
    answers: () => answers,
    inventoryAnswersAtProviderRead: () => inventoryAnswersAtProviderRead,
  };
}

/** A provider read must not leave a host-list refetch in flight. */
function expectNoRefetch(
  queryClient: QueryClient,
  answersBefore: number,
  answersAfter: number,
): void {
  expect(
    queryClient.isFetching({
      queryKey: hostQueryKeys.methodScope(
        ENVIRONMENT_CLOUD_QUERY_SCOPE,
        "environment.host.list",
      ),
    }),
  ).toBe(0);
  expect(answersAfter).toBe(answersBefore);
}

describe("TeamViewingHostBinding, a failed read from the viewing host", () => {
  it("asks the host list again and leaves the failure line for the unavailable card", async () => {
    const page = await mountPage(() => {
      throw transportFailure("providers.list");
    });

    await page.secondAnswer;

    expect(await screen.findByText(/can be reached/)).toBeTruthy();
  });

  it("does not ask again when the host answered and refused", async () => {
    const page = await mountPage(() => {
      throw refusal("providers.list");
    });

    expect(hostIdsOf(page.harness, "providers.list")).toContain(
      mockRemoteHostEntry.hostId,
    );
    await waitFor(() => {
      expect(
        page.harness.queryClient
          .getQueryCache()
          .findAll({
            queryKey: ["host", mockRemoteHostEntry.hostId, "providers.list"],
          })
          .some((query) => query.state.status === "success"),
      ).toBe(true);
    });

    expectNoRefetch(
      page.harness.queryClient,
      page.inventoryAnswersAtProviderRead(),
      page.answers(),
    );
  });

  it("does not ask again when another host's read fails in transport", async () => {
    let answered: () => void = () => undefined;
    const viewingRead = new Promise<void>((resolve) => {
      answered = resolve;
    });
    const page = await mountPage(() => {
      answered();
      const state = providerState("claude-code", null);
      return { providers: [state], native: null };
    });
    await viewingRead;
    await page.harness.queryClient.refetchQueries({
      queryKey: hostQueryKeys.methodScope(
        mockRemoteHostEntry.hostId,
        "providers.list",
      ),
    });
    const answersBeforeOtherHostFailure = page.answers();

    await expect(
      page.harness.queryClient.fetchQuery({
        queryKey: hostQueryKeys.methodScope("host-local", "providers.list"),
        queryFn: () => Promise.reject(transportFailure("providers.list")),
      }),
    ).rejects.toBeInstanceOf(RetryableTransportError);

    expectNoRefetch(
      page.harness.queryClient,
      answersBeforeOtherHostFailure,
      page.answers(),
    );
  });
});
