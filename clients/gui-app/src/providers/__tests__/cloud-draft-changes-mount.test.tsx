import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { cloudDraftChanges } from "@/lib/drafts/cloud-draft-changes";
import { CloudDraftChangesMount } from "@/providers/cloud-draft-changes-mount";
import { useAuthStore } from "@/stores/auth/auth-store";

const pool = vi.hoisted<{ client: FakeStreamClient | null; built: boolean }>(
  () => ({ client: null, built: true }),
);

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    const { poolEntry } =
      await import("@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures");
    return {
      ...actual,
      readProcessHostRpcTierPlan: () =>
        actual.createHostRpcTierPlan(pool.built ? poolEntry : null),
    };
  },
);
// As the real route does, a client only for a signed-in user.
vi.mock("@/hooks/host/use-pool-tier", () => ({
  useRoutedStreamClient: (
    _method: string,
    _surfaceHostId: string | null,
    _surfaceClient: object | null,
    options: { readonly userId: string | null },
  ) => ({
    client: options.userId === null ? null : pool.client,
    peerHostId: null,
  }),
}));
vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: () => null,
}));

describe("CloudDraftChangesMount", () => {
  let client: FakeStreamClient;
  let unfollow: () => void;

  beforeEach(() => {
    client = new FakeStreamClient(true);
    pool.client = client;
    pool.built = true;
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
    // A session that keeps its drafts in the cloud.
    unfollow = cloudDraftChanges.follow(() => undefined);
  });

  afterEach(() => {
    cleanup();
    unfollow();
    cloudDraftChanges.setStreamClient(null, null);
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  it("gives the pool's client to the drafts' changes, and takes it away when unmounted", () => {
    const view = render(<CloudDraftChangesMount />);
    expect(client.subscribes).toEqual([
      { method: "drafts.subscribeChanges", params: {} },
    ]);

    view.unmount();

    expect(client.sessions[0]?.closed).toBe(true);
    expect(client.sessions).toHaveLength(1);
  });

  it("takes the client away when the pool turns out not to serve the stream", () => {
    render(<CloudDraftChangesMount />);

    act(() => client.setMethodSupport("unsupported"));

    expect(client.sessions[0]?.closed).toBe(true);
    expect(client.sessions).toHaveLength(1);
  });

  it("takes the client away at a sign-out", () => {
    render(<CloudDraftChangesMount />);

    act(() => useAuthStore.setState(useAuthStore.getInitialState(), true));

    expect(client.sessions[0]?.closed).toBe(true);
    expect(client.sessions).toHaveLength(1);
  });

  it("gives no client in a build with no pool", () => {
    pool.built = false;

    render(<CloudDraftChangesMount />);

    expect(client.subscribes).toEqual([]);
  });
});
