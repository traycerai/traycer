import { afterEach, beforeEach, expect, it } from "vitest";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import {
  keepCallLength,
  reportSavedCalls,
  type SavedCallLength,
} from "@/lib/voice/saved-call-length";

let locks: FakeWebLocks;

async function settle(): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

async function nextStart(): Promise<readonly SavedCallLength[]> {
  const reported: SavedCallLength[] = [];
  reportSavedCalls((saved) => reported.push(saved));
  await settle();
  return reported;
}

beforeEach(() => {
  locks = installFakeWebLocks();
  localStorage.clear();
});
afterEach(() => {
  locks.releaseAll();
  locks.restore();
  localStorage.clear();
});

it("keeps the length of each of two calls that ran at once", async () => {
  const first = keepCallLength("person-a", () => 42);
  const second = keepCallLength("person-a", () => 38);
  await settle();

  expect(second.leave()).toBe(true);
  expect(first.leave()).toBe(true);
  await settle();

  const reported = await nextStart();
  expect(reported.map(({ seconds }) => seconds).sort()).toEqual([38, 42]);
  expect(await nextStart()).toEqual([]);
});

it("reports nothing for a record without a readable date", async () => {
  const call = keepCallLength("person-a", () => 12);
  await settle();
  call.leave();
  await settle();
  const [record] = Object.keys(localStorage);
  localStorage.setItem(
    record,
    JSON.stringify({ seconds: 12, at: 1e100, reporter: "person-a" }),
  );

  expect(await nextStart()).toEqual([]);
  expect(localStorage).toHaveLength(0);
});
