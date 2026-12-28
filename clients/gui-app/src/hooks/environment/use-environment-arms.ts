import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { useShallow } from "zustand/react/shallow";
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
  environmentPlainTerminalsSubscribeServerFrameSchema,
} from "@traycer/protocol/host/environment/arm-streams";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { PlainTerminalRecord } from "@traycer/protocol/host/terminal/plain-schemas";
import { publishHeldEnvironmentArmChatReader } from "@/lib/environment-arm/held-environment-arm-chats";
import { normalizeCloudEvent } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import {
  commGraphArrival,
  type CommGraphArrival,
} from "@/lib/comm-graph/comm-graph-events";
import type { EnvironmentArmGraph } from "@/lib/comm-graph/compose-comm-graph-events";
import {
  createEnvironmentArmLanes,
  type EnvironmentArmLaneSpec,
  type EnvironmentArmLanes,
} from "@/lib/environment-arm/environment-arm-lanes";
import {
  attachEnvironmentGraph,
  environmentGraphGrant,
  refuseEnvironmentGraph,
  watchEnvironmentGraph,
} from "@/lib/environment-arm/environment-graph-access";
import {
  isEnvironmentGraphRefused,
  parseEnvironmentGraphFrame,
  type EnvironmentGraphFrame,
} from "@/lib/environment-arm/environment-graph-tail";

import {
  accountUserId,
  useAuthStore,
  type AuthState,
} from "@/stores/auth/auth-store";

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
  /** The arm methods the pool's session serves, the graph's until it says no. */
  readonly supported: ReadonlySet<EnvironmentArmMethod>;
}

// Only a supported directory request can still supply a first team chat.
// Pending support keeps the total unknown without holding the first view.
export type ChatDiscovery = "directory" | "pending" | "failed" | "ready";

/**
 * Whether it is not known which environments have a graph arm, yet or any more.
 * `failed`: nor is anybody asking, since the list of them could not be read.
 */
export type GraphArmsPending = boolean | "failed";

/** Whose list of team environments it is, and each by the team that owns it. */
type GraphDirectory = Pick<
  EnvironmentArmScope,
  "viewerId" | "environmentIdByTeamId"
>;

let publishedArmState: {
  readonly scope: EnvironmentArmScope | null;
  readonly discovery: ChatDiscovery;
  readonly graphPending: GraphArmsPending;
  /** The last one known, for as long as the arms are pending. */
  readonly graphDirectory: GraphDirectory | null;
} = {
  scope: null,
  discovery: "ready",
  graphPending: false,
  graphDirectory: null,
};
const scopeListeners = new Set<() => void>();

export function publishEnvironmentArmScope(
  scope: EnvironmentArmScope | null,
  discovery: ChatDiscovery,
  graphPending: GraphArmsPending,
): void {
  if (
    publishedArmState.scope === scope &&
    publishedArmState.discovery === discovery &&
    publishedArmState.graphPending === graphPending
  )
    return;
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
  publishedArmState = {
    scope,
    discovery,
    graphPending,
    graphDirectory: nextGraphDirectory(scope, graphPending),
  };
  for (const listener of [...scopeListeners]) listener();
  deliverAttachments(waitingAttachments);
}

