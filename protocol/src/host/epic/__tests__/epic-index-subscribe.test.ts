import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import {
  EPIC_INDEX_MAX_LEVELS,
  EPIC_INDEX_MAX_PIN_ANSWERS_PER_FRAME,
  EPIC_INDEX_MAX_ROWS_PER_RANGE,
  EPIC_INDEX_MAX_READ_MARKS,
  type EpicIndexArtifact,
  type EpicIndexContent,
  type EpicIndexPinGrade,
} from "@traycer/protocol/host/epic/index-subscribe";

const line = hostStreamRpcRegistry["epic.index.subscribe"][1].versions[0];
const serverFrame = line.contract.serverFrameSchema;
const clientFrame = line.contract.clientFrameSchema;
const openRequest = line.contract.openRequestSchema;

const text = { hasBinaryPayload: false, authorityEpoch: "epoch-1" } as const;
const clientText = { hasBinaryPayload: false } as const;

const objectRef = {
  sha256: "a".repeat(64),
  byteLength: 10,
  mediaType: "text/plain",
  status: "published",
} as const;

const htmlHead = {
  files: { "index.html": { ...objectRef, mediaType: "text/html" } },
  capturedAt: 1,
} as const;

const markdownHead = {
  files: {
    "revision.json": {
      ...objectRef,
      mediaType: "application/json",
      seq: 1,
      scalars: { kind: "spec", title: "T" },
    },
  },
  capturedAt: 1,
} as const;

function artifact(
  kind: "file" | "html" | "spec",
  id: string,
): EpicIndexArtifact {
  return {
    kind,
    id,
    title: "T",
    parentId: null,
    folderName: "t",
    layout: "folder",
    relativePath: null,
    createdAt: 1,
    updatedAt: 2,
    createdManually: false,
  };
}

function pinnedRow(kind: "file" | "html" | "spec", id: string) {
  return {
    artifact: artifact(kind, id),
    childCount: 0,
    unread: "none",
    activity: null,
    ancestors: [],
  } as const;
}

function liveEntry(
  kind: "file" | "html" | "spec",
  id: string,
  grade: EpicIndexPinGrade,
  content: EpicIndexContent | undefined,
) {
  const answer =
    content === undefined
      ? { state: "live", row: pinnedRow(kind, id) }
      : { state: "live", row: pinnedRow(kind, id), content };
  return { artifactId: id, grade, answer };
}

function pinsFrame(entries: readonly object[]) {
  return { kind: "pins", ...text, generation: 1, answers: entries };
}

const confirmedObject = {
  coverage: "confirmed",
  refs: { refs: "object", object: objectRef },
} as const;

