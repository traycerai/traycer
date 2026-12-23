import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useHostMentionEntries } from "@/hooks/composer/use-host-mention-entries";
import type { MentionFlowStep } from "@/lib/composer/mentions";

const hosts = [
  { hostId: "offline-42", label: "Studio Laptop" },
  { hostId: "other-1", label: "Office" },
];
const empty = { entries: [], matchedCount: 0, candidates: [] };
const root: MentionFlowStep = { kind: "root" };
const submenu: MentionFlowStep = {
  kind: "provider",
  providerId: "hosts",
  stepId: "root",
  workspacePath: null,
};
afterEach(cleanup);

describe("host mention entries", () => {
  it("shows all matching hosts at the root and filters by id", () => {
    const { result, rerender } = renderHook(
      ({ query }) =>
        useHostMentionEntries(root, query, empty, { hosts, answered: true }),
      { initialProps: { query: "off" } },
    );
    expect(result.current.entries.map((entry) => entry.id)).toEqual([
      "host:other-1",
      "host:offline-42",
    ]);
    rerender({ query: "OFFLINE-42" });
    expect(result.current.entries.map((entry) => entry.id)).toEqual([
      "host:offline-42",
    ]);
    rerender({ query: "unrelated" });
    expect(result.current.entries).toEqual([]);
  });

  it("filters hosts in the submenu and retains the canonical id", () => {
    const { result, rerender } = renderHook(
      ({ query }) =>
        useHostMentionEntries(submenu, query, empty, { hosts, answered: true }),
      { initialProps: { query: "" } },
    );
    expect(result.current.entries.map((entry) => entry.id)).toEqual([
      "host:offline-42",
      "host:other-1",
    ]);
    rerender({ query: "OFFLINE-42" });
    expect(result.current.entries.map((entry) => entry.id)).toEqual([
      "host:offline-42",
    ]);
    expect(result.current.entries[0]?.action).toMatchObject({
      kind: "complete",
      mention: { contextType: "host", hostId: "offline-42" },
    });
  });
  it.each([
    ["at the root", root],
    ["in Hosts", submenu],
  ])(
    "finds a computer by the part of its name it does not show, %s",
    (_where, step) => {
      const name = "atlas.research.example.org";
      const { result } = renderHook(() =>
        useHostMentionEntries(step, "research", empty, {
          hosts: [...hosts, { hostId: "atlas-1", label: name }],
          answered: true,
        }),
      );
      expect(result.current.entries).toHaveLength(1);
      expect(result.current.entries[0]).toMatchObject({
        label: "atlas",
        action: { mention: { hostId: "atlas-1", label: name } },
      });
    },
  );

  it("ranks submenu matches by host name and durable id", () => {
    const rankedHosts = [
      { hostId: "machine-long-42", label: "Development Laptop" },
      { hostId: "machine-42", label: "Laptop" },
    ];
    const { result, rerender } = renderHook(
      ({ query }) =>
        useHostMentionEntries(submenu, query, empty, {
          hosts: rankedHosts,
          answered: true,
        }),
      { initialProps: { query: "Laptop" } },
    );
    expect(result.current.entries.map((entry) => entry.id)).toEqual([
      "host:machine-42",
      "host:machine-long-42",
    ]);
    rerender({ query: "machine-42" });
    expect(result.current.entries.map((entry) => entry.id)).toEqual([
      "host:machine-42",
      "host:machine-long-42",
    ]);
  });
});