function nextGraphDirectory(
  scope: EnvironmentArmScope | null,
  graphPending: GraphArmsPending,
): GraphDirectory | null {
  if (scope?.supported.has("environment.communicationGraph.subscribe")) {
    const { viewerId, environmentIdByTeamId } = scope;
    return { viewerId, environmentIdByTeamId };
  }
  return graphPending === false ? null : publishedArmState.graphDirectory;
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

function readEnvironmentArmState(): typeof publishedArmState {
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
  const snapshotRef = useRef<readonly State[]>([]);
  const getSnapshot = useCallback((): readonly State[] => {
    const next = specs.map((spec) => lanes.read(spec.key, initial));
    const previous = snapshotRef.current;
    if (
      previous.length === next.length &&
      previous.every((state, index) => state === next[index])
    ) {
      return previous;
    }
    snapshotRef.current = next;
    return next;
  }, [initial, lanes, specs]);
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

interface TeamAttachment {
  readonly viewerId: string;
  readonly teamId: string;
  readonly taskId: string;
}

/** Those made while it was not known which environment is the team's. */
let waitingAttachments: readonly TeamAttachment[] = [];

/**
 * Reopens the held arms of `teamId`'s environment in `taskId` once the task is
 * attached to that team. An arm opened before the attachment ends with
 * `FORBIDDEN` - possibly after the attachment has answered - and the
 * attachment changes none of the ids its holders key on, so they would hold
 * it ended until they remount.
 *
 * What was read of the graph's feed is kept while no scope is published, so an
 * attachment made meanwhile waits for the next one.
 */
export function reopenEnvironmentArms(teamId: string, taskId: string): void {
  const viewerId = accountUserId(useAuthStore.getState());
  if (viewerId === null) return;
  deliverAttachments([
    ...waitingAttachments.filter(
      (waiting) => waiting.teamId !== teamId || waiting.taskId !== taskId,
    ),
    { viewerId, teamId, taskId },
  ]);
}

function deliverAttachments(attachments: readonly TeamAttachment[]): void {
  const { scope, graphPending } = publishedArmState;
  const viewerId = accountUserId(useAuthStore.getState());
  const waiting: TeamAttachment[] = [];
  for (const attachment of attachments) {
    if (attachment.viewerId !== viewerId) continue;
    const { teamId, taskId } = attachment;
    const environmentId =
      scope?.viewerId === viewerId
        ? scope.environmentIdByTeamId.get(teamId)
        : undefined;
    if (scope === null || environmentId === undefined) {
      if (graphPending !== false) waiting.push(attachment);
      continue;
    }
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
    attachEnvironmentGraph({ epicId: taskId, environmentId });
  }
  waitingAttachments = waiting;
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
  /** The arm was refused and gave up what it held. */
  readonly ended: boolean;
  readonly lifetime: object | null;
  /** The stream open now has reached the head, so what it brings next is new. */
  readonly live: boolean;
  /** The newest message a live stream brought. */
  readonly lastArrival: CommGraphArrival | null;
}
const NO_GRAPH: GraphState = Object.freeze({
  events: Object.freeze([]),
  cursor: null,
  ended: false,
  lifetime: null,
  live: false,
  lastArrival: null,
});
// An ended arm has nothing to hand over: it holds no one's history, and waits
// for none. Reopened, it starts over from `NO_GRAPH`, since its stream then
// reads the whole graph again.
const ENDED_GRAPH: GraphState = Object.freeze({
  events: Object.freeze([]),
  cursor: null,
  ended: true,
  lifetime: null,
  live: false,
  lastArrival: null,
});
const graphLanes = createEnvironmentArmLanes<
  GraphState,
  EnvironmentGraphFrame
>();

/** Where a task's team environments keep their graph feeds. */
export type EnvironmentGraphScope = Pick<
  EnvironmentArmScope,
  "poolHostId" | "client" | "viewerId"
>;

function graphLaneSpec(
  scope: EnvironmentGraphScope,
  environmentId: string,
  epicId: string,
): EnvironmentArmLaneSpec<GraphState, EnvironmentGraphFrame> {
  const feed = { epicId, environmentId };
  let grant: object | null = null;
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
    ended: ENDED_GRAPH,
    reopenedFromEnd: NO_GRAPH,
    open: (client, readState) => {
      grant = environmentGraphGrant(feed);
      return client.subscribeWithParamsProvider(
        "environment.communicationGraph.subscribe",
        () => ({ ...feed, sinceCursor: readState().cursor }),
      );
    },
    parse: parseEnvironmentGraphFrame,
    dropped: (state) => (state.live ? { ...state, live: false } : state),
    reduce: reduceGraphFrame,
    onEnded: (reason) => {
      if (isEnvironmentGraphRefused(reason)) {
        refuseEnvironmentGraph(feed, grant);
      }
    },
    watch: ({ end, restart }) =>
      watchEnvironmentGraph(feed, { onRefused: end, onAttached: restart }),
  };
}

function reduceGraphFrame(
  state: GraphState,
  frame: EnvironmentGraphFrame,
): GraphState {
  const live = state.live || frame.caughtUp;
  const seen = new Set(state.events.map((event) => event.eventId));
  const fresh = frame.events.filter((event) => !seen.has(event.eventId));
  const cursor = frame.cursor ?? state.cursor;
  if (fresh.length === 0 && cursor === state.cursor && live === state.live) {
    return state;
  }
  const arrived = state.live
    ? fresh.findLast((event) => !event.historicalUpload)
    : undefined;
  return {
    events: [...state.events, ...fresh],
    cursor,
    ended: false,
    lifetime: state.lifetime ?? {},
    live,
    lastArrival:
      arrived === undefined
        ? state.lastArrival
        : commGraphArrival(normalizeCloudEvent(arrived)),
  };
}

/** The team environments whose graph feeds a surface reads for itself. */
interface EnvironmentGraphFeeds {
  /**
   * `null` with none to read. It stays through a new connection to the pool, and
   * so does what was read of the feeds.
   */
  readonly scope: EnvironmentGraphScope | null;
  readonly pending: GraphArmsPending;
  /**
   * The environments whose feeds may be read and kept. While it is not known
   * which there are, they are those of the last answer. The same array for as
   * long as they are the same.
   */
  readonly environmentIds: readonly string[];
}

/**
 * The list of environments is read by itself, so it can name one whose team the
 * person has left. Only a signed-in list of teams is the membership: another one
 * is empty because no verdict is held.
 */
function readableEnvironmentIds(
  directory: GraphDirectory | null,
  auth: AuthState,
): string[] {
  if (directory === null || directory.viewerId !== accountUserId(auth)) {
    return [];
  }
  return [...directory.environmentIdByTeamId].flatMap(
    ([teamId, environmentId]) =>
      auth.status !== "signed-in" ||
      auth.shareableTeams.some((team) => team.teamId === teamId)
        ? [environmentId]
        : [],
  );
}

export function useEnvironmentGraphFeeds(): EnvironmentGraphFeeds {
  const { graphPending: pending, graphDirectory } = useSyncExternalStore(
    subscribeEnvironmentArmScope,
    readEnvironmentArmState,
    readEnvironmentArmState,
  );
  const published = useEnvironmentArmScope(
    "environment.communicationGraph.subscribe",
  );
  const poolHostId = published?.poolHostId;
  const client = published?.client;
  const viewerId = published?.viewerId;
  const scope = useMemo(
    () =>
      poolHostId === undefined || client === undefined || viewerId === undefined
        ? null
        : { poolHostId, client, viewerId },
    [client, poolHostId, viewerId],
  );
  const environmentIds = useAuthStore(
    useShallow((auth) => readableEnvironmentIds(graphDirectory, auth)),
  );
  return { scope, pending, environmentIds };
}

/**
 * The task's communication-graph events its team environments recorded, as
 * the pool's environment arm serves them, each exactly once: a stream that
 * redials continues after the last applied cursor.
 */
export function useEnvironmentArmGraphEvents(
  epicId: string,
): EnvironmentArmGraph {
  const {
    environmentIds,
    pending: graphPending,
    scope,
  } = useEnvironmentGraphFeeds();
  const pending = graphPending !== false;
  const specs = useMemo(
    () =>
      scope === null || epicId.length === 0
        ? []
        : environmentIds.map((environmentId) => ({
            environmentId,
            ...graphLaneSpec(scope, environmentId, epicId),
          })),
    [environmentIds, epicId, scope],
  );
  // While the pool's connection is made anew, an arm that was refused is let go:
  // it holds nothing to go on from, and the task can be the team's by the next.
  useEffect(() => {
    if (!pending) return;
    for (const { key } of specs) {
      if (graphLanes.read(key, NO_GRAPH) === ENDED_GRAPH)
        graphLanes.reopen(key);
    }
  }, [pending, specs]);
  const states = useEnvironmentArmStates(graphLanes, specs, NO_GRAPH);
  return useMemo(
    () => ({
      histories: states.flatMap((state, index) =>
        state.ended
          ? []
          : [
              {
                key: specs[index].key,
                environmentId: specs[index].environmentId,
                lifetime: state.lifetime,
                cursor: state.cursor,
                events: state.events,
              },
            ],
      ),
      historySettled: states.every((state) => state.live || state.ended),
      pending,
      failed: graphPending === "failed",
      arrivals: states.flatMap((state) => state.lastArrival ?? []),
    }),
    [graphPending, pending, specs, states],
  );
}