describe("epic.index.subscribe@1.0 pins", () => {
  it("carries content on a live answer exactly when the pin is at the content grade", () => {
    const accepted = [
      liveEntry("file", "a", "content", confirmedObject),
      liveEntry("file", "a", "row", undefined),
    ];
    for (const entry of accepted) {
      expect(serverFrame.safeParse(pinsFrame([entry])).success).toBe(true);
    }
    const rejected = [
      liveEntry("file", "a", "row", confirmedObject),
      liveEntry("file", "a", "content", undefined),
    ];
    for (const entry of rejected) {
      expect(serverFrame.safeParse(pinsFrame([entry])).success).toBe(false);
    }
  });

  it("treats unavailable content as present at the content grade and as a mismatch at the row grade", () => {
    const unavailable = { coverage: "unavailable" } as const;
    expect(
      serverFrame.safeParse(
        pinsFrame([liveEntry("file", "a", "content", unavailable)]),
      ).success,
    ).toBe(true);
    expect(
      serverFrame.safeParse(
        pinsFrame([liveEntry("file", "a", "row", unavailable)]),
      ).success,
    ).toBe(false);
  });

  it("accepts deleted and unknownId answers at either grade", () => {
    const marker = {
      kind: "file",
      id: "a",
      title: "T",
      parentId: null,
      folderName: "t",
      createdAt: 1,
      createdManually: false,
      deletedAt: 3,
    } as const;
    for (const grade of ["row", "content"] as const) {
      const entries = [
        { artifactId: "a", grade, answer: { state: "deleted", marker } },
        { artifactId: "a", grade, answer: { state: "unknownId" } },
      ];
      expect(serverFrame.safeParse(pinsFrame(entries)).success).toBe(true);
    }
  });

  it("accepts a deleted ticket marker whose folder name, creation time and assignee are unknown", () => {
    const marker = {
      kind: "ticket",
      id: "a",
      title: "T",
      parentId: null,
      folderName: null,
      createdAt: null,
      createdManually: false,
      deletedAt: 3,
      status: 0,
      assignee: null,
    } as const;
    const entry = {
      artifactId: "a",
      grade: "row",
      answer: { state: "deleted", marker },
    };
    expect(serverFrame.safeParse(pinsFrame([entry])).success).toBe(true);
  });

  it("rejects an answer carrying another artifact than its entry", () => {
    const entry = liveEntry("file", "b", "content", confirmedObject);
    expect(
      serverFrame.safeParse(pinsFrame([{ ...entry, artifactId: "a" }])).success,
    ).toBe(false);
  });

  it("requires content references of the kind the artifact has", () => {
    const head = {
      coverage: "confirmed",
      refs: { refs: "head", head: htmlHead },
    } as const;
    const markdown = {
      coverage: "confirmed",
      refs: { refs: "markdown", head: markdownHead, markdownBody: null },
    } as const;
    const accepted = [
      liveEntry("file", "a", "content", confirmedObject),
      liveEntry("html", "a", "content", head),
      liveEntry("spec", "a", "content", markdown),
    ];
    for (const entry of accepted) {
      expect(serverFrame.safeParse(pinsFrame([entry])).success).toBe(true);
    }
    const rejected = [
      liveEntry("file", "a", "content", head),
      liveEntry("html", "a", "content", markdown),
      liveEntry("spec", "a", "content", confirmedObject),
    ];
    for (const entry of rejected) {
      expect(serverFrame.safeParse(pinsFrame([entry])).success).toBe(false);
    }
  });

  it("holds a pins frame to the per-frame answer cap", () => {
    const entry = liveEntry("file", "a", "row", undefined);
    const full = Array.from(
      { length: EPIC_INDEX_MAX_PIN_ANSWERS_PER_FRAME },
      () => entry,
    );
    expect(serverFrame.safeParse(pinsFrame(full)).success).toBe(true);
    expect(serverFrame.safeParse(pinsFrame([...full, entry])).success).toBe(
      false,
    );
    expect(serverFrame.safeParse(pinsFrame([])).success).toBe(false);
  });

  it("makes the client pin frame name a grade per id and each id once", () => {
    const pin = { kind: "pin", ...clientText, generation: 1 } as const;
    expect(
      clientFrame.safeParse({
        ...pin,
        pins: [
          { artifactId: "a", grade: "row" },
          { artifactId: "b", grade: "content" },
        ],
      }).success,
    ).toBe(true);
    expect(
      clientFrame.safeParse({ ...pin, pins: [{ artifactId: "a" }] }).success,
    ).toBe(false);
    expect(
      clientFrame.safeParse({
        ...pin,
        pins: [
          { artifactId: "a", grade: "row" },
          { artifactId: "a", grade: "content" },
        ],
      }).success,
    ).toBe(false);
  });
});

function artifactRow(activity: string | null) {
  return {
    row: "artifact",
    artifact: artifact("file", "a"),
    childCount: 0,
    unread: "none",
    activity,
  } as const;
}

function rangeFrame(overrides: object) {
  return {
    kind: "range",
    ...text,
    generation: 1,
    levelId: "l",
    revision: "r",
    total: 2,
    start: 0,
    rows: [artifactRow(null), artifactRow(null)],
    ...overrides,
  };
}

