import { waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  getEpicSessionController,
  __resetEpicSessionControllerForTests,
} from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  openTestEpicTab,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  assertTestFixture,
  FakePoolEndpoint,
  poolStatusLaneSnapshot,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { createProxiedInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";

it("closes the replayed status subscription when a reconnect cannot serve the records lane", async () => {
  const endpoint = new FakePoolEndpoint("wss://pool.test/status-replay", {
    omittedStreamMethods: [],
    omittedStreamMethodsByBackend: {
      "status-only": ["epic.state.subscribe", "artifact.subscribe"],
    },
    acknowledgeOpen: false,
    backendForPhysicalDial: (dial) => (dial === 0 ? "complete" : "status-only"),
  });
  const receive = vi.fn();
  const transport = endpoint.openTransport("replay-user", () => ({
    identity: { userId: "replay-user" },
    getBearerToken: () => "replay-token",
  }));
  const factory = getEpicRuntimeWorkerFactoryOverride();
  const candidate = createProxiedInProcessEpicRuntimeWorker();
  __setEpicRuntimeWorkerFactoryForTests(() => candidate.createWorker());
  const client = transport.remoteTransport.streamClient;
  const subscribe = client.subscribe.bind(client);
  vi.spyOn(client, "subscribe").mockImplementation((method, params) => {
    const stream = subscribe(method, params);
    if (method === "epic.status.subscribe") {
      const listen = stream.onServerFrame.bind(stream);
      vi.spyOn(stream, "onServerFrame").mockImplementation((handler) =>
        listen((frame, bytes) => {
          receive(frame);
          handler(frame, bytes);
        }),
      );
    }
    return stream;
  });
  installTestEpicSessionEnvironment({
    ...defaultTestEpicSessionEnvironment(),
    openTransport: () => transport.durableTransport,
  });
  onTestFinished(() => {
    __resetEpicSessionControllerForTests();
    __getOpenEpicRegistryForTests().disposeAll();
    __setEpicRuntimeWorkerFactoryForTests(factory);
    transport.durableTransport.close();
    vi.restoreAllMocks();
  });
  const controller = getEpicSessionController();
  mountTestSelectionAuthority({ hosts: [] });
  openTestEpicTab("replay-tab", "replay-epic", "Pool task");
  controller.attachSurface("replay-epic", "replay-tab");
  await waitFor(() => expect(endpoint.sockets[0]?.opens.length).toBe(1));
  const first = endpoint.sockets[0];
  assertTestFixture(first, "expected initial pool socket");
  first.sendOpenAck();
  await waitFor(() =>
    expect(first.subscriptions.map(({ method }) => method)).toEqual([
      "epic.status.subscribe",
    ]),
  );
  const old = first.subscriptions.find(
    ({ method }) => method === "epic.status.subscribe",
  );
  assertTestFixture(old, "expected original status subscription");
  // The status lead opens the records subscription, still unanswered here.
  first.sendStreamFrame(old.streamId, poolStatusLaneSnapshot("first"), null);
  await waitFor(() =>
    expect(first.subscriptions.map(({ method }) => method)).toContain(
      "epic.state.subscribe",
    ),
  );
  receive.mockClear();
  // The socket can reconnect before the worker processes the lane-status messages.
  candidate.setDelivery("queued");
  first.closeFromServer();
  await waitFor(() => expect(endpoint.sockets[1]?.opens.length).toBe(1));
  const next = endpoint.sockets[1];
  assertTestFixture(next, "expected reconnected pool socket");
  next.sendOpenAck();
  expect(next.openAckStreamMethods.at(0)).not.toContain("epic.state.subscribe");
  await waitFor(() =>
    expect(next.subscriptions.map(({ method }) => method)).toContain(
      "epic.status.subscribe",
    ),
  );
  const replay = next.subscriptions.find(
    ({ method }) => method === "epic.status.subscribe",
  );
  assertTestFixture(replay, "expected replayed status subscription");
  expect(next.clientSocketClosed).toBe(false);
  expect(next.clientClosedStreamIds).not.toContain(replay.streamId);
  const live = poolStatusLaneSnapshot("live");
  next.sendStreamFrame(replay.streamId, live, null);
  await waitFor(() => expect(receive).toHaveBeenCalledWith(live));

  // A live stream on this socket witnesses delivery past the late frame.
  const other =
    transport.remoteTransport.streamClient.subscribeWithParamsProvider(
      "epic.status.subscribe",
      () => ({ epicId: "other-epic" }),
    );
  const otherReceive = vi.fn();
  other.onServerFrame(otherReceive);
  onTestFinished(() => other.close());
  const otherId = await waitFor(() => {
    const subscription = next.subscriptions.find(
      ({ method, streamId }) =>
        method === "epic.status.subscribe" && streamId !== replay.streamId,
    );
    assertTestFixture(subscription, "expected independent status subscription");
    return subscription.streamId;
  });
  await candidate.flush();
  await waitFor(() =>
    expect(next.clientClosedStreamIds).toContain(replay.streamId),
  );

  next.sendStreamFrame(replay.streamId, poolStatusLaneSnapshot("late"), null);
  const barrier = poolStatusLaneSnapshot("still-live");
  next.sendStreamFrame(otherId, barrier, null);
  await waitFor(() => expect(otherReceive).toHaveBeenCalledWith(barrier, null));
  expect(receive.mock.calls).toEqual([[live]]);
});
