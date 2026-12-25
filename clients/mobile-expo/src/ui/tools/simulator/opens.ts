import type { SimulatorInstanceChoice } from "@traycer/protocol/host/simulator/schemas";
import { mayHaveReachedHost } from "@traycer/protocol/host-transport/remote/rpc-types";
import { hostLabelAtSentenceStart } from "@/lib/host/host-name";
import { simulatorPendingOpenVerdict } from "@/lib/simulator-view/simulator-pending-open-verdict";
import { makeSimulatorTileRef } from "@/stores/epics/canvas/tile-schema/simulator-tile";
import {
  addSimulatorPendingOpen,
  placeSimulatorPendingOpenTile,
  removeSimulatorPendingOpen,
  updateSimulatorPendingOpen,
  useSimulatorPendingOpensStore,
  type SimulatorPendingOpen,
} from "@/stores/epics/simulator-pending-opens-store";
import type { ComputerClient } from "../../../client";
import { createPlane, type Readable } from "../../../live/directory/plane";
import { callFrom, type Remote } from "../../../live/directory/rpc";
import { toast } from "../../parts";
import { holdOwner, KEPT_MS, type HeldOwner } from "../connection";
import { hasCopies, openSimulator, V11, type Device } from "./calls";
import { listsSessions, simulatorCatalog } from "./catalog";
import { simulatorsOf, watchSimulators } from "./sessions";

export type OpeningState =
  | { readonly kind: "waiting" }
  | {
      readonly kind: "open";
      readonly device: Device;
      /** Nothing was asked of the computer yet, so the screen boots it. */
      readonly connect: boolean;
    }
  | { readonly kind: "failed"; readonly message: string };

/** What the person asked for, and where. */
export interface OpenRequest {
  readonly computer: ComputerClient;
  readonly taskId: string;
  readonly hostId: string;
  readonly hostName: string;
  readonly target: Omit<Device, "hostId" | "instanceKey"> & {
    readonly version: string;
  };
  /** The key of a running copy, or how to pick one. */
  readonly instance: SimulatorInstanceChoice;
}

export interface Opening extends Readable<OpeningState> {
  readonly request: OpenRequest;
}

const running = new Map<string, Opening>();

/** The open behind a row that is still waiting. */
export const openingOf = (requestId: string) => running.get(requestId) ?? null;

/** A computer picks a copy itself for these two; any other names one. */
export const namesCopy = (instance: SimulatorInstanceChoice) =>
  instance !== "auto" && instance !== "new";

/**
 * Boots or joins a simulator. It carries on when its screen is left: the
 * task's list shows it until the computer lists its session.
 */
export function startOpening(request: OpenRequest): Opening {
  let watched = false;
  const result = createPlane<OpeningState>({ kind: "waiting" }, () => {
    watched = true;
    return () => {
      watched = false;
    };
  });
  const opening = { ...result, request };
  function fail(message: string) {
    if (!watched) toast({ tone: "error", message });
    result.set({ kind: "failed", message });
  }
  void run(opening, fail, (device, connect) =>
    result.set({ kind: "open", device, connect }),
  );
  return opening;
}

async function run(
  opening: Opening,
  fail: (message: string) => void,
  place: (device: Device, connect: boolean) => void,
): Promise<void> {
  const { computer, taskId, hostId, hostName, target, instance } =
    opening.request;
  const name = hostLabelAtSentenceStart(hostName);
  let owner: HeldOwner;
  try {
    owner = await holdOwner(computer, hostId, KEPT_MS);
  } catch {
    return fail(`${name} is unreachable right now.`);
  }
  // A cold boot takes minutes, and the screen it was asked from may be gone.
  const { remote, release } = owner;
  const { simulatorId, platform } = target;
  const copies = hasCopies(remote);
  if (copies !== true) {
    release();
    // An older computer ignores `instance` and would share the device.
    if (instance === "new")
      return fail(
        copies === null
          ? `Couldn't reach ${hostName} yet. Try again.`
          : `${name} needs an update before it can boot another copy.`,
      );
    return place(
      { hostId, simulatorId, platform, name: target.name, instanceKey: null },
      true,
    );
  }

  const requestId = crypto.randomUUID();
  addSimulatorPendingOpen(
    {
      requestId,
      epicId: taskId,
      hostId,
      simulatorId,
      instanceKey: namesCopy(instance) ? instance : null,
      name: target.name,
      platform,
      version: target.version,
      sessionId: null,
      seenOpening: false,
      answerLost: false,
      placed: false,
    },
    (device) => place(device, false),
  );
  running.set(requestId, opening);
  const end = settle({
    requestId,
    computer,
    remote,
    release,
    taskId,
    fail,
  });
  try {
    const { simulator, session } = await openSimulator(
      remote,
      {
        epicId: taskId,
        simulatorId,
        platform,
        boot: true,
        instance,
        requestId,
      },
      V11,
    );
    updateSimulatorPendingOpen(requestId, {
      sessionId: session.sessionId ?? null,
    });
    placeSimulatorPendingOpenTile(
      requestId,
      makeSimulatorTileRef({
        hostId,
        simulatorId: simulator.simulatorId,
        platform: simulator.platform,
        name: simulator.name,
        instanceKey: session.instanceKey ?? null,
      }),
    );
  } catch (error) {
    if (mayHaveReachedHost(error))
      return updateSimulatorPendingOpen(requestId, { answerLost: true });
    end();
    fail("Couldn't open the simulator.");
  }
}

