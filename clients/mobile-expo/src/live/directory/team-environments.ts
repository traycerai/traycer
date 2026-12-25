import {
  publishEnvironmentArmScope,
  type EnvironmentArmMethod,
  type EnvironmentArmScope,
} from "@/hooks/environment/use-environment-arms";
import {
  createEnvironmentArmLanes,
  type EnvironmentArmLaneSpec,
} from "@/lib/environment-arm/environment-arm-lanes";
import { environmentChatsSubscribeServerFrameSchema } from "@traycer/protocol/host/environment/arm-streams";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { ComputerClient } from "../../client";
import { taskEnvironments } from "./environments";
import { keepItems } from "./keep-items";
import { createPlane, perHome, type Readable } from "./plane";

const CHATS = "environment.chats.subscribe";
const METHODS: readonly EnvironmentArmMethod[] = [
  CHATS,
  "environment.plainTerminals.subscribe",
  "environment.communicationGraph.subscribe",
];

type Scope = Readable<EnvironmentArmScope | null>;

/** The scopes some screen reads. Shared code sees the one that came last. */
const readScopes = new Set<Scope>();

function publishScope(): void {
  const scope = [...readScopes].at(-1)?.get() ?? null;
  // An arm nobody has answered for is asked, so no reader waits on the scope.
  publishEnvironmentArmScope(scope, false);
}

function sameScope(
  left: EnvironmentArmScope,
  right: EnvironmentArmScope,
): boolean {
  return (
    left.client === right.client &&
    left.environmentIds === right.environmentIds &&
    left.supported.size === right.supported.size &&
    [...left.supported].every((method) => right.supported.has(method))
  );
}

/**
 * The person's team environments and the cloud connection that serves what
 * they own in a task. While it is read, shared code reads their terminals and
 * messages by it too.
 */
export const teamEnvironments = perHome<Scope>((remote, computer) => {
  const environments = taskEnvironments(computer);
  let stopSupport: (() => void) | null = null;

  const plane = createPlane<EnvironmentArmScope | null>(null, () => {
    const stopList = environments.subscribe(update);
    readScopes.add(plane);
    update();
    return () => {
      stopList();
      stopSupport?.();
      stopSupport = null;
      readScopes.delete(plane);
      publishScope();
    };
  });

  function read(): EnvironmentArmScope | null {
    const teams = environments
      .get()
      .directory.filter(({ ownerKind }) => ownerKind === "organization");
    const cloud = teams.length === 0 ? null : computer.pool();
    if (cloud === null) return null;
    const { streamClient } = cloud;
    stopSupport ??= streamClient.subscribeMethodSupport(update);
    return {
      poolHostId: cloud.hostId,
      client: streamClient,
      viewerId: remote.userId,
      environmentIds: keepItems(
        plane.get()?.environmentIds ?? [],
        teams.map(({ environmentId }) => environmentId),
      ),
      environmentIdByTeamId: new Map(
        teams.map(({ ownerId, environmentId }) => [ownerId, environmentId]),
      ),
      // The first stream opens the connection that says what the cloud serves.
      supported: new Set(
        METHODS.filter(
          (method) => streamClient.getMethodSupport(method) !== "unsupported",
        ),
      ),
    };
  }

  function update(): void {
    const last = plane.get();
    const next = read();
    if (last === null || next === null || !sameScope(last, next))
      plane.set(next);
    publishScope();
  }

  return plane;
});

type Chats = readonly CloudChatSummary[];
type ChatLaneSpec = EnvironmentArmLaneSpec<Chats, Chats>;

const NO_CHATS: Chats = [];
const chatLanes = createEnvironmentArmLanes<Chats, Chats>();

function chatLane(
  scope: EnvironmentArmScope,
  environmentId: string,
  taskId: string,
): ChatLaneSpec {
  const { poolHostId, client, viewerId } = scope;
  return {
    key: JSON.stringify([poolHostId, viewerId, environmentId, taskId]),
    poolHostId,
    client,
    initial: NO_CHATS,
    ended: NO_CHATS,
    reopenedFromEnd: NO_CHATS,
    open: (stream) => stream.subscribe(CHATS, { environmentId, taskId }),
    parse(envelope) {
      const { data } =
        environmentChatsSubscribeServerFrameSchema.safeParse(envelope);
      if (data === undefined) return null;
      if (data.kind === "pong") return { kind: "pong" };
      return { kind: "frame", generation: data.generation, frame: data.chats };
    },
    reduce: (_held, chats) => chats,
  };
}

/** The task's chats that the person's team environments own, live. */
export function teamChats(
  computer: ComputerClient,
  taskId: string,
): Readable<Chats> {
  const scopes = teamEnvironments(computer);
  let lanes: readonly ChatLaneSpec[] = [];
  let stopLanes: () => void = () => undefined;

  function update(): void {
    plane.set(
      keepItems(
        plane.get(),
        lanes.flatMap(({ key }) => chatLanes.read(key, NO_CHATS)),
      ),
    );
  }

  function follow(): void {
    const stopLast = stopLanes;
    const scope = scopes.get();
    lanes =
      scope === null || !scope.supported.has(CHATS)
        ? []
        : scope.environmentIds.map((id) => chatLane(scope, id, taskId));
    const stops = lanes.flatMap((lane) => [
      chatLanes.subscribe(lane.key, update),
      chatLanes.acquire(lane),
    ]);
    stopLanes = () => {
      for (const stop of stops) stop();
    };
    // After the new holds, so a lane in both sets keeps its stream.
    stopLast();
    update();
  }

  const plane = createPlane<Chats>(NO_CHATS, () => {
    const stopScopes = scopes.subscribe(follow);
    follow();
    return () => {
      stopScopes();
      stopLanes();
      stopLanes = () => undefined;
    };
  });
  return plane;
}