describe("epic.index.subscribe@1.0 local content", () => {
  const unknownObject = { ...objectRef, status: "unknown" } as const;
  const localFile = {
    coverage: "local",
    refs: { refs: "object", object: unknownObject },
  } as const;

  it("accepts local content of the kind the artifact has, and refuses another kind", () => {
    const localHead = {
      coverage: "local",
      refs: { refs: "head", head: htmlHead },
    } as const;
    const localMarkdown = {
      coverage: "local",
      refs: { refs: "markdown", head: markdownHead, markdownBody: null },
    } as const;
    const accepted = [
      liveEntry("file", "a", "content", localFile),
      liveEntry("html", "a", "content", localHead),
      liveEntry("spec", "a", "content", localMarkdown),
    ];
    for (const entry of accepted) {
      expect(serverFrame.safeParse(pinsFrame([entry])).success).toBe(true);
    }
    const rejected = [
      liveEntry("html", "a", "content", localFile),
      liveEntry("file", "a", "content", localHead),
      liveEntry("spec", "a", "content", localFile),
      liveEntry("file", "a", "row", localFile),
    ];
    for (const entry of rejected) {
      expect(serverFrame.safeParse(pinsFrame([entry])).success).toBe(false);
    }
  });

  it("lets a local object have an unknown status and a local head have no capture time, and a confirmed one neither", () => {
    const headWithoutTime = {
      files: { "index.html": { ...unknownObject, mediaType: "text/html" } },
      capturedAt: null,
    } as const;
    const local = {
      coverage: "local",
      refs: { refs: "head", head: headWithoutTime },
    } as const;
    expect(
      serverFrame.safeParse(
        pinsFrame([liveEntry("html", "a", "content", local)]),
      ).success,
    ).toBe(true);
    const confirmedUnknown = {
      coverage: "confirmed",
      refs: { refs: "object", object: unknownObject },
    } as const;
    const confirmedNoTime = {
      coverage: "confirmed",
      refs: { refs: "head", head: { ...htmlHead, capturedAt: null } },
    } as const;
    // Built by hand: the typed helper admits only content the contract does.
    const invalidEntry = (kind: "file" | "html", content: object) => ({
      artifactId: "a",
      grade: "content",
      answer: { state: "live", row: pinnedRow(kind, "a"), content },
    });
    expect(
      serverFrame.safeParse(pinsFrame([invalidEntry("file", confirmedUnknown)]))
        .success,
    ).toBe(false);
    expect(
      serverFrame.safeParse(pinsFrame([invalidEntry("html", confirmedNoTime)]))
        .success,
    ).toBe(false);
  });

  it("refuses a local head holding an own __proto__ file", () => {
    const files = JSON.parse(
      JSON.stringify({ "index.html": htmlHead.files["index.html"] }),
    ) as Record<string, unknown>;
    Object.defineProperty(files, "__proto__", {
      value: htmlHead.files["index.html"],
      enumerable: true,
    });
    const local = {
      coverage: "local",
      refs: { refs: "head", head: { files, capturedAt: null } },
    };
    expect(
      serverFrame.safeParse(
        pinsFrame([
          {
            artifactId: "a",
            grade: "content",
            answer: {
              state: "live",
              row: pinnedRow("html", "a"),
              content: local,
            },
          },
        ]),
      ).success,
    ).toBe(false);
  });
});

describe("epic.index.subscribe@1.0 activity", () => {
  it("encodes activity as a decimal string without leading zeros, up to 40 digits", () => {
    const accepted = ["0", "7", "10", "9".repeat(40)];
    for (const activity of accepted) {
      expect(
        serverFrame.safeParse(rangeFrame({ rows: [artifactRow(activity)] }))
          .success,
      ).toBe(true);
    }
    const rejected = ["", "007", "-1", "1.5", "1e3", "9".repeat(41)];
    for (const activity of rejected) {
      expect(
        serverFrame.safeParse(rangeFrame({ rows: [artifactRow(activity)] }))
          .success,
      ).toBe(false);
    }
    expect(
      serverFrame.safeParse(
        rangeFrame({ rows: [{ ...artifactRow(null), activity: 5 }] }),
      ).success,
    ).toBe(false);
  });
});