/**
 * Follows one open to its end. The computer's own state says how an open
 * whose answer was lost turned out. The row goes once the task's list has the
 * session in its place, or where no list ever will.
 */
function settle({
  requestId,
  computer,
  remote,
  release,
  taskId,
  fail,
}: {
  requestId: string;
  computer: ComputerClient;
  remote: Remote;
  release: () => void;
  taskId: string;
  fail: (message: string) => void;
}): () => void {
  const catalog = simulatorCatalog(computer.remote ?? remote, taskId);
  const pending = () =>
    useSimulatorPendingOpensStore.getState().byRequestId[requestId];
  let asked: string | null = null;
  let listed = false;

  function end() {
    for (const stop of stops) stop();
    release();
    remote.signal.removeEventListener("abort", cutOff);
    running.delete(requestId);
    removeSimulatorPendingOpen(requestId);
  }
  function lose(open: SimulatorPendingOpen) {
    end();
    fail(`Couldn't open ${open.name}.`);
  }
  function cutOff() {
    const open = pending();
    if (open === undefined) return;
    end();
    if (!open.placed) fail(`The connection ended while ${open.name} opened.`);
  }

  function judge() {
    const open = pending();
    if (open === undefined) return;
    const listing = catalog.get();
    if (
      open.sessionId !== null &&
      (!listsSessions(listing) ||
        listing.records.some(
          (record) =>
            record.hostId === open.hostId &&
            record.sessionId === open.sessionId,
        ))
    )
      return end();
    const live = simulatorsOf(remote, taskId);
    const state = live?.state ?? null;
    if (open.answerLost && !open.seenOpening && open.sessionId === null)
      void ask(state === null ? "none" : String(state.revision));
    if (live?.lifecycle !== "live" || state === null) return;
    const verdict = simulatorPendingOpenVerdict(open, state, remote.userId);
    switch (verdict.kind) {
      case "session": {
        const { session } = verdict;
        listed = true;
        placeSimulatorPendingOpenTile(
          requestId,
          makeSimulatorTileRef({
            hostId: open.hostId,
            simulatorId: session.simulatorId,
            platform: session.platform,
            name: open.name,
            instanceKey: session.instanceKey ?? null,
          }),
        );
        if (open.sessionId === null && session.sessionId !== undefined)
          updateSimulatorPendingOpen(requestId, {
            sessionId: session.sessionId,
          });
        return;
      }
      case "opening":
        if (!open.seenOpening)
          updateSimulatorPendingOpen(requestId, { seenOpening: true });
        return;
      case "gone":
        // The stream may predate an open it has never listed.
        if (open.sessionId !== null) {
          if (listed) end();
        } else if (open.seenOpening) lose(open);
    }
  }

  /** The stream says only what changed, so an open it never listed is asked for. */
  async function ask(revision: string): Promise<void> {
    if (asked === revision) return;
    asked = revision;
    try {
      const state = await callFrom(
        remote,
        "simulator.list",
        V11,
        { epicId: taskId },
        null,
      );
      const open = pending();
      if (open === undefined || open.sessionId !== null || open.seenOpening)
        return;
      if (
        simulatorPendingOpenVerdict(open, state, remote.userId).kind === "gone"
      )
        lose(open);
    } catch {
      // Not being able to ask is not the open having failed.
    }
  }

  const stops = [
    watchSimulators(remote, taskId, judge),
    catalog.subscribe(judge),
    useSimulatorPendingOpensStore.subscribe(judge),
  ];
  remote.signal.addEventListener("abort", cutOff, { once: true });
  return end;
}
