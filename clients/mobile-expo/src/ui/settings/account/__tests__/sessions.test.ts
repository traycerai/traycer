import { expect, it, vi } from "vitest";
import type { UserSessionListItem } from "@traycer/protocol/auth/devices-sessions";
import { sortSessions } from "../sessions";

// The screen's native UI modules do not load in Node.
vi.mock("react-native", () => ({}));
vi.mock("../../controls", () => ({}));
vi.mock("../../frame", () => ({}));
vi.mock("../../../appearance", () => ({}));

function session(
  familyId: string,
  current: boolean,
  lastSeenAt: string,
): UserSessionListItem {
  return {
    familyId,
    clientKind: "desktop",
    displayLabel: null,
    platform: null,
    appVersion: null,
    location: null,
    createdAt: lastSeenAt,
    lastSeenAt,
    revoked: false,
    revokedAt: null,
    revokedBy: null,
    current,
  };
}

it("puts this device first, then the most recently seen", () => {
  const sorted = sortSessions([
    session("older", false, "2026-01-01T00:00:00.000Z"),
    session("newest", false, "2026-03-01T00:00:00.000Z"),
    session("this", true, "2025-01-01T00:00:00.000Z"),
    session("newer", false, "2026-02-01T00:00:00.000Z"),
  ]);
  expect(sorted.map((row) => row.familyId)).toEqual([
    "this",
    "newest",
    "newer",
    "older",
  ]);
});
