import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { EnvironmentStatusResponse } from "@traycer/protocol/host/environment-schemas";
import { parkedHostStatus } from "@/components/settings/panels/__tests__/host-overview-test-support";
import { useHostTakesConnectors } from "@/hooks/environment/use-host-takes-connectors";
import type { HostRpcRegistry } from "@/lib/host";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createOwnEnvironmentAuthRuntime,
  installOwnEnvironmentTransport,
  signInOwnEnvironment,
  WINDOW_HOST,
  type OwnEnvironmentAuthRuntime,
  type OwnEnvironmentTransport,
} from "./own-environment-authn-test-support";
import { OwnEnvironmentAuthProvider } from "./own-environment-auth-provider";

const computer = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
  reachable: true,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => computer.client,
}));
vi.mock("@/hooks/host/use-connectable-host-ids", () => ({
  useConnectableHostIds: () => ({
    hostIds: computer.reachable ? [WINDOW_HOST] : [],
    resolved: true,
  }),
}));

let runtime: OwnEnvironmentAuthRuntime;
let transport: OwnEnvironmentTransport;

beforeEach(async () => {
  computer.reachable = true;
  resetNegotiatedManifests();
  transport = installOwnEnvironmentTransport(() => undefined, {
    environments: [],
  });
  runtime = createOwnEnvironmentAuthRuntime();
  await signInOwnEnvironment(runtime);
});

afterEach(() => {
  cleanup();
  transport.restore();
  runtime.dispose();
  useAuthStore.setState({ status: "signed-out" });
  resetNegotiatedManifests();
});

/** Asks a computer that answers its first contact as `contacted` says. */
function mount(
  contacted: () => void,
  principal: EnvironmentStatusResponse["principal"],
) {
  const contact = vi.fn(() => {
    contacted();
    return parkedHostStatus({ kind: "none" }, false, 0);
  });
  computer.client = buildEnvironmentClient({
    hostId: WINDOW_HOST,
    handlers: {
      "host.status": contact,
      "environment.status": () => environmentStatusFixture({ principal }),
    },
  }).client;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const answers: boolean[] = [];
  renderHook(
    () => {
      answers.push(useHostTakesConnectors(WINDOW_HOST, true));
    },
    {
      wrapper: (props: { children: ReactNode }) => (
        <OwnEnvironmentAuthProvider binding={runtime.binding}>
          <QueryClientProvider client={queryClient}>
            {props.children}
          </QueryClientProvider>
        </OwnEnvironmentAuthProvider>
      ),
    },
  );
  return { answers, contact, queryClient };
}

/** What a completed handshake with a computer that has environments records. */
function shakesHands(): void {
  recordNegotiatedHostMethods(WINDOW_HOST, [
    "host.status",
    "environment.status",
  ]);
}

describe("a computer nothing has contacted yet", () => {
  it("takes connectors once contacted, when it is in an environment", async () => {
    const { answers } = mount(shakesHands, { kind: "personal" });

    expect(answers).not.toContain(true);
    await waitFor(() => expect(answers.at(-1)).toBe(true));
  });

  it("never takes them when it is kept local", async () => {
    const { answers, queryClient } = mount(shakesHands, null);

    await waitFor(() =>
      expect(
        queryClient
          .getQueryCache()
          .getAll()
          .filter((query) => query.state.status === "success"),
      ).toHaveLength(2),
    );
    expect(answers).not.toContain(true);
  });

  it("is not waited for when it doesn't answer", async () => {
    const { answers } = mount(
      () => {
        throw new Error("no answer");
      },
      { kind: "personal" },
    );

    expect(answers).not.toContain(true);
    await waitFor(() => expect(answers.at(-1)).toBe(true));
  });

  it("is not contacted when it can't be reached", () => {
    computer.reachable = false;
    const { answers, contact } = mount(shakesHands, { kind: "personal" });

    expect(answers).toEqual([true]);
    expect(contact).not.toHaveBeenCalled();
  });
});

it("asks again of a computer updated since it was last contacted", async () => {
  recordNegotiatedHostMethods(WINDOW_HOST, ["host.status"]);
  const { answers } = mount(shakesHands, { kind: "personal" });

  expect(answers).not.toContain(true);
  await waitFor(() => expect(answers.at(-1)).toBe(true));
});