describe("epic.index.subscribe@1.0 server frames", () => {
  it("lets a range hold no row past the level's total", () => {
    expect(serverFrame.safeParse(rangeFrame({})).success).toBe(true);
    expect(serverFrame.safeParse(rangeFrame({ total: 1 })).success).toBe(false);
    expect(
      serverFrame.safeParse(rangeFrame({ total: 3, start: 1 })).success,
    ).toBe(true);
    expect(
      serverFrame.safeParse(rangeFrame({ total: 2, start: 1 })).success,
    ).toBe(false);
  });

  it("states a folder row's name as the last segment of its path", () => {
    const folder = {
      row: "folder",
      path: "research/notes",
      name: "notes",
      childCount: 1,
      unread: "none",
    } as const;
    expect(
      serverFrame.safeParse(rangeFrame({ total: 1, rows: [folder] })).success,
    ).toBe(true);
    expect(
      serverFrame.safeParse(
        rangeFrame({ total: 1, rows: [{ ...folder, name: "research" }] }),
      ).success,
    ).toBe(false);
  });

  it("states an ancestor folder step's name as the last segment of its path", () => {
    const row = {
      ...pinnedRow("file", "a"),
      ancestors: [{ step: "folder", path: "research/notes", name: "research" }],
    };
    const entry = {
      artifactId: "a",
      grade: "row",
      answer: { state: "live", row },
    };
    expect(serverFrame.safeParse(pinsFrame([entry])).success).toBe(false);
    const fixed = {
      ...row,
      ancestors: [{ step: "folder", path: "research/notes", name: "notes" }],
    };
    expect(
      serverFrame.safeParse(
        pinsFrame([{ ...entry, answer: { state: "live", row: fixed } }]),
      ).success,
    ).toBe(true);
  });

  it("answers a locate as found, filteredOut, deleted or unknownId, and no other result", () => {
    const located = (answer: object) => ({
      kind: "located",
      ...text,
      requestId: "q",
      answer,
    });
    const step = {
      position: { kind: "root" },
      offset: 0,
      total: 1,
      revision: "r",
    };
    const accepted = [
      { result: "found", steps: [step] },
      { result: "filteredOut" },
      { result: "deleted" },
      { result: "unknownId" },
    ];
    for (const answer of accepted) {
      expect(serverFrame.safeParse(located(answer)).success).toBe(true);
    }
    expect(
      serverFrame.safeParse(located({ result: "unreachable" })).success,
    ).toBe(false);
  });

  it("keeps a located step's offset inside its level", () => {
    const step = {
      position: { kind: "root" },
      offset: 1,
      total: 2,
      revision: "r",
    } as const;
    const located = (s: object) => ({
      kind: "located",
      ...text,
      requestId: "q",
      answer: { result: "found", steps: [s] },
    });
    expect(serverFrame.safeParse(located(step)).success).toBe(true);
    expect(serverFrame.safeParse(located({ ...step, offset: 2 })).success).toBe(
      false,
    );
  });
});

const level = {
  levelId: "l",
  key: {
    position: { kind: "root" },
    sort: { field: "updated", direction: "desc" },
    filter: { statuses: [], kinds: [], read: "all" },
  },
  ranges: [{ start: 0, count: 10, heldRevision: null }],
} as const;

function watchFrame(levels: readonly object[]) {
  return { kind: "watch", ...clientText, generation: 1, levels };
}

describe("epic.index.subscribe@1.0 client frames", () => {
  it("keeps a level's ranges ascending and disjoint", () => {
    const withRanges = (ranges: readonly object[]) =>
      clientFrame.safeParse(watchFrame([{ ...level, ranges }])).success;
    expect(
      withRanges([
        { start: 0, count: 10, heldRevision: null },
        { start: 10, count: 5, heldRevision: "r" },
      ]),
    ).toBe(true);
    expect(
      withRanges([
        { start: 0, count: 10, heldRevision: null },
        { start: 9, count: 5, heldRevision: null },
      ]),
    ).toBe(false);
    expect(
      withRanges([
        { start: 10, count: 5, heldRevision: null },
        { start: 0, count: 5, heldRevision: null },
      ]),
    ).toBe(false);
  });

  it("names each level id once in a watch", () => {
    expect(clientFrame.safeParse(watchFrame([level, level])).success).toBe(
      false,
    );
    expect(
      clientFrame.safeParse(watchFrame([level, { ...level, levelId: "m" }]))
        .success,
    ).toBe(true);
  });

  it("sends status and kind filter sets strictly ascending", () => {
    const withFilter = (filter: object) =>
      clientFrame.safeParse(
        watchFrame([{ ...level, key: { ...level.key, filter } }]),
      ).success;
    const base = { statuses: [], kinds: [], read: "all" } as const;
    expect(
      withFilter({ ...base, statuses: [0, 2], kinds: ["html", "spec"] }),
    ).toBe(true);
    expect(withFilter({ ...base, statuses: [2, 0] })).toBe(false);
    expect(withFilter({ ...base, statuses: [1, 1] })).toBe(false);
    expect(withFilter({ ...base, kinds: ["spec", "html"] })).toBe(false);
  });
});

