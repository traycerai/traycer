import "fake-indexeddb/auto";
import { beforeAll, describe, expect, it } from "vitest";
import type {
  ListPinnedTasksResponse,
  ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  notePinnedConfirmedWrite,
  pinnedReplicaAddress,
  pinnedReplicaService,
  rememberPinnedList,
} from "@/lib/view-replica/pinned-replica";
import { viewReplicaStore } from "@/lib/view-replica/view-replica-store";
import {
  ACCOUNT,
  HOST,
  OTHER_ACCOUNT,
  TEAM,
  taskLight,
} from "@/lib/view-replica/__tests__/replica-fixtures";

function pinnedTaskIds(page: ListPinnedTasksResponse): string[] {
  return page.tasks.flatMap((task) => {
    const id = task.epic?.light?.id ?? task.phase?.light?.id;
    return id === undefined ? [] : [id];
  });
}

function pinnedPage(...tasks: ListTaskLight[]): ListPinnedTasksResponse {
  return { version: "7", tasks };
}

function readPinned(
  accountId: string,
  servingTier: string,
): ListPinnedTasksResponse | null {
  return (
    viewReplicaStore.read(
      pinnedReplicaService,
      pinnedReplicaAddress(accountId, servingTier),
    )?.page ?? null
  );
}

beforeAll(async () => {
  await viewReplicaStore.warm(ACCOUNT);
  await viewReplicaStore.warm(OTHER_ACCOUNT);
});

describe("pinned replica", () => {
  it("reads back the saved order and version for the account and serving tier", () => {
    rememberPinnedList({
      accountId: ACCOUNT,
      servingTier: "tier-roundtrip",
      page: pinnedPage(taskLight("second", null), taskLight("first", null)),
      observedAt: 100,
    });

    const page = readPinned(ACCOUNT, "tier-roundtrip");
    expect(page?.version).toBe("7");
    expect(page === null ? null : pinnedTaskIds(page)).toEqual([
      "second",
      "first",
    ]);
  });

  it("misses for another account and for another serving tier", () => {
    rememberPinnedList({
      accountId: ACCOUNT,
      servingTier: "tier-miss",
      page: pinnedPage(taskLight("mine", null)),
      observedAt: 100,
    });

    expect(readPinned(OTHER_ACCOUNT, "tier-miss")).toBeNull();
    expect(readPinned(ACCOUNT, "another-tier")).toBeNull();
  });

  it("drops a team's rows once the account loses that team, keeping the rest in order", () => {
    rememberPinnedList({
      accountId: ACCOUNT,
      servingTier: "tier-withdrawn",
      page: pinnedPage(
        taskLight("mine", null),
        taskLight("teams", TEAM),
        taskLight("also-mine", null),
      ),
      observedAt: 100,
    });

    viewReplicaStore.reconcileMemberships(ACCOUNT, () => false, 200);

    const page = readPinned(ACCOUNT, "tier-withdrawn");
    expect(page === null ? null : pinnedTaskIds(page)).toEqual([
      "mine",
      "also-mine",
    ]);
  });

  it("writes nothing without a serving tier or an account", () => {
    rememberPinnedList({
      accountId: ACCOUNT,
      servingTier: null,
      page: pinnedPage(taskLight("lost", null)),
      observedAt: 100,
    });
    rememberPinnedList({
      accountId: "",
      servingTier: HOST,
      page: pinnedPage(taskLight("lost", null)),
      observedAt: 100,
    });

    expect(readPinned(ACCOUNT, HOST)).toBeNull();
    expect(readPinned("", HOST)).toBeNull();
  });

  it("hides older saved copies after notePinnedConfirmedWrite and allows newer ones to hit", async () => {
    const confirmedAccount = "user-confirmed-write";
    await viewReplicaStore.warm(confirmedAccount);
    const now = Date.now();
    rememberPinnedList({
      accountId: confirmedAccount,
      servingTier: "tier-confirmed",
      page: pinnedPage(taskLight("before-write", null)),
      observedAt: now - 10_000,
    });
    expect(readPinned(confirmedAccount, "tier-confirmed")).not.toBeNull();

    notePinnedConfirmedWrite(confirmedAccount);
    expect(readPinned(confirmedAccount, "tier-confirmed")).toBeNull();

    rememberPinnedList({
      accountId: confirmedAccount,
      servingTier: "tier-confirmed",
      page: pinnedPage(taskLight("after-write", null)),
      observedAt: Date.now() + 10_000,
    });
    const refreshed = readPinned(confirmedAccount, "tier-confirmed");
    expect(refreshed === null ? null : pinnedTaskIds(refreshed)).toEqual([
      "after-write",
    ]);
  });
});
