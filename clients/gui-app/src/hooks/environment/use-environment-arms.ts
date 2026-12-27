import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { CloudChatSummaryV17 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { retainKnownCloudChatPublicIds } from "@/lib/chats/compose-task-chat-list";
import type {
  HostCommunicationGraphCloudFeedCursor,
  HostCommunicationGraphCloudFeedEvent,
} from "@traycer/protocol/host/epic/communication-graph";
import {
  environmentChatsSubscribeServerFrameSchema,
  environmentChatsSubscribeServerFrameV12Schema,
  environmentCommunicationGraphSubscribeServerFrameSchema,
  environmentPlainTerminalsSubscribeServerFrameSchema,
} from "@traycer/protocol/host/environment/arm-streams";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { PlainTerminalRecord } from "@traycer/protocol/host/terminal/plain-schemas";
import { publishHeldEnvironmentArmChatReader } from "@/lib/environment-arm/held-environment-arm-chats";
import type {
  EnvironmentArmGraph,
  EnvironmentArmGraphFeeds,
} from "@/lib/comm-graph/compose-comm-graph-events";
import {
  createEnvironmentArmLanes,
  type EnvironmentArmLaneSpec,
  type EnvironmentArmLanes,
} from "@/lib/environment-arm/environment-arm-lanes";

export type EnvironmentArmMethod =
  | "environment.chats.subscribe"
  | "environment.plainTerminals.subscribe"
  | "environment.communicationGraph.subscribe";

/**
 * Where the arms are read: published by `EnvironmentArmScopeMount`, the one
 * reader of the pool's client, the session's verdict and the viewer's team
 * environments, and only in a build with a pool. A surface that shows arm
 * rows reads this and nothing of the host runtime itself.
 */
export interface EnvironmentArmScope {
  readonly poolHostId: string;
  readonly client: IHostStreamClient<HostStreamRpcRegistry>;
  readonly viewerId: string;
  /** The viewer's team environments: the only ones with an arm. */
  readonly environmentIds: readonly string[];
  /** Each of those environments by the team that owns it. */
  readonly environmentIdByTeamId: ReadonlyMap<string, string>;
  /**
   * The arm methods the pool's session serves. The graph's is one until the pool
   * says that it does not serve it: its stream waits for that answer, and tells
   * a pool that is still to answer from one that cannot be reached.
   */
  readonly supported: ReadonlySet<EnvironmentArmMethod>;
}

// Only a supported directory request can still supply a first team chat.
// Pending support keeps the total unknown without holding the first view.
export type ChatDiscovery = "directory" | "pending" | "failed" | "ready";

interface PublishedArmState {
  readonly scope: EnvironmentArmScope | null;
  readonly discovery: ChatDiscovery;
  /** Which environments have a graph arm is not known yet, or no longer. */
  readonly graphPending: boolean;
  /** The viewer is in a team, and the list of environments is not in. */
  readonly graphUnread: boolean;
}

/** What is read while no `EnvironmentArmScopeMount` has published anything. */
const UNPUBLISHED: PublishedArmState = Object.freeze({
  scope: null,
  discovery: "ready",
  graphPending: false,
  graphUnread: false,
});
let publishedArmState = UNPUBLISHED;
const scopeListeners = new Set<() => void>();

export function publishEnvironmentArmScope(
  scope: EnvironmentArmScope | null,
  discovery: ChatDiscovery,
  graphPending: boolean,
  graphUnread: boolean,
): void {
  if (
    // Saying that there are none is news to whoever waits to hear which.
    publishedArmState !== UNPUBLISHED &&
    publishedArmState.scope === scope &&
    publishedArmState.discovery === discovery &&
    publishedArmState.graphPending === graphPending &&
    publishedArmState.graphUnread === graphUnread
  )
    return;
  publishArmState({ scope, discovery, graphPending, graphUnread });
}

/** For the mount as it goes: nothing says any longer which arms there are. */
export function unpublishEnvironmentArmScope(): void {
  publishArmState(UNPUBLISHED);
}

function publishArmState(next: PublishedArmState): void {
  const { scope } = next;
  if (publishedArmState.scope !== scope) {
    publishHeldEnvironmentArmChatReader(
      scope !== null && scope.supported.has("environment.chats.subscribe")
        ? {
            viewerId: scope.viewerId,
            environmentIds: scope.environmentIds,
            read: (taskId, environmentId) =>
              chatLanes.read(
                laneKey(
                  "environment.chats.subscribe",
                  scope,
                  environmentId,
                  taskId,
                ),
                NO_CHATS,
              ).chats,
          }
        : null,
    );
  }
  publishedArmState = next;
  for (const listener of [...scopeListeners]) listener();
}

function subscribeEnvironmentArmScope(listener: () => void): () => void {
  scopeListeners.add(listener);
  return () => {
    scopeListeners.delete(listener);
  };
}

function readEnvironmentArmScope(): EnvironmentArmScope | null {
  return publishedArmState.scope;
}

function readEnvironmentArmState(): PublishedArmState {
  return publishedArmState;
}

/**
 * Where `method`'s arms are read, or `null` when there are none to read: no
 * scope is published (a build without a server pool, a session the cloud has
 * not authorized, a viewer in no team) or the pool does not serve the
 * method. The task's attachment is not known here - an environment the task
 * is not attached to ends its arm with `FORBIDDEN`, which reads as no rows.
 */
function useEnvironmentArmScope(
  method: EnvironmentArmMethod,
): EnvironmentArmScope | null {
  const scope = useSyncExternalStore(
    subscribeEnvironmentArmScope,
    readEnvironmentArmScope,
    readEnvironmentArmScope,
  );
  return scope !== null && scope.supported.has(method) ? scope : null;
}

/**
 * Holds every lane in `specs` while mounted and reads their states, one per
 * spec, as a stable array: the same array until some lane's state moves.
 * `specs` is memoized by its caller, so its identity moves only when the
 * lanes it names do.
 */
function useEnvironmentArmStates<State, Frame>(
  lanes: EnvironmentArmLanes<State, Frame>,
  specs: readonly EnvironmentArmLaneSpec<State, Frame>[],
  initial: State,
): readonly State[] {
  useEffect(() => {
    const releases = specs.map((spec) => lanes.acquire(spec));
    return () => {
      for (const release of releases) release();
    };
  }, [lanes, specs]);
  const read = useCallback(
    (key: string) => lanes.read(key, initial),
    [initial, lanes],
  );
  return useEnvironmentArmValues(lanes, specs, read);
}

/** What `read` says of every lane in `specs`, as a stable array. */
function useEnvironmentArmValues<State, Frame, Value>(
  lanes: EnvironmentArmLanes<State, Frame>,
  specs: readonly EnvironmentArmLaneSpec<State, Frame>[],
  read: (key: string) => Value,
): readonly Value[] {
  const subscribe = useCallback(
    (listener: () => void) => {
      const unsubscribes = specs.map((spec) =>
        lanes.subscribe(spec.key, listener),
      );
      return () => {
        for (const unsubscribe of unsubscribes) unsubscribe();
      };
    },
    [lanes, specs],
  );
  const snapshotRef = useRef<readonly Value[]>([]);
  const getSnapshot = useCallback((): readonly Value[] => {
    const next = specs.map((spec) => read(spec.key));
    const previous = snapshotRef.current;
    if (
      previous.length === next.length &&
      previous.every((state, index) => state === next[index])
    ) {
      return previous;
    }
    snapshotRef.current = next;
    return next;
  }, [read, specs]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function laneKey(
  method: EnvironmentArmMethod,
  scope: Pick<EnvironmentArmScope, "poolHostId" | "viewerId">,
  environmentId: string,
  scopeId: string,
): string {
  return JSON.stringify([
    method,
    scope.poolHostId,
    scope.viewerId,
    environmentId,
    scopeId,
  ]);
}

/**
 * Reopens the held arms of `teamId`'s environment in `taskId` once the task is
 * attached to that team. An arm opened before the attachment ends with
 * `FORBIDDEN` - possibly after the attachment has answered - and the
 * attachment changes none of the ids its holders key on, so they would hold
 * it ended until they remount.
 */
export function reopenEnvironmentArms(teamId: string, taskId: string): void {
  const { scope } = publishedArmState;
  if (scope === null) return;
  const environmentId = scope.environmentIdByTeamId.get(teamId);
  if (environmentId === undefined) return;
  chatLanes.reopen(
    laneKey("environment.chats.subscribe", scope, environmentId, taskId),
  );
  terminalLanes.reopen(
    laneKey(
      "environment.plainTerminals.subscribe",
      scope,
      environmentId,
      taskId,
    ),
  );
  graphLanes.reopen(
    laneKey(
      "environment.communicationGraph.subscribe",
      scope,
      environmentId,
      taskId,
    ),
  );
}

// ---- chats ---------------------------------------------------------------- //

type ChatsFrame = readonly CloudChatSummaryV17[];
interface ChatsState {
  readonly interrupted?: boolean;
  /** The arm has answered: a snapshot arrived, or the arm ended. */
  readonly settled: boolean;
  readonly chats: readonly CloudChatSummaryV17[];
}
const NO_CHATS: ChatsState = Object.freeze({
  settled: false,
  chats: Object.freeze([]),
});
const ENDED_CHATS: ChatsState = Object.freeze({
  settled: true,
  chats: Object.freeze([]),
});
const chatLanes = createEnvironmentArmLanes<ChatsState, ChatsFrame>();

/**
 * The task's chats that its team environments own, as the pool's
 * environment arm serves them to a member - private ones included. Each
 * row's `identity.ownerUserId` is its environment.
 */
export function useEnvironmentArmChats(
  taskId: string,
): readonly CloudChatSummaryV17[] {
  return useEnvironmentArmChatState(taskId).chats;
}

export function useEnvironmentArmChatState(
  taskId: string,
): ChatsState & { readonly discoveryFailed: boolean } {
  const { scope: publishedScope, discovery } = useSyncExternalStore(
    subscribeEnvironmentArmScope,
    readEnvironmentArmState,
    readEnvironmentArmState,
  );
  const scope = publishedScope?.supported.has("environment.chats.subscribe")
    ? publishedScope
    : null;
  const specs = useMemo(
    () =>
      scope === null || taskId.length === 0
        ? []
        : scope.environmentIds.map(
            (
              environmentId,
            ): EnvironmentArmLaneSpec<ChatsState, ChatsFrame> => ({
              key: laneKey(
                "environment.chats.subscribe",
                scope,
                environmentId,
                taskId,
              ),
              poolHostId: scope.poolHostId,
              client: scope.client,
              initial: NO_CHATS,
              interrupted: { ...NO_CHATS, interrupted: true },
              ended: ENDED_CHATS,
              reopenedFromEnd: ENDED_CHATS,
              open: (client) =>
                client.subscribe("environment.chats.subscribe", {
                  environmentId,
                  taskId,
                }),
              parse: (envelope, session) => {
                const version = session.getNegotiatedSchemaVersion();
                const schema =
                  version?.major === 1 && version.minor >= 2
                    ? environmentChatsSubscribeServerFrameV12Schema
                    : environmentChatsSubscribeServerFrameSchema;
                const parsed = schema.safeParse(envelope);
                if (!parsed.success) return null;
                return parsed.data.kind === "pong"
                  ? { kind: "pong" }
                  : {
                      kind: "frame",
                      generation: parsed.data.generation,
                      frame: parsed.data.chats.map((chat) => ({
                        ...chat,
                        publicId:
                          "publicId" in chat &&
                          typeof chat.publicId === "string"
                            ? chat.publicId
                            : null,
                      })),
                    };
              },
              reduce: (state, chats) => ({
                settled: true,
                chats: retainKnownCloudChatPublicIds(chats, state.chats),
              }),
              reachesHead: () => true,
            }),
          ),
    [scope, taskId],
  );
  const states = useEnvironmentArmStates(chatLanes, specs, NO_CHATS);
  return useMemo(
    () => ({
      discoveryFailed: taskId.length > 0 && discovery === "failed",
      settled:
        taskId.length === 0 ||
        (discovery !== "pending" &&
          discovery !== "directory" &&
          states.every((state) => state.settled)),
      chats: states.flatMap((state) => state.chats),
      interrupted:
        (discovery === "pending" && states.length === 0) ||
        states.some((state) => state.interrupted),
    }),
    [discovery, states, taskId],
  );
}

// ---- plain terminals ------------------------------------------------------ //

interface TerminalsState {
  readonly catalogVersion: number;
  readonly terminals: readonly PlainTerminalRecord[];
}
const NO_TERMINALS: TerminalsState = Object.freeze({
  catalogVersion: -1,
  terminals: Object.freeze([]),
});
const terminalLanes = createEnvironmentArmLanes<
  TerminalsState,
  TerminalsState
>();

/**
 * The task's plain-terminal catalog rows its team environments own, as the
 * pool's environment arm serves them: records only, with no live runtime.
 */
export function useEnvironmentArmTerminals(
  epicId: string,
): readonly PlainTerminalRecord[] {
  const scope = useEnvironmentArmScope("environment.plainTerminals.subscribe");
  const specs = useMemo(
    () =>
      scope === null || epicId.length === 0
        ? []
        : scope.environmentIds.map(
            (
              environmentId,
            ): EnvironmentArmLaneSpec<TerminalsState, TerminalsState> => ({
              key: laneKey(
                "environment.plainTerminals.subscribe",
                scope,
                environmentId,
                epicId,
              ),
              poolHostId: scope.poolHostId,
              client: scope.client,
              initial: NO_TERMINALS,
              ended: NO_TERMINALS,
              reopenedFromEnd: NO_TERMINALS,
              open: (client) =>
                client.subscribe("environment.plainTerminals.subscribe", {
                  environmentId,
                  epicId,
                }),
              parse: (envelope) => {
                const parsed =
                  environmentPlainTerminalsSubscribeServerFrameSchema.safeParse(
                    envelope,
                  );
                if (!parsed.success) return null;
                return parsed.data.kind === "pong"
                  ? { kind: "pong" }
                  : {
                      kind: "frame",
                      generation: parsed.data.generation,
                      frame: {
                        catalogVersion: parsed.data.catalogVersion,
                        terminals: parsed.data.terminals,
                      },
                    };
              },
              // A snapshot of an older catalog than the one held is a late
              // frame, not a rollback.
              reduce: (state, next) =>
                next.catalogVersion < state.catalogVersion ? state : next,
              reachesHead: () => true,
            }),
          ),
    [scope, epicId],
  );
  const states = useEnvironmentArmStates(terminalLanes, specs, NO_TERMINALS);
  return useMemo(() => states.flatMap((state) => state.terminals), [states]);
}

// ---- communication graph -------------------------------------------------- //

interface GraphState {
  readonly events: readonly HostCommunicationGraphCloudFeedEvent[];
  readonly cursor: HostCommunicationGraphCloudFeedCursor | null;
  /** The rows held run to the head that some frame of theirs has reached. */
  readonly historyRead: boolean;
}
interface GraphFrame {
  readonly events: readonly HostCommunicationGraphCloudFeedEvent[];
  readonly cursor: HostCommunicationGraphCloudFeedCursor | null;
  readonly caughtUp: boolean;
}
const NO_GRAPH: GraphState = Object.freeze({
  events: Object.freeze([]),
  cursor: null,
  historyRead: false,
});
const graphLanes = createEnvironmentArmLanes<GraphState, GraphFrame>();

/**
 * The task's communication-graph events its team environments recorded, as
 * the pool's environment arm serves them, each exactly once: a stream that
 * redials continues after the last applied cursor.
 */
export function useEnvironmentArmGraphFeeds(
  epicId: string,
): EnvironmentArmGraphFeeds {
  const published = useSyncExternalStore(
    subscribeEnvironmentArmScope,
    readEnvironmentArmState,
    readEnvironmentArmState,
  );
  // A build with a pool has a mount that is still to publish.
  const pending =
    published === UNPUBLISHED
      ? readProcessHostRpcTierPlan().pool !== null
      : published.graphPending;
  const unread = published.graphUnread;
  const scope = useEnvironmentArmScope(
    "environment.communicationGraph.subscribe",
  );
  // Not the scope itself, which is another one each time the pool's connection
  // drops and what it serves is unknown: the lanes keep their rows and their
  // cursor through that, and redial by themselves.
  const poolHostId = scope?.poolHostId;
  const client = scope?.client;
  const viewerId = scope?.viewerId;
  const environmentIdByTeamId = scope?.environmentIdByTeamId;
  const environments = useMemo(
    () =>
      poolHostId === undefined ||
      client === undefined ||
      viewerId === undefined ||
      environmentIdByTeamId === undefined ||
      epicId.length === 0
        ? []
        : Array.from(environmentIdByTeamId, ([teamId, environmentId]) => ({
            teamId,
            spec: graphLaneSpec(
              { poolHostId, client, viewerId },
              environmentId,
              epicId,
            ),
          })),
    [client, environmentIdByTeamId, epicId, poolHostId, viewerId],
  );
  const specs = useMemo(
    () => environments.map(({ spec }) => spec),
    [environments],
  );
  const states = useEnvironmentArmStates(graphLanes, specs, NO_GRAPH);
  const answers = useEnvironmentArmValues(
    graphLanes,
    specs,
    graphLanes.readAnswer,
  );
  return useMemo(
    () => ({
      arms: environments.map(({ teamId }, index) => ({
        teamId,
        events: states[index].events,
        historyRead: states[index].historyRead,
        answer: answers[index],
      })),
      pending,
      unread,
    }),
    [answers, environments, pending, states, unread],
  );
}

/** {@link useEnvironmentArmGraphFeeds}, for a reader of the rows alone. */
export function useEnvironmentArmGraphEvents(
  epicId: string,
): EnvironmentArmGraph {
  const { arms } = useEnvironmentArmGraphFeeds(epicId);
  return useMemo(
    () => ({
      events: arms.flatMap((arm) => arm.events),
      historySettled: arms.every((arm) => arm.answer !== "pending"),
    }),
    [arms],
  );
}

function graphLaneSpec(
  scope: Pick<EnvironmentArmScope, "poolHostId" | "client" | "viewerId">,
  environmentId: string,
  epicId: string,
): EnvironmentArmLaneSpec<GraphState, GraphFrame> {
  return {
    key: laneKey(
      "environment.communicationGraph.subscribe",
      scope,
      environmentId,
      epicId,
    ),
    poolHostId: scope.poolHostId,
    client: scope.client,
    initial: NO_GRAPH,
    // An ended arm holds no one's history, and one that is reopened reads the
    // whole graph again.
    ended: NO_GRAPH,
    reopenedFromEnd: NO_GRAPH,
    open: (client, readState) =>
      client.subscribeWithParamsProvider(
        "environment.communicationGraph.subscribe",
        () => ({
          environmentId,
          epicId,
          sinceCursor: readState().cursor,
        }),
      ),
    parse: (envelope) => {
      const parsed =
        environmentCommunicationGraphSubscribeServerFrameSchema.safeParse(
          envelope,
        );
      if (!parsed.success) return null;
      return parsed.data.kind === "pong"
        ? { kind: "pong" }
        : {
            kind: "frame",
            generation: parsed.data.generation,
            frame: {
              events: parsed.data.events,
              cursor: parsed.data.cursor,
              caughtUp: parsed.data.caughtUp,
            },
          };
    },
    reduce: (state, frame) => {
      const seen = new Set(state.events.map((event) => event.eventId));
      const fresh = frame.events.filter((event) => !seen.has(event.eventId));
      const cursor = frame.cursor ?? state.cursor;
      const historyRead = state.historyRead || frame.caughtUp;
      return fresh.length === 0 &&
        cursor === state.cursor &&
        historyRead === state.historyRead
        ? state
        : { events: [...state.events, ...fresh], cursor, historyRead };
    },
    reachesHead: (frame) => frame.caughtUp,
  };
}
