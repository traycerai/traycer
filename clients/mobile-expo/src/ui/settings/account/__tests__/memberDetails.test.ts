import { expect, it, vi } from "vitest";
import type { EnvironmentHistoryResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import { detailsTime } from "@/components/settings/details/details-copy";
import { memberNow } from "../memberDetails";

// The screen's native UI and file modules do not load in Node.
vi.mock("react-native", () => ({}));
vi.mock("../../../../native/files", () => ({}));
vi.mock("../../controls", () => ({}));

function statusOnly(
  hosts: readonly (readonly [string, string])[],
): EnvironmentHistoryResponse {
  return {
    readerScope: "status_only",
    entries: [],
    hostStates: hosts.map(([hostId, state]) => ({
      hostId,
      hostName: hostId,
      state,
      reason: null,
      at: null,
      lastReportedAt: null,
    })),
  };
}

it.each<[readonly (readonly [string, string])[], string]>([
  [[["a", "not_used"]], "Not on any host"],
  [
    [
      ["a", "applied"],
      ["a", "applied"],
    ],
    "Applied on 1 host",
  ],
  [
    [
      ["a", "applied"],
      ["b", "applied"],
    ],
    "Applied on 2 hosts",
  ],
  [
    [
      ["a", "applied"],
      ["b", "pending"],
    ],
    "Applying on b…",
  ],
  [
    [
      ["a", "pending"],
      ["b", "failed"],
      ["b", "not_applied"],
      ["c", "failed"],
    ],
    "2 not applied on b",
  ],
])("tells a status-only reader how %j stands", (hosts, words) => {
  expect(memberNow(statusOnly(hosts), "Editor")).toBe(words);
});

function history(
  entries: EnvironmentHistoryResponse["entries"],
): EnvironmentHistoryResponse {
  return { readerScope: "full", entries, hostStates: [] };
}

const change = {
  at: 1_000,
  actor: { label: "Admin", tombstoned: false },
  operation: "update",
  outcome: "ok",
};

it("describes the role from the latest change, whatever the order", () => {
  expect(
    memberNow(history([{ ...change, at: 1, actor: null }, change]), "Editor"),
  ).toBe(`Editor since ${detailsTime(1_000)}, changed by Admin`);
  expect(memberNow(history([{ ...change, actor: null }]), "Editor")).toBe(
    `Editor since ${detailsTime(1_000)}`,
  );
  expect(
    memberNow(
      history([change, { ...change, at: 2_000, operation: "delete" }]),
      "Editor",
    ),
  ).toBe("Removing");
  expect(memberNow(history([]), "Editor")).toBeNull();
});
