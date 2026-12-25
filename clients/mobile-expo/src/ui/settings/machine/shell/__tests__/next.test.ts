import { expect, it, vi } from "vitest";
import { itemRow, type ItemAddress } from "../items";
import { hasField, nextAfter, type FieldFacts } from "../next";

vi.mock("@react-navigation/native", () => ({}));
vi.mock("react-native", () => ({ AppState: {} }));
vi.mock("../../../../parts", () => ({}));
vi.mock("../../../cloud", () => ({ cloudCall: vi.fn() }));
vi.mock("../../../frame", () => ({ useSettings: vi.fn() }));
vi.mock("../../fleet", () => ({ fleetOf: vi.fn() }));
vi.mock("../../inventory", () => ({ useFleet: vi.fn() }));

const variable = (key: string, os: ItemAddress["os"]) =>
  itemRow({ kind: "variable", key, os }, { value: "x" }, 1);

const facts: FieldFacts = {
  items: [variable("EVERYWHERE", null), variable("MAC_ONLY", "macos")],
  overrides: [
    {
      hostId: "linux",
      overrideRevision: "1",
      entries: [
        { kind: "host_variable", key: "ITS_OWN", effectiveEnvOs: null },
        { kind: "variable", key: "GONE", effectiveEnvOs: null },
      ],
    },
  ],
  platforms: {
    summaries: [{ hostId: "mac", hostPlatform: "darwin-arm64" }],
    hosts: [
      { hostId: "mac", platform: null },
      { hostId: "linux", platform: "linux-x64" },
    ],
  },
};

it("moves to the host listed after this one, and nowhere from the last", () => {
  const queue = ["a", "b"].map((hostId) => ({ hostId, name: hostId }));
  expect(nextAfter(queue, "a")).toEqual(queue[1]);
  expect(nextAfter(queue, "b")).toBeNull();
  expect(nextAfter(queue, "c")).toBeNull();
});

it.each([
  { host: "linux", kind: "shell", key: "shell", has: true },
  { host: "linux", kind: "variable", key: "EVERYWHERE", has: true },
  { host: "mac", kind: "variable", key: "MAC_ONLY", has: true },
  { host: "linux", kind: "variable", key: "MAC_ONLY", has: false },
  { host: "linux", kind: "host_variable", key: "ITS_OWN", has: true },
  { host: "mac", kind: "host_variable", key: "ITS_OWN", has: false },
  { host: "linux", kind: "variable", key: "GONE", has: false },
] as const)("$kind $key on $host: $has", ({ host, kind, key, has }) => {
  expect(hasField(facts, host, { kind, key })).toBe(has);
});

it("offers no variable before anything has loaded", () => {
  const nothing: FieldFacts = {
    items: null,
    overrides: null,
    platforms: { summaries: null, hosts: null },
  };
  const address = { kind: "variable", key: "EVERYWHERE" } as const;
  expect(hasField(nothing, "mac", address)).toBe(false);
});