describe("epic.index.subscribe@1.0 read marks", () => {
  const marks = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      artifactId: `a${index}`,
      activity: "1",
    }));

  it("caps the marks an open request carries", () => {
    const open = (count: number) =>
      openRequest.safeParse({
        epicId: "e",
        readMarks: { history: "h", watermark: "0", marks: marks(count) },
      }).success;
    expect(open(EPIC_INDEX_MAX_READ_MARKS)).toBe(true);
    expect(open(EPIC_INDEX_MAX_READ_MARKS + 1)).toBe(false);
  });

  it("requires readMarks on open and lets it be null", () => {
    expect(
      openRequest.safeParse({ epicId: "e", readMarks: null }).success,
    ).toBe(true);
    expect(openRequest.safeParse({ epicId: "e" }).success).toBe(false);
  });
});

describe("epic.index.subscribe@1.0 refusals", () => {
  const refused = (refusal: object, reason: object) => ({
    kind: "refused",
    ...text,
    refusal,
    reason,
  });
  const budget = { reason: "budget", budget: "rowsPerRange" } as const;

  it("names each target with a reason it can have, and keeps the budget it refused", () => {
    const pairs = [
      [
        { target: "coverage", frame: "watch", generation: 3 },
        { reason: "budget", budget: "rowsPerRange" },
      ],
      [
        { target: "coverage", frame: "pin", generation: 3 },
        { reason: "budget", budget: "pins" },
      ],
      [
        { target: "coverage", frame: "unwatch", generation: 3 },
        { reason: "generationNotIncreasing" },
      ],
      [
        { target: "coverage", frame: "unpin", generation: 3 },
        { reason: "generationNotIncreasing" },
      ],
      [
        { target: "level", levelId: "l", generation: 3 },
        { reason: "readStateUnavailable" },
      ],
      [
        { target: "locate", requestId: "q" },
        { reason: "readStateUnavailable" },
      ],
      [{ target: "markRead", artifactId: "a" }, { reason: "historyMismatch" }],
    ] as const;
    for (const [refusal, reason] of pairs) {
      const parsed = serverFrame.safeParse(refused(refusal, reason));
      expect(parsed.success).toBe(true);
      expect(parsed.data).toEqual(refused(refusal, reason));
    }
  });

  it("has no refusal target for a mark-all, which is answered by its own frame", () => {
    expect(
      serverFrame.safeParse(
        refused({ target: "markAllRead" }, { reason: "readStateUnavailable" }),
      ).success,
    ).toBe(false);
  });

  it("rejects a reason its target cannot have", () => {
    const pin = { target: "coverage", frame: "pin", generation: 3 } as const;
    const unpin = {
      target: "coverage",
      frame: "unpin",
      generation: 3,
    } as const;
    const rejected = [
      [pin, { reason: "budget", budget: "rowsPerRange" }],
      [unpin, { reason: "budget", budget: "pins" }],
      [{ target: "locate", requestId: "q" }, budget],
      [
        { target: "markRead", artifactId: "a" },
        { reason: "generationNotIncreasing" },
      ],
    ] as const;
    for (const [refusal, reason] of rejected) {
      expect(serverFrame.safeParse(refused(refusal, reason)).success).toBe(
        false,
      );
    }
  });

  it("states the generation inside the coverage and level targets only", () => {
    const withGeneration = {
      ...refused({ target: "coverage", frame: "watch" }, budget),
      generation: 3,
    };
    expect(serverFrame.safeParse(withGeneration).success).toBe(false);
    expect(
      serverFrame.safeParse(refused({ target: "level", levelId: "l" }, budget))
        .success,
    ).toBe(false);
  });
});

