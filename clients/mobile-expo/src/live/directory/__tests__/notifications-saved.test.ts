import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enterAccount, retireAccount } from "../../../ui/auth/account-scope";
import {
  hasSavedNotices,
  saveNotices,
  showSavedNotices,
} from "../notifications/saved";
import { noticeRow, storage } from "./support";

// The stores read `localStorage` as they load.
await vi.hoisted(() => import("./support"));
vi.mock("react-native", async () => (await import("./support")).reactNative);

function restart(): void {
  useCloudNotificationsStore.setState(
    useCloudNotificationsStore.getInitialState(),
    true,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000 });
  storage.clear();
  restart();
});
afterEach(() => vi.useRealTimers());

/** The live feed delivers two rows to `me`, then the app restarts. */
async function received(minor: number): Promise<void> {
  const end = saveNotices("me", () => ({ major: 1, minor }));
  useCloudNotificationsStore.setState({
    accountId: "me",
    paintedFrom: "live",
    copyVersion: 7,
    rows: { a: noticeRow("a", {}), b: noticeRow("b", { updatedAt: 20 }) },
    summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
  });
  await vi.advanceTimersByTimeAsync(2_000);
  end();
  restart();
}

const shown = () =>
  Object.values(useCloudNotificationsStore.getState().rows)
    .map((row) => row?.entryId)
    .sort();

describe("saved notices", () => {
  it("come back after a restart", async () => {
    await received(14);
    expect(hasSavedNotices("me")).toBe(true);
    showSavedNotices("me");
    expect(shown()).toEqual(["a", "b"]);
    expect(useCloudNotificationsStore.getState()).toMatchObject({
      paintedFrom: "replica",
      copyVersion: 7,
    });
  });

  it("never show to another person", async () => {
    await received(14);
    expect(hasSavedNotices("you")).toBe(false);
    showSavedNotices("you");
    expect(shown()).toEqual([]);
  });

  it("are gone after sign-out", async () => {
    enterAccount("me");
    await received(14);
    retireAccount("me");
    expect(hasSavedNotices("me")).toBe(false);
    showSavedNotices("me");
    expect(shown()).toEqual([]);
  });

  it("do not answer for the account's feed when an older one served them", async () => {
    await received(1);
    expect(hasSavedNotices("me")).toBe(false);
  });

  it("are not written from a copy that is not live", async () => {
    saveNotices("me", () => ({ major: 1, minor: 14 }));
    useCloudNotificationsStore.setState({
      accountId: "me",
      paintedFrom: "replica",
      copyVersion: 7,
    });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(storage.size).toBe(0);
  });
});
