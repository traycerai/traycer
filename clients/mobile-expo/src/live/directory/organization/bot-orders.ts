import {
  createBotOrderEdits,
  heldBotOrder,
  type BotOrderSave,
  type BotOrderShown,
} from "@/hooks/organization/organization-bot-order-edits";
import {
  botOrderAnswer,
  botOrderSupport,
  createBotOrderAnswers,
  mergeBotOrders,
  upgradedBotOrders,
  type BotOrderSupport,
} from "@/hooks/organization/organization-bot-orders";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  getNegotiatedStreamMethodVersions,
  subscribeNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import type { ComputerClient } from "../../../client";
import { sameFields } from "../../remember";
import { keepItems } from "../keep-items";
import { createPlane, type Readable } from "../plane";
import { accountPeer, call, linkOf, type Remote } from "../rpc";
import { commandError, sendCommand } from "./command";
import { followAccountPeer, openOrganizationStream, REFRESH } from "./stream";
import { organizationView } from "./view";

const COMMAND = "organization.command";

interface TaskBotOrder {
  /** Null when no order is served. */
  readonly entries: readonly string[] | null;
  /** The order a drag may begin from, or null while none may. */
  readonly editable: BotOrderShown | null;
}

interface TaskBotOrderPlane extends Readable<TaskBotOrder> {
  /**
   * Shows and saves `entries` in place of `shown`, the `editable` order the
   * drag began from. Rejects when it was not saved, with the old order back.
   */
  save(shown: BotOrderShown, entries: readonly string[]): Promise<void>;
}

function supportOf({ hostId }: Remote): BotOrderSupport {
  const streams = getNegotiatedStreamMethodVersions(hostId);
  return botOrderSupport({
    read: readNegotiatedMethodVersion(hostId, "organization.read"),
    refresh: readNegotiatedMethodVersion(hostId, REFRESH),
    subscribe:
      streams === null
        ? null
        : (streams.get("organization.subscribe") ?? false),
  });
}

/** Whether `peer` takes an edit of an order, which it added after serving them. */
function takesEdits({ hostId }: Remote): boolean {
  const version = readNegotiatedMethodVersion(hostId, COMMAND);
  return version !== null && version !== false && version.minor >= 1;
}

/** The person's own order of one task's bots, live. */
export function createTaskBotOrder(
  computer: ComputerClient,
  taskId: string,
): TaskBotOrderPlane {
  const remote = linkOf(computer);
  const taskIds = [taskId];
  const request = { taskIds, botOrderTaskIds: taskIds };
  const edits = createBotOrderEdits();
  const answers = createBotOrderAnswers();
  let orders: OrganizationView["botOrders"];
  let peer = accountPeer(computer, REFRESH);

  const plane = createPlane<TaskBotOrder>(
    { entries: null, editable: null },
    () => {
      edits.shown(taskIds);
      const stops = [
        edits.subscribe(publish),
        // Its stream makes the connection say what it serves.
        organizationView(computer).subscribe(() => undefined),
        followAccountPeer(computer, open),
      ];
      publish();
      return () => {
        edits.shown([]);
        for (const stop of stops) stop();
      };
    },
  );

  function open(next: Remote): () => void {
    peer = next;
    let close: (() => void) | null = null;
    const evaluate = () => {
      const serves = supportOf(next) === "serves";
      if (serves && close === null) close = follow(next);
      publish();
    };
    const stops = [
      subscribeNegotiatedManifests(evaluate),
      subscribeNegotiatedStreamVersions(evaluate),
    ];
    evaluate();
    return () => {
      for (const stop of stops) stop();
      close?.();
    };
  }

  function follow(from: Remote): () => void {
    const reading = new AbortController();
    const close = openOrganizationStream(from, request, (view) =>
      accept(view, (served) => answers.streamed(from.hostId, served)),
    );
    // The stream brings the same answer.
    read(from, reading.signal).catch(() => undefined);
    return () => {
      reading.abort();
      close();
    };
  }

  function accept(
    view: OrganizationView,
    taken: (served: OrganizationView["botOrders"]) => void,
  ): void {
    const answer = botOrderAnswer(view, taskIds, edits.failed);
    edits.answered(
      answer.taskIds,
      answer.orders !== undefined,
      answer.projected,
    );
    taken(answer.orders);
    orders = mergeBotOrders(orders, answer.orders, answer.taskIds);
    edits.settle({ ...view, botOrders: orders });
    publish();
  }

  async function read(from: Remote, signal: AbortSignal | null): Promise<void> {
    answers.refreshSent(from.hostId);
    const view = await call(from, REFRESH, request, signal);
    if (from !== peer) return;
    if (answers.refreshIsLatest(from.hostId)) {
      accept(view, () => undefined);
      return;
    }
    // A later answer stands. This one can still know a newer version.
    const { orders: found } = botOrderAnswer(view, taskIds, edits.failed);
    orders = upgradedBotOrders(orders, found);
    publish();
  }

  edits.onFailed(({ version, shownBefore }) => {
    const before = { taskId, version, entries: [...shownBefore] };
    orders = mergeBotOrders(orders, [before], taskIds);
    publish();
  });

  function publish(): void {
    const last = plane.get();
    const support = supportOf(peer);
    const served =
      support === "refuses"
        ? undefined
        : orders?.find((order) => order.taskId === taskId);
    const { saves, unconfirmed, projected } = edits.getSnapshot();
    const free =
      support === "serves" &&
      takesEdits(accountPeer(computer, COMMAND)) &&
      !saves.has(taskId) &&
      !unconfirmed.has(taskId) &&
      !projected.has(taskId);
    const next: TaskBotOrder =
      served === undefined
        ? { entries: null, editable: null }
        : {
            entries: keepItems(
              last.entries ?? [],
              heldBotOrder(edits.getSnapshot(), taskId) ?? served.entries,
            ),
            editable: free ? served : null,
          };
    if (!sameFields(last, next)) plane.set(next);
  }

  async function save(
    shown: BotOrderShown,
    entries: readonly string[],
  ): Promise<void> {
    const mine: BotOrderSave = {
      taskId,
      commandId: globalThis.crypto.randomUUID(),
      version: shown.version,
      entries,
      shownBefore: shown.entries,
    };
    if (!edits.begin(mine))
      throw new Error("The last order is still being saved.");
    const taker = accountPeer(computer, COMMAND);
    let failure: Error | null = null;
    try {
      await sendCommand(computer, mine.commandId, {
        kind: "botOrder",
        taskId,
        expectedVersion: mine.version,
        entries: [...entries],
      });
    } catch (error) {
      failure = commandError(error);
    }
    // The computer shows a save it has yet to pass on. Traycer cloud does not.
    if (taker !== remote) await read(peer, null).catch(() => undefined);
    else if (failure === null) edits.acknowledged(mine);
    edits.release(mine);
    if (failure !== null) throw failure;
  }

  return { get: plane.get, subscribe: plane.subscribe, save };
}
