import { isBotOrderScope } from "@/hooks/organization/organization-bot-orders";
import { replaceEqualDeep } from "@tanstack/react-query";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import type { ComputerClient } from "../../../client";
import { createPlane, perHome, type Readable } from "../plane";
import { call } from "../rpc";
import { nextRequests } from "./requests";
import { followAccountPeer, openOrganizationStream, REFRESH } from "./stream";

/** The most tasks one request may name. */
const TASKS_PER_REQUEST = 100;

/** Which lists a change reaches: every one, or only those filtered by label. */
export type HistoryChange = "every-list" | "label-filtered";

interface OrganizationPlane extends Readable<OrganizationView | null> {
  /** Keeps these tasks' labels in the view until the returned release. */
  watchTasks(taskIds: readonly string[]): () => void;
  /** Notes a command's id before it is sent, so its failure is told. */
  sending(commandId: string): void;
  /** Hears each time the account's tasks changed somewhere. */
  onChange(listener: (change: HistoryChange) => void): () => void;
}

const failureListeners = new Set<(message: string) => void>();

/** Hears each label or order edit that was taken and then could not be saved. */
export function onOrganizationFailure(
  listener: (message: string) => void,
): () => void {
  const entry = (message: string) => listener(message);
  failureListeners.add(entry);
  return () => {
    failureListeners.delete(entry);
  };
}

/** Whether a label itself, or a task that has one, reads differently. */
function labelsChanged(
  last: OrganizationView,
  next: OrganizationView,
): boolean {
  if (last.catalog !== next.catalog) return true;
  // A task seen for the first time changed nothing.
  return Object.entries(last.taskLabels).some(
    ([taskId, labels]) =>
      Object.hasOwn(next.taskLabels, taskId) &&
      next.taskLabels[taskId] !== labels,
  );
}

function changeBetween(
  last: OrganizationView,
  next: OrganizationView,
): HistoryChange | null {
  // The first marker is where counting starts, and older computers send none.
  const moved =
    last.historyInvalidation !== undefined &&
    next.historyInvalidation !== undefined &&
    last.historyInvalidation !== next.historyInvalidation;
  if (moved) return "every-list";
  return labelsChanged(last, next) ? "label-filtered" : null;
}

/** The person's labels, the watched tasks' labels, and what moves History. */
export const organizationView = perHome<OrganizationPlane>(
  (_remote, computer) => {
    const watched = new Map<object, readonly string[]>();
    const lanes = new Map<readonly string[], () => void>();
    const changeListeners = new Set<(change: HistoryChange) => void>();
    const seenFailures = new Set<string>();
    const sentEarly = new Set<string>();
    let requests: readonly (readonly string[])[] = [];
    let settled: OrganizationView | null = null;
    let answered = false;
    let active = false;

    const plane = createPlane<OrganizationView | null>(null, () => {
      active = true;
      const stopAccount = open([]);
      arrange();
      return () => {
        active = false;
        stopAccount();
        for (const close of lanes.values()) close();
        lanes.clear();
      };
    });

    /** With no task, a request brings the labels and the account's marker. */
    function open(taskIds: readonly string[]): () => void {
      return followAccountPeer(computer, (peer) => {
        const request = { taskIds: [...taskIds] };
        const reading = new AbortController();
        let streamed = false;
        const close = openOrganizationStream(peer, request, (view) => {
          streamed = true;
          accept(view, taskIds);
        });
        call(peer, REFRESH, request, reading.signal).then(
          (view) => {
            if (!streamed) accept(view, taskIds);
          },
          // The stream brings the same answer.
          () => undefined,
        );
        return () => {
          reading.abort();
          close();
        };
      });
    }

    function arrange(): void {
      requests = nextRequests(
        requests,
        new Set([...watched.values()].flat()),
        TASKS_PER_REQUEST,
      );
      if (!active) return;
      const wanted = new Set(requests);
      for (const [request, close] of lanes) {
        if (wanted.has(request)) continue;
        lanes.delete(request);
        close();
      }
      for (const request of requests)
        if (!lanes.has(request)) lanes.set(request, open(request));
    }

    function accept(next: OrganizationView, taskIds: readonly string[]): void {
      const last = plane.get();
      tellFailures(next);
      const labels = { ...last?.taskLabels };
      for (const taskId of taskIds) delete labels[taskId];
      const marker = last?.historyInvalidation;
      const view = replaceEqualDeep(last, {
        ...next,
        // The one task they are asked for keeps them.
        botOrders: undefined,
        ready: last?.ready === true || next.ready,
        // A task request can carry a marker from another moment.
        historyInvalidation:
          taskIds.length === 0 ? (next.historyInvalidation ?? marker) : marker,
        taskLabels: { ...labels, ...next.taskLabels },
      });
      plane.set(view);
      settle(view);
    }

    function settle(view: OrganizationView): void {
      if (
        !view.ready ||
        view.pending.some(({ scope }) => !isBotOrderScope(scope))
      )
        return;
      const last = settled;
      settled = view;
      const change = last === null ? null : changeBetween(last, view);
      if (change === null) return;
      for (const listener of [...changeListeners]) listener(change);
    }

    /** The computer keeps its failures, so the first answer's are old ones. */
    function tellFailures({ failures }: OrganizationView): void {
      const fresh = failures.filter(({ commandIds }) => {
        const id = commandIds.join();
        if (seenFailures.has(id)) return false;
        seenFailures.add(id);
        return answered || commandIds.some((command) => sentEarly.has(command));
      });
      answered = true;
      sentEarly.clear();
      const failure = fresh.at(-1);
      if (failure === undefined) return;
      const message =
        failure.reason === "conflict"
          ? "Labels changed elsewhere. Your pending edits were discarded."
          : `A label change couldn’t be saved. ${failure.message}`;
      for (const listener of [...failureListeners])
        listener(isBotOrderScope(failure.scope) ? failure.message : message);
    }

    return {
      get: plane.get,
      subscribe: plane.subscribe,
      watchTasks(taskIds) {
        const holder = {};
        watched.set(holder, taskIds);
        arrange();
        return () => {
          if (watched.delete(holder)) arrange();
        };
      },
      sending(commandId) {
        if (!answered) sentEarly.add(commandId);
      },
      onChange(listener) {
        const entry = (change: HistoryChange) => listener(change);
        changeListeners.add(entry);
        const stop = plane.subscribe(() => undefined);
        return () => {
          changeListeners.delete(entry);
          stop();
        };
      },
    };
  },
);

/**
 * Runs `changed` when a list of tasks may read differently because of a
 * change made anywhere, this phone included.
 */
export function onHistoryChange(
  computer: ComputerClient,
  changed: (change: HistoryChange) => void,
): () => void {
  return organizationView(computer).onChange(changed);
}
