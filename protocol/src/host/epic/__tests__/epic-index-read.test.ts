import { describe, expect, it } from "vitest";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/index";

const entry = hostRpcRegistry["epic.index.read"];
const { requestSchema, responseSchema } = entry[1].versions[0].contract;
const sort = { field: "updated", direction: "desc" } as const;
const window = {
  position: { kind: "root" },
  sort,
  offset: 0,
  limit: 0,
} as const;
const request = {
  epicId: "e",
  authorityEpoch: "epoch-1",
  windows: [window],
  ids: [],
} as const;
const artifact = {
  kind: "file",
  id: "a",
  title: "A",
  parentId: null,
  folderName: "a",
  layout: "file",
  relativePath: null,
  createdAt: 1,
  updatedAt: 2,
  createdManually: false,
} as const;
const marker = {
  kind: "file",
  id: "b",
  title: "B",
  parentId: null,
  folderName: "b",
  createdAt: 1,
  createdManually: false,
  deletedAt: 3,
} as const;
const artifactPoint = { row: "artifact", artifactId: "a" } as const;
const folderPoint = { row: "folder", path: "docs" } as const;

function windowsAt(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    ...window,
    position:
      index === 0
        ? { kind: "root" }
        : { kind: "artifact", artifactId: `a${index}` },
  }));
}

describe("epic.index.read@1.0", () => {
  it("registers the unary method at 1.0", () => {
    expect(entry[1].latestMinor).toBe(0);
    expect(entry.degrade).toEqual({ kind: "unsupported" });
  });

  it("accepts totals-only windows, point probes, IDs and a reveal independently", () => {
    const withPoints = { ...window, points: [artifactPoint, folderPoint] };
    for (const input of [
      request,
      { ...request, windows: [withPoints] },
      { ...request, windows: [] },
      { ...request, windows: [], ids: ["a"] },
      { ...request, windows: [], reveal: { artifactId: "a", sort } },
    ]) {
      expect(requestSchema.parse(input)).toEqual(input);
    }
  });

  it("bounds offsets and row limits, including a zero limit", () => {
    for (const limit of [0, 200]) {
      expect(
        requestSchema.safeParse({ ...request, windows: [{ ...window, limit }] })
          .success,
      ).toBe(true);
    }
    for (const invalid of [
      { limit: -1 },
      { limit: 201 },
      { limit: 1.5 },
      { offset: -1 },
      { offset: 0.5 },
    ]) {
      expect(
        requestSchema.safeParse({
          ...request,
          windows: [{ ...window, ...invalid }],
        }).success,
      ).toBe(false);
    }
  });

  it("bounds distinct level keys, windows, and windows per key", () => {
    expect(
      requestSchema.safeParse({ ...request, windows: windowsAt(65) }).success,
    ).toBe(true);
    expect(
      requestSchema.safeParse({ ...request, windows: windowsAt(66) }).success,
    ).toBe(false);
    const full = windowsAt(32).flatMap((item) =>
      Array.from({ length: 4 }, (_, offset) => ({ ...item, offset })),
    );
    expect(requestSchema.safeParse({ ...request, windows: full }).success).toBe(
      true,
    );
    expect(
      requestSchema.safeParse({
        ...request,
        windows: [...full, windowsAt(33)[32]],
      }).success,
    ).toBe(false);
    expect(
      requestSchema.safeParse({
        ...request,
        windows: Array.from({ length: 5 }, (_, offset) => ({
          ...window,
          offset,
        })),
      }).success,
    ).toBe(false);
  });

  it("bounds unique IDs and aggregate point probes across windows", () => {
    const ids = Array.from({ length: 1024 }, (_, index) => `a${index}`);
    expect(
      requestSchema.safeParse({ ...request, windows: [], ids }).success,
    ).toBe(true);
    expect(
      requestSchema.safeParse({
        ...request,
        windows: [],
        ids: [...ids, "extra"],
      }).success,
    ).toBe(false);
    expect(
      requestSchema.safeParse({ ...request, windows: [], ids: ["a", "a"] })
        .success,
    ).toBe(false);
    const probes = Array.from({ length: 32 }, (_, index) => ({
      row: "artifact",
      artifactId: `a${index}`,
    }));
    const two = [
      { ...window, points: probes },
      { ...window, offset: 1, points: probes },
    ];
    expect(requestSchema.safeParse({ ...request, windows: two }).success).toBe(
      true,
    );
    expect(
      requestSchema.safeParse({
        ...request,
        windows: [two[0], { ...two[1], points: [...probes, folderPoint] }],
      }).success,
    ).toBe(false);
  });

  it("returns window rows, both missing point kinds, IDs and reveal steps", () => {
    const answer = {
      authorityEpoch: "epoch-1",
      revision: 1,
      windows: [
        {
          total: 2,
          folderCount: 1,
          rows: [
            { row: "folder", path: "docs", name: "docs", childCount: 1 },
            { row: "artifact", artifact, childCount: 0 },
          ],
          points: [
            { identity: artifactPoint, offset: null },
            { identity: folderPoint, offset: null },
          ],
        },
      ],
      ids: [
        {
          artifactId: "a",
          result: "live",
          row: { artifact, childCount: 0, ancestors: [], refs: null },
        },
        { artifactId: "b", result: "deleted", marker },
        { artifactId: "c", result: "unknown" },
      ],
      reveal: {
        artifactId: "a",
        result: "found",
        steps: [{ position: { kind: "root" }, offset: 1, total: 2 }],
      },
    } as const;
    expect(responseSchema.parse(answer)).toEqual(answer);
    for (const result of ["deleted", "unknown"] as const) {
      const variant = { ...answer, reveal: { artifactId: "a", result } };
      expect(responseSchema.parse(variant)).toEqual(variant);
    }
    expect(responseSchema.parse({ ...answer, reveal: null })).toEqual({
      ...answer,
      reveal: null,
    });
  });
});

describe("epic.state.subscribe artifactsChanged", () => {
  it("accepts the text notice at 2.0 and rejects it on every 1.x minor", () => {
    const notice = {
      kind: "artifactsChanged",
      authorityEpoch: "epoch-1",
      hasBinaryPayload: false,
      revision: 1,
      deletedIds: ["a"],
      deletionsOverflowed: false,
    } as const;
    const line = hostStreamRpcRegistry["epic.state.subscribe"];
    expect(
      line[2].versions[0].contract.serverFrameSchema.parse(notice),
    ).toEqual(notice);
    for (const version of Object.values(line[1].versions)) {
      expect(version.contract.serverFrameSchema.safeParse(notice).success).toBe(
        false,
      );
    }
  });
});
