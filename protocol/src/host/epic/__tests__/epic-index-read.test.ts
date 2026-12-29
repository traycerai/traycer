import { describe, expect, it } from "vitest";
import { buildProtocolSurface } from "@traycer/protocol/framework/surface-build";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/index";
import { epicIndexReadAnswersRequest } from "@traycer/protocol/host/epic/index-read";

const entry = hostRpcRegistry["epic.index.read"];
const { requestSchema, responseSchema } = entry[1].versions[0].contract;

function parseReadAnswer(value: unknown) {
  const result = responseSchema.parse(value);
  if ("kind" in result) throw new Error("Expected completed artifact page");
  return result;
}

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
const revision = { published: 1, edits: 2 } as const;
const notice = {
  kind: "artifactsChanged",
  authorityEpoch: "epoch-1",
  hasBinaryPayload: false,
  revision,
  deletedIds: ["a"],
  deletionsOverflowed: false,
} as const;

const answer = {
  authorityEpoch: "epoch-1",
  revision,
  ancestors: [],
  windows: [
    {
      total: 2,
      folderCount: 1,
      rows: [
        { row: "folder", path: "docs", name: "docs", childCount: 1 },
        { row: "artifact", artifact, childCount: 0 },
      ],
      points: [null, null],
    },
  ],
  ids: [
    {
      artifactId: "a",
      result: "live",
      row: { artifact, childCount: 0, parent: null, refs: null },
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
  it("describes both reply branches in the accepted wire surface", () => {
    const method = "epic.index.read";
    const surface = buildProtocolSurface({
      unary: { [method]: entry },
      unaryFloorMethodNames: [],
      stream: {},
    });

    expect(
      surface.optionalUnary[method]?.schemas["1.0"]?.response,
    ).toMatchObject({
      anyOf: [
        {
          type: "object",
          required: expect.arrayContaining([
            "authorityEpoch",
            "revision",
            "windows",
            "ids",
            "ancestors",
            "reveal",
          ]),
          properties: {
            kind: { not: {} },
            windows: {
              type: "array",
              items: { properties: { total: { type: "integer" } } },
            },
          },
        },
        {
          type: "object",
          required: ["kind"],
          properties: { kind: { const: "preparing" } },
          additionalProperties: false,
        },
      ],
    });
  });

  it("matches each response to the requested windows, points, IDs and reveal", () => {
    const asked = requestSchema.parse({
      ...request,
      windows: [
        { ...window, points: [artifactPoint, folderPoint] },
        {
          ...window,
          offset: 1,
          points: [{ row: "artifact", artifactId: "c" }],
        },
      ],
      ids: ["a", "b"],
      reveal: { artifactId: "a", sort },
    });
    const valid = {
      authorityEpoch: "epoch-1",
      revision,
      ancestors: [],
      windows: [
        { total: 10, folderCount: 0, rows: [], points: [7, null] },
        { total: 10, folderCount: 0, rows: [], points: [1] },
      ],
      ids: [
        {
          artifactId: "a",
          result: "live",
          row: { artifact, childCount: 0, parent: null, refs: null },
        },
        {
          artifactId: "b",
          result: "live",
          row: {
            artifact: { ...artifact, id: "b" },
            childCount: 0,
            parent: null,
            refs: null,
          },
        },
      ],
      reveal: {
        artifactId: "a",
        result: "found",
        steps: [{ position: { kind: "root" }, offset: 0, total: 10 }],
      },
    } as const;
    const parsed = parseReadAnswer(valid);
    expect(parsed).toEqual(valid);
    expect(epicIndexReadAnswersRequest(asked, parsed)).toBe(true);
    const invalid = [
      { ...valid, windows: [valid.windows[0]] },
      {
        ...valid,
        windows: [{ ...valid.windows[0], points: [7] }, valid.windows[1]],
      },
      {
        ...valid,
        windows: [valid.windows[0], { ...valid.windows[1], points: [] }],
      },
      { ...valid, ids: [valid.ids[0]] },
      { ...valid, ids: [valid.ids[1], valid.ids[0]] },
      { ...valid, ids: [...valid.ids, { artifactId: "c", result: "unknown" }] },
      { ...valid, reveal: { ...valid.reveal, artifactId: "b" } },
    ];
    for (const candidate of invalid) {
      expect(
        epicIndexReadAnswersRequest(asked, parseReadAnswer(candidate)),
      ).toBe(false);
    }
    const { reveal: _reveal, ...withoutReveal } = asked;
    expect(epicIndexReadAnswersRequest(withoutReveal, parsed)).toBe(false);
  });

  it.each([0, 1] as const)(
    "enforces the requested window limit of %i",
    (limit) => {
      const asked = requestSchema.parse({
        ...request,
        windows: [{ ...window, limit }],
      });
      const replyWithRows = (count: number) =>
        parseReadAnswer({
          ...answer,
          ids: [],
          reveal: null,
          windows: [
            {
              ...answer.windows[0],
              points: [],
              rows: answer.windows[0].rows.slice(0, count),
            },
          ],
        });
      expect(epicIndexReadAnswersRequest(asked, replyWithRows(limit))).toBe(
        true,
      );
      expect(epicIndexReadAnswersRequest(asked, replyWithRows(limit + 1))).toBe(
        false,
      );
    },
  );

  it.each([
    { offset: 1, rowCount: 1, valid: true },
    { offset: 1, rowCount: 2, valid: false },
    { offset: 2, rowCount: 0, valid: true },
    { offset: 3, rowCount: 0, valid: true },
    { offset: 3, rowCount: 1, valid: false },
  ])(
    "checks $rowCount rows at offset $offset against the level total",
    ({ offset, rowCount, valid }) => {
      const asked = requestSchema.parse({
        ...request,
        windows: [{ ...window, offset, limit: 2 }],
      });
      const level = answer.windows[0];
      const reply = parseReadAnswer({
        ...answer,
        ids: [],
        reveal: null,
        windows: [
          { ...level, points: [], rows: level.rows.slice(0, rowCount) },
        ],
      });
      expect(epicIndexReadAnswersRequest(asked, reply)).toBe(valid);
    },
  );

  it("accepts totals-only windows, point probes, IDs and a reveal independently", () => {
    const withPoints = { ...window, points: [artifactPoint, folderPoint] };
    for (const input of [
      request,
      { ...request, windows: [withPoints] },
      { ...request, windows: [] },
      { ...request, windows: [], ids: ["a"] },
      {
        ...request,
        windows: [],
        ids: ["a"],
        reveal: { artifactId: "a", sort },
      },
    ]) {
      expect(requestSchema.parse(input)).toEqual(input);
    }
  });

  it("bounds offsets and row limits", () => {
    expect(
      requestSchema.safeParse({
        ...request,
        windows: [{ ...window, limit: 200 }],
      }).success,
    ).toBe(true);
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
    expect(
      requestSchema.safeParse({ ...request, windows: windowsAt(65).slice(1) })
        .success,
    ).toBe(true);
    expect(
      requestSchema.safeParse({ ...request, windows: windowsAt(66).slice(1) })
        .success,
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
    const probes = Array.from({ length: 64 }, (_, index) => ({
      row: "artifact",
      artifactId: `a${index}`,
    }));
    const two = [
      { ...window, points: probes.slice(0, 32) },
      { ...window, offset: 1, points: probes.slice(32) },
    ];
    expect(requestSchema.safeParse({ ...request, windows: two }).success).toBe(
      true,
    );
    expect(
      requestSchema.safeParse({
        ...request,
        windows: [
          two[0],
          { ...two[1], points: [...probes.slice(32), folderPoint] },
        ],
      }).success,
    ).toBe(false);
    expect(
      requestSchema.safeParse({
        ...request,
        windows: [two[0], { ...two[1], points: [probes[0]] }],
      }).success,
    ).toBe(false);
    expect(
      requestSchema.safeParse({
        ...request,
        windows: [
          { ...window, points: [folderPoint] },
          { ...window, offset: 1, points: [folderPoint] },
        ],
      }).success,
    ).toBe(false);
  });

  it("requires a reveal ID in the requested IDs", () => {
    expect(
      requestSchema.safeParse({
        ...request,
        ids: ["b"],
        reveal: { artifactId: "a", sort },
      }).success,
    ).toBe(false);
  });

  it("checks safe window ends and rejects a malformed window in a mixed request", () => {
    const maxOffset = { ...window, offset: Number.MAX_SAFE_INTEGER };
    expect(
      requestSchema.safeParse({ ...request, windows: [maxOffset] }).success,
    ).toBe(true);
    expect(
      requestSchema.safeParse({
        ...request,
        windows: [{ ...maxOffset, limit: 1 }],
      }).success,
    ).toBe(false);
    expect(
      requestSchema.safeParse({
        ...request,
        windows: [window, { ...window, limit: 201 }],
        ids: ["a"],
      }).success,
    ).toBe(false);
  });

  it("parses preparation as a reply without completed page fields", () => {
    const preparing = { kind: "preparing" };
    expect(responseSchema.parse(preparing)).toEqual(preparing);
    expect(
      responseSchema.safeParse({ ...preparing, windows: [] }).success,
    ).toBe(false);
  });

  it("reserves kind on a completed reply and accepts other future fields", () => {
    expect(
      responseSchema.safeParse({ ...answer, kind: "preparing" }).success,
    ).toBe(false);
    expect(
      responseSchema.safeParse({ ...answer, kind: "future" }).success,
    ).toBe(false);
    expect(
      responseSchema.safeParse({ ...answer, kind: undefined }).success,
    ).toBe(false);
    expect(responseSchema.parse({ ...answer, futureField: true })).toEqual(
      answer,
    );
  });

  it("returns window rows, both missing point kinds, IDs and reveal steps", () => {
    expect(responseSchema.parse(answer)).toEqual(answer);
    for (const result of ["deleted", "unknown"] as const) {
      const artifactId = result === "deleted" ? "b" : "c";
      const variant = { ...answer, reveal: { artifactId, result } };
      expect(responseSchema.parse(variant)).toEqual(variant);
    }
    expect(responseSchema.parse({ ...answer, reveal: null })).toEqual({
      ...answer,
      reveal: null,
    });
  });

  it("uses one effective parent table for rows sharing ancestors", () => {
    const owner = {
      step: "artifact",
      id: "owner",
      kind: "spec",
      title: "Owner",
      folderName: "owner",
      relativePath: null,
    } as const;
    const docs = { step: "folder", path: "docs", name: "docs" } as const;
    const nested = {
      step: "folder",
      path: "docs/nested",
      name: "nested",
    } as const;
    const ancestors = [
      [owner, null],
      [docs, 0],
      [nested, 1],
    ] as const;
    const ids = ["a", "other"].map((id) => ({
      artifactId: id,
      result: "live",
      row: {
        artifact: {
          ...artifact,
          id,
          parentId: owner.id,
          relativePath: "docs/nested/" + id,
        },
        childCount: 0,
        parent: 2,
        refs: null,
      },
    }));
    const asked = requestSchema.parse({
      ...request,
      windows: [],
      ids: ["a", "other"],
    });
    const response = { ...answer, windows: [], reveal: null, ids, ancestors };
    const matches = (value: unknown) =>
      epicIndexReadAnswersRequest(asked, parseReadAnswer(value));
    expect(matches(response)).toBe(true);
    const roots = ids.map((id) => ({
      ...id,
      row: { ...id.row, artifact: { ...id.row.artifact, parentId: null } },
    }));
    expect(
      matches({
        ...response,
        ancestors: [
          [docs, null],
          [nested, 0],
        ],
        ids: roots.map((id) => ({ ...id, row: { ...id.row, parent: 1 } })),
      }),
    ).toBe(true);
    for (const invalid of [
      { ...response, ids: roots },
      { ...response, ancestors: ancestors.slice(0, 2) },
      {
        ...response,
        ancestors: [
          [owner, null],
          [docs, 0],
          [nested, 7],
        ],
      },
      { ...response, ancestors: [...ancestors, [owner, null]] },
      { ...response, ancestors: [...ancestors, [docs, 0]] },
      {
        ...response,
        ancestors: [
          [owner, 1],
          [docs, 0],
          [nested, 1],
        ],
      },
      {
        ...response,
        ancestors: [
          [owner, null],
          [docs, 0],
          [nested, 0],
        ],
      },
    ]) {
      expect(matches(invalid)).toBe(false);
    }
  });

  it("ties each ID answer to its record and rejects duplicate IDs", () => {
    const live = answer.ids[0];
    const deleted = answer.ids[1];
    for (const ids of [
      [{ ...live, artifactId: "other" }],
      [{ ...deleted, artifactId: "other" }],
      [live, live],
    ]) {
      expect(
        responseSchema.safeParse({ ...answer, ids, reveal: null }).success,
      ).toBe(false);
    }
  });

  it("ties reveal outcomes to the matching ID answer", () => {
    for (const reveal of [
      { artifactId: "missing", result: "unknown" },
      { artifactId: "a", result: "deleted" },
      { artifactId: "a", result: "unknown" },
      {
        artifactId: "b",
        result: "found",
        steps: [{ position: { kind: "root" }, offset: 0, total: 1 }],
      },
      { artifactId: "b", result: "unknown" },
      {
        artifactId: "c",
        result: "found",
        steps: [{ position: { kind: "root" }, offset: 0, total: 1 }],
      },
      { artifactId: "c", result: "deleted" },
    ]) {
      expect(responseSchema.safeParse({ ...answer, reveal }).success).toBe(
        false,
      );
    }
  });

  it("requires a reveal path to start at root with each offset inside its level", () => {
    const invalidSteps = [
      [
        {
          position: { kind: "artifact", artifactId: "p" },
          offset: 0,
          total: 1,
        },
      ],
      [{ position: { kind: "root" }, offset: 1, total: 1 }],
      [
        { position: { kind: "root" }, offset: 0, total: 1 },
        {
          position: { kind: "artifact", artifactId: "p" },
          offset: 0,
          total: 0,
        },
      ],
    ];
    for (const steps of invalidSteps) {
      expect(
        responseSchema.safeParse({
          ...answer,
          reveal: { artifactId: "a", result: "found", steps },
        }).success,
      ).toBe(false);
    }
  });

  it("bounds response counts, rows and point offsets, and sends points as offsets only", () => {
    const base = answer.windows[0];
    const valid = { ...answer, windows: [{ ...base, points: [0, null] }] };
    expect(responseSchema.parse(valid)).toEqual(valid);
    for (const invalid of [
      { ...base, folderCount: 3 },
      { ...base, total: 1, folderCount: 1 },
      { ...base, points: [2] },
      { ...base, points: [{ identity: artifactPoint, offset: 0 }] },
    ]) {
      expect(
        responseSchema.safeParse({ ...answer, windows: [invalid] }).success,
      ).toBe(false);
    }
    const points = Array.from({ length: 32 }, () => null);
    const windows = [
      { ...base, points },
      { ...base, points },
    ];
    expect(responseSchema.safeParse({ ...answer, windows }).success).toBe(true);
    expect(
      responseSchema.safeParse({
        ...answer,
        windows: [windows[0], { ...base, points: [...points, null] }],
      }).success,
    ).toBe(false);
  });

  it("accepts a matching non-null content reference and rejects another kind", () => {
    const object = {
      sha256: "a".repeat(64),
      byteLength: 10,
      mediaType: "text/plain",
      status: "published",
    };
    const live = answer.ids[0];
    const withRefs = (refs: object) => ({
      ...answer,
      ids: [{ ...live, row: { ...live.row, refs } }],
      reveal: null,
    });
    const valid = withRefs({ refs: "object", object });
    expect(responseSchema.parse(valid)).toEqual(valid);
    expect(
      responseSchema.safeParse(
        withRefs({ refs: "markdown", head: null, markdownBody: null }),
      ).success,
    ).toBe(false);
  });
});

describe("epic.state.subscribe artifactsChanged", () => {
  it("accepts the notice at 2.1 and keeps state 2.0 frozen", () => {
    const line = hostStreamRpcRegistry["epic.state.subscribe"];
    expect(
      line[2].versions[1].contract.serverFrameSchema.parse(notice),
    ).toEqual(notice);
    expect(
      line[2].versions[1].contract.serverFrameSchema.safeParse({
        ...notice,
        hasBinaryPayload: true,
      }).success,
    ).toBe(false);
    expect(
      line[2].versions[1].contract.serverFrameSchema.parse({
        ...notice,
        rows: [{ row: "artifact", artifact, childCount: 0 }],
      }),
    ).toEqual(notice);
    expect(
      line[2].versions[0].contract.serverFrameSchema.safeParse(notice).success,
    ).toBe(false);
    for (const version of Object.values(line[1].versions)) {
      expect(version.contract.serverFrameSchema.safeParse(notice).success).toBe(
        false,
      );
    }
  });
});

describe("artifact read revisions", () => {
  const stateFrame =
    hostStreamRpcRegistry["epic.state.subscribe"][2].versions[1].contract
      .serverFrameSchema;
  const { revision: _answerRevision, ...answerWithoutRevision } = answer;
  const { revision: _noticeRevision, ...noticeWithoutRevision } = notice;
  const parsers = [
    {
      name: "read response",
      parse: (value: unknown) =>
        responseSchema.safeParse({ ...answer, revision: value }),
      expected: (value: unknown) => ({ ...answer, revision: value }),
      missing: () => responseSchema.safeParse(answerWithoutRevision),
    },
    {
      name: "state notice",
      parse: (value: unknown) =>
        stateFrame.safeParse({ ...notice, revision: value }),
      expected: (value: unknown) => ({ ...notice, revision: value }),
      missing: () => stateFrame.safeParse(noticeWithoutRevision),
    },
  ];

  it.each(parsers)(
    "holds both revision components to nonnegative safe integers in the $name",
    ({ parse, expected, missing }) => {
      for (const value of [
        { published: 0, edits: 0 },
        { published: Number.MAX_SAFE_INTEGER, edits: Number.MAX_SAFE_INTEGER },
        { published: 0, edits: Number.MAX_SAFE_INTEGER },
        { published: Number.MAX_SAFE_INTEGER, edits: 0 },
      ]) {
        expect(parse(value)).toEqual({ success: true, data: expected(value) });
      }
      for (const value of [1, null, {}, { published: 1 }, { edits: 1 }]) {
        expect(parse(value).success).toBe(false);
      }
      expect(missing().success).toBe(false);
      expect(parse({ published: "1", edits: 0 }).success).toBe(false);
      expect(parse({ published: 0, edits: "1" }).success).toBe(false);
      for (const number of [
        -1,
        0.5,
        Number.MAX_SAFE_INTEGER + 1,
        Infinity,
        NaN,
      ]) {
        expect(parse({ published: number, edits: 0 }).success).toBe(false);
        expect(parse({ published: 0, edits: number }).success).toBe(false);
      }
    },
  );
});