describe("epic.index.subscribe@1.0 frame sizes", () => {
  it("holds a range to the per-range row cap", () => {
    const rows = (count: number) =>
      Array.from({ length: count }, () => artifactRow(null));
    const total = EPIC_INDEX_MAX_ROWS_PER_RANGE + 1;
    expect(
      serverFrame.safeParse(
        rangeFrame({ total, rows: rows(EPIC_INDEX_MAX_ROWS_PER_RANGE) }),
      ).success,
    ).toBe(true);
    expect(
      serverFrame.safeParse(rangeFrame({ total, rows: rows(total) })).success,
    ).toBe(false);
  });

  it("holds levelsChanged to the level cap", () => {
    const levels = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        levelId: `l${index}`,
        revision: "r",
        total: 1,
      }));
    const frame = (count: number) =>
      serverFrame.safeParse({
        kind: "levelsChanged",
        ...text,
        generation: 1,
        levels: levels(count),
      }).success;
    expect(frame(EPIC_INDEX_MAX_LEVELS)).toBe(true);
    expect(frame(EPIC_INDEX_MAX_LEVELS + 1)).toBe(false);
  });
});

describe("epic.index.subscribe@1.0 read marks on the wire", () => {
  it("sends markRead with its history, artifact and activity", () => {
    const frame = {
      kind: "markRead",
      ...clientText,
      history: "h",
      artifactId: "a",
      activity: "12",
    } as const;
    expect(clientFrame.safeParse(frame).success).toBe(true);
    const { history: _history, ...withoutHistory } = frame;
    expect(clientFrame.safeParse(withoutHistory).success).toBe(false);
  });

  it("sends markAllRead with its history and a request id of 1 to 64 characters", () => {
    const frame = {
      kind: "markAllRead",
      ...clientText,
      requestId: "mark-all-1",
      history: "h",
    } as const;
    expect(clientFrame.safeParse(frame).success).toBe(true);
    expect(
      clientFrame.safeParse({ ...frame, requestId: "r".repeat(64) }).success,
    ).toBe(true);
    for (const requestId of ["", "r".repeat(65)]) {
      expect(clientFrame.safeParse({ ...frame, requestId }).success).toBe(
        false,
      );
    }
    const { history: _history, ...withoutHistory } = frame;
    expect(clientFrame.safeParse(withoutHistory).success).toBe(false);
    const { requestId: _requestId, ...withoutId } = frame;
    expect(clientFrame.safeParse(withoutId).success).toBe(false);
  });

  it("answers a mark-all by its request id with issued, withheld or historyMismatch", () => {
    const answered = {
      kind: "markAllAnswered",
      ...text,
      requestId: "mark-all-1",
    } as const;
    for (const outcome of ["issued", "withheld", "historyMismatch"] as const) {
      const frame = { ...answered, outcome };
      expect(serverFrame.safeParse(frame).success).toBe(true);
    }
    for (const bad of [
      { ...answered, outcome: "refused" },
      { ...answered, outcome: "issued", requestId: "" },
      { ...answered, outcome: "issued", requestId: "r".repeat(65) },
      { ...answered },
    ]) {
      expect(serverFrame.safeParse(bad).success).toBe(false);
    }
  });

  it("states whether the index is held as confirmed on every standing", () => {
    const readMarks = { state: "applied", history: "h" } as const;
    for (const indexConfirmed of [true, false]) {
      expect(
        serverFrame.safeParse({
          kind: "standing",
          ...text,
          readMarks,
          indexConfirmed,
        }).success,
      ).toBe(true);
    }
    expect(
      serverFrame.safeParse({ kind: "standing", ...text, readMarks }).success,
    ).toBe(false);
  });

  it("states the standing as applied, issued with a watermark, or withheld with a reason", () => {
    const standing = (readMarks: object) =>
      serverFrame.safeParse({
        kind: "standing",
        ...text,
        readMarks,
        indexConfirmed: true,
      }).success;
    expect(standing({ state: "applied", history: "h" })).toBe(true);
    expect(standing({ state: "issued", history: "h", watermark: "40" })).toBe(
      true,
    );
    expect(standing({ state: "issued", history: "h" })).toBe(false);
    expect(
      standing({ state: "withheld", reason: "historyNotEstablished" }),
    ).toBe(true);
    expect(standing({ state: "withheld", reason: "cutNotPublished" })).toBe(
      true,
    );
    expect(standing({ state: "withheld", reason: "other" })).toBe(false);
  });
});
