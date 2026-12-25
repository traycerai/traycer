import type {
  AgentActivityCoverage,
  EpicAgentActivity,
} from "@/lib/agent-activity";
import {
  getEpicAgentActivityWithFleetCarry,
  openAgentActivityStream,
  selectKnownHostsActivityCoverage,
  useAgentActivityStore,
} from "@/stores/agent-activity-store";
import { reconnectEngine } from "./lane";
import type { Remote } from "./rpc";

interface ActivityStream {
  readonly listeners: Set<() => void>;
  stop: (() => void) | null;
}

const streams = new WeakMap<Remote, ActivityStream>();

function open(remote: Remote, stream: ActivityStream): () => void {
  const close = openAgentActivityStream({
    hostId: remote.hostId,
    reconnectEngine: reconnectEngine(remote),
    wsStreamClient: remote.streamClient,
    onAuthError: null,
    plane: null,
  });
  const forget = useAgentActivityStore.subscribe(() => {
    for (const listener of [...stream.listeners]) listener();
  });
  return () => {
    forget();
    close();
  };
}

/** Which agents of each task are working, across the person's computers. */
export function watchActivity(
  remote: Remote,
  listener: () => void,
): () => void {
  let stream = streams.get(remote);
  if (stream === undefined) {
    stream = { listeners: new Set(), stop: null };
    streams.set(remote, stream);
    remote.signal.addEventListener(
      "abort",
      () => useAgentActivityStore.getState().resetHost(remote.hostId),
      { once: true },
    );
  }
  const shared = stream;
  const entry = () => listener();
  shared.listeners.add(entry);
  shared.stop ??= open(remote, shared);
  return () => {
    if (!shared.listeners.delete(entry) || shared.listeners.size > 0) return;
    const stop = shared.stop;
    shared.stop = null;
    stop?.();
  };
}

export function taskActivity(taskId: string): EpicAgentActivity {
  return getEpicAgentActivityWithFleetCarry(taskId);
}

/** Whether the counts above reach every one of the person's computers. */
export function activityCoverage(
  knownHostIds: readonly string[] | null,
): AgentActivityCoverage {
  return selectKnownHostsActivityCoverage(
    useAgentActivityStore.getState().byHost,
    knownHostIds,
  );
}
