import type { IStreamClient } from "../../host-transport/i-stream-client";
import type { IStreamSession } from "../../host-transport/i-stream-session";
import type { OpenViewClient } from "../../host-transport/open-view-client";
import { openViewConfirmationSchema } from "@traycer/protocol/host/open-view";
import { epicStateSubscribeV18 } from "@traycer/protocol/host/epic/state-subscribe";
import { epicStatusSubscribeV14 } from "@traycer/protocol/host/epic/status-subscribe";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";

type Client = IStreamClient<HostStreamRpcRegistry>;
type Method =
  | "epic.subscribe"
  | "epic.state.subscribe"
  | "epic.status.subscribe";

interface TaskOpening {
  readonly epicId: string;
  readonly lanes: Set<() => void>;
  current: OpenViewClient | null;
  owed: boolean;
}

// One transport per task handle. A warm return replaces the sinks of its
// existing worker streams. No grant or credential crosses into the worker.
const openings = new WeakMap<Client, TaskOpening>();

export function acceptsTaskProjection(client: Client, attemptId: string) {
  const opening = openings.get(client)?.current;
  return opening?.binding?.attemptId === attemptId && opening.permits();
}

function taskFor(client: Client, epicId: string): TaskOpening {
  const task = openings.get(client) ?? {
    epicId,
    lanes: new Set<() => void>(),
    current: null,
    owed: false,
  };
  if (task.epicId !== epicId) throw new Error("Task binding conflict");
  openings.set(client, task);
  return task;
}

/** A hidden write can need the ordinary worker before the first presentation.
 * Keep its sinks registered so a foreground grant can replace them in place. */
export function setOwedTaskLanes(
  client: Client,
  epicId: string,
  owed: boolean,
) {
  const task = taskFor(client, epicId);
  if (task.current || task.owed === owed) return;
  task.owed = owed;
  for (const rebind of task.lanes) rebind();
}

export function bindTaskOpening(
  client: Client,
  epicId: string,
  opening: OpenViewClient,
) {
  const task = taskFor(client, epicId);
  if (task.current !== null) throw new Error("Task binding conflict");
  task.owed = false;
  task.current = opening;
  const detach = () => {
    if (task.current !== opening) return;
    task.current = null;
    for (const rebind of task.lanes) rebind();
  };
  try {
    for (const rebind of task.lanes) rebind();
  } catch (error) {
    detach();
    throw error;
  }
  return detach;
}

function subscribe(
  client: Client,
  method: Method,
  params: unknown,
  epicId: string,
  opening: OpenViewClient,
): IStreamSession {
  const binding = opening.binding;
  if (
    binding === null ||
    !opening.permits() ||
    method === "epic.subscribe" ||
    !client.subscribeAtVersion
  )
    throw new Error("Task opening unavailable");
  if (method === "epic.status.subscribe") {
    const request = epicStatusSubscribeV14.openRequestSchema.parse(params);
    if (request.epicId !== epicId) throw new Error("Task status unavailable");
    return client.subscribeAtVersion(
      method,
      epicStatusSubscribeV14.schemaVersion,
      { ...request, opening: binding },
    );
  }
  const request = epicStateSubscribeV18.openRequestSchema.parse(params);
  if (request.epicId !== epicId) throw new Error("Task state unavailable");
  return client.subscribeAtVersion(
    method,
    epicStateSubscribeV18.schemaVersion,
    { ...request, resume: null, opening: binding },
  );
}

export function attachTaskLane(
  client: Client,
  method: Method,
  params: () => unknown,
  ordinary: () => IStreamSession,
  attach: (session: IStreamSession, attemptId: string | null) => void,
  detach: () => void,
): (() => void) | null {
  const task = openings.get(client);
  if (!task) return null;
  const rebind = () => {
    detach();
    const opening = task.current;
    if (!opening?.binding) {
      if (task.owed) attach(ordinary(), null);
      return;
    }
    const session = subscribe(client, method, params(), task.epicId, opening);
    const receive = session.onServerFrame.bind(session);
    session.onServerFrame = (handler) =>
      receive((frame, bytes) => {
        if (task.current !== opening || !opening.permits()) return;
        if (frame.kind === "openViewConfirmed") {
          const parsed = openViewConfirmationSchema.safeParse(frame);
          if (
            method === "epic.state.subscribe" &&
            bytes === null &&
            parsed.success
          )
            opening.confirm(parsed.data);
          return;
        }
        handler(frame, bytes);
      });
    attach(session, opening.binding.attemptId);
  };
  rebind();
  task.lanes.add(rebind);
  return () => task.lanes.delete(rebind);
}
