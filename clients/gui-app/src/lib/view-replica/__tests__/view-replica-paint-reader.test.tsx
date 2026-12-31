import "fake-indexeddb/auto";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ListTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import {
  ViewReplicaService,
  type ViewReplicaServiceSpec,
} from "@traycer-clients/shared/view-replica/service";
import type { ViewReplicaAddress } from "@traycer-clients/shared/view-replica/identity";
import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query";
import {
  historyReplicaAddress,
  historyReplicaService,
} from "@/lib/view-replica/history-replica";
import {
  useViewReplicaPaintWithGeneration,
  viewReplicaStore,
} from "@/lib/view-replica/view-replica-store";
import {
  ACCOUNT,
  HOST,
  OTHER_ACCOUNT,
  historyPage,
  taskIds,
  taskLight,
} from "@/lib/view-replica/__tests__/replica-fixtures";

function addressFor(accountId: string): ViewReplicaAddress {
  const address = historyReplicaAddress(
    accountId,
    HOST,
    LIST_CLOUD_TASKS_REQUEST,
  );
  if (address === null) throw new Error("Expected a History address");
  return address;
}

/** The History service with its own registrations and the given read-back. */
function service({
  join,
  asJoined,
}: Pick<
  ViewReplicaServiceSpec<ListTasksResponse>,
  "join" | "asJoined"
>): ViewReplicaService<ListTasksResponse> {
  return new ViewReplicaService<ListTasksResponse>({
    service: historyReplicaService.service,
    canonicalVersion: historyReplicaService.canonicalVersion,
    split: (page) => historyReplicaService.split(page),
    join,
    asJoined,
    asCached: (page) => page,
  });
}

function historyService(): ViewReplicaService<ListTasksResponse> {
  return service({
    join: (shell, rows) => historyReplicaService.join(shell, rows),
    asJoined: (page) => page,
  });
}

function write(
  into: ViewReplicaService<ListTasksResponse>,
  accountId: string,
  taskId: string,
  sourceGeneration: number,
): void {
  act(() => {
    viewReplicaStore.write(
      into,
      addressFor(accountId),
      historyPage([taskLight(taskId, null)]),
      { observedAt: sourceGeneration, sourceGeneration },
    );
  });
}

/** The paint of ACCOUNT's History, over a gate that composes a new page each time it is asked. */
function paintOf(from: ViewReplicaService<ListTasksResponse>) {
  const registration = from.registerLocalContribution({
    apply: (page) => ({ ...page }),
  });
  const view = renderHook(() =>
    useViewReplicaPaintWithGeneration(from, addressFor(ACCOUNT)),
  );
  return { registration, paint: () => view.result.current };
}

beforeAll(async () => {
  await viewReplicaStore.warm(ACCOUNT);
});

afterEach(() => {
  cleanup();
});

describe("useViewReplicaPaintWithGeneration", () => {
  it("returns the same paint after a write to another slot", () => {
    const history = historyService();
    write(history, ACCOUNT, "mine", 1);
    const { paint } = paintOf(history);
    const first = paint();
    expect(first).not.toBeNull();
    const before = viewReplicaStore.version();

    write(history, OTHER_ACCOUNT, "theirs", 2);

    expect(viewReplicaStore.version()).toBeGreaterThan(before);
    expect(paint()).toBe(first);
  });

  it("returns the new page after a write to its own slot", () => {
    const history = historyService();
    write(history, ACCOUNT, "mine", 3);
    const { paint } = paintOf(history);
    const first = paint();

    write(history, ACCOUNT, "newer", 3);

    expect(paint()).not.toBe(first);
    const page = paint()?.page;
    expect(page === undefined ? [] : taskIds(page)).toEqual(["newer"]);
  });

  it("asks the gate again when the gate's contribution changes", () => {
    const history = historyService();
    write(history, ACCOUNT, "mine", 5);
    const { paint, registration } = paintOf(history);
    const first = paint();

    act(() => {
      registration.changed();
    });

    expect(paint()).not.toBe(first);
    expect(paint()?.page).not.toBe(first?.page);
  });

  it("returns a newer source generation even where the stored page reads back as the same object", () => {
    const stored = historyPage([taskLight("interned", null)]);
    const interning = service({ join: () => stored, asJoined: () => stored });
    write(interning, ACCOUNT, "interned", 6);
    const { paint } = paintOf(interning);
    const readBack = () =>
      viewReplicaStore.read(interning, addressFor(ACCOUNT))?.page;
    expect(paint()?.sourceGeneration).toBe(6);
    expect(readBack()).toBe(stored);

    write(interning, ACCOUNT, "interned", 7);

    expect(paint()?.sourceGeneration).toBe(7);
    expect(readBack()).toBe(stored);
  });
});
