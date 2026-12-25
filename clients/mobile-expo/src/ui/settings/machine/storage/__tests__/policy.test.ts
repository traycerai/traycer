import { expect, it } from "vitest";
import type { ConfigurationItem } from "../../shell/items";
import {
  afterHours,
  snapshotItem,
  snapshotPolicy,
  storageItem,
  storagePolicy,
  windowChoices,
} from "../policy";

const row = (
  address: typeof storageItem | typeof snapshotItem,
  value: ConfigurationItem["value"],
): ConfigurationItem => ({
  ...address,
  value,
  revision: 1,
  updatedAt: 0,
  writtenBy: { source: "live", hostId: null, hostName: null },
});

it("shows what hosts do with no saved policy", () => {
  expect(storagePolicy(null)).toEqual({
    chats: true,
    idleTaskDays: null,
    archivedChatHours: 4,
  });
  expect(snapshotPolicy(null)).toEqual({ quietChatDays: 7 });
});

it("drops the retired artifacts choice, so a save does not write it back", () => {
  const saved = { chats: true, idleTaskDays: 30, archivedChatHours: null };
  const value = { ...saved, artifacts: true };
  expect(storagePolicy(row(storageItem, value))).toEqual(saved);
});

it.each<ConfigurationItem["value"]>([
  { chats: true, idleTaskDays: 1.5, archivedChatHours: 4 },
  { chats: true, idleTaskDays: 30, archivedChatHours: 4, later: 1 },
  "always",
])("shows nothing cleaned up for a policy it can't read", (value) => {
  expect(storagePolicy(row(storageItem, value))).toEqual({
    chats: false,
    idleTaskDays: null,
    archivedChatHours: null,
  });
});

it("reads only the snapshot windows hosts accept", () => {
  const read = (quietChatDays: number) =>
    snapshotPolicy(row(snapshotItem, { quietChatDays })).quietChatDays;
  expect([read(30), read(14)]).toEqual([30, null]);
});

it("offers a saved window that is no preset, in order", () => {
  expect(windowChoices([1, 7, 30], 14)).toEqual([1, 7, 14, 30]);
  expect(windowChoices([1, 7, 30], 7)).toEqual([1, 7, 30]);
  expect([1, 4, 24, 36, 72].map(afterHours)).toEqual([
    "After 1 hour",
    "After 4 hours",
    "After 1 day",
    "After 36 hours",
    "After 3 days",
  ]);
});
