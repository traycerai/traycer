import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import { epicIndexSubscribeV10 } from "@traycer/protocol/host/epic/index-subscribe";
import {
  EPIC_INDEX_MAX_LEVELS,
  EPIC_INDEX_MAX_PIN_ANSWERS_PER_FRAME,
  EPIC_INDEX_MAX_ROWS_PER_RANGE,
  type EpicIndexArtifact,
  type EpicIndexContent,
  type EpicIndexPinGrade,
} from "@traycer/protocol/host/epic/index-subscribe";

const serverFrame = epicIndexSubscribeV10.serverFrameSchema;
const clientFrame = epicIndexSubscribeV10.clientFrameSchema;
const openRequest = epicIndexSubscribeV10.openRequestSchema;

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
  it("accepts a bare held answer at either grade and rejects extra evidence", () => {
    for (const grade of ["row", "content"] as const) {
      const entry = { artifactId: "a", grade, answer: { state: "held" } };
      const frame = pinsFrame([entry]);
      expect(serverFrame.parse(frame)).toEqual(frame);
      for (const extra of [
        { row: pinnedRow("file", "a") },
        { marker: {} },
        { chain: ["a"] },
        { content: confirmedObject },
      ]) {
        expect(
          serverFrame.safeParse(
            pinsFrame([{ ...entry, answer: { ...entry.answer, ...extra } }]),
          ).success,
        ).toBe(false);
      }
    }
  });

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

  it("accepts a deleted ticket marker whose folder name and creation time are unknown", () => {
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
    } as const;
    const entry = {
      artifactId: "a",
      grade: "row",
      answer: { state: "deleted", marker },
    };
    expect(serverFrame.safeParse(pinsFrame([entry])).success).toBe(true);
  });

  it.each(["ticket", "story"] as const)(
    "takes a %s row without an assignee, and keeps none a host still sends",
    (kind) => {
      const row = { ...artifact("spec", "t"), kind, status: 0 };
      const framed = (sent: object) =>
        pinsFrame([
          {
            artifactId: "t",
            grade: "row",
            answer: {
              state: "live",
              row: { artifact: sent, childCount: 0, ancestors: [] },
            },
          },
        ]);

      expect(serverFrame.safeParse(framed(row)).success).toBe(true);
      expect(
        JSON.stringify(serverFrame.parse(framed({ ...row, assignee: "ada" }))),
      ).not.toContain("assignee");
    },
  );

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

function artifactRow() {
  return {
    row: "artifact",
    artifact: artifact("file", "a"),
    childCount: 0,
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
    folders: 0,
    start: 0,
    rows: [artifactRow(), artifactRow()],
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
    } as const;
    expect(
      serverFrame.safeParse(
        rangeFrame({ total: 1, folders: 1, rows: [folder] }),
      ).success,
    ).toBe(true);
    expect(
      serverFrame.safeParse(
        rangeFrame({
          total: 1,
          folders: 1,
          rows: [{ ...folder, name: "research" }],
        }),
      ).success,
    ).toBe(false);
  });

  describe("folders", () => {
    const folder = {
      row: "folder",
      path: "research",
      name: "research",
      childCount: 1,
    } as const;
    const parses = (frame: object) => serverFrame.safeParse(frame).success;

    it("accepts a range whose first `folders` rows are folder rows and the rest artifacts", () => {
      expect(
        parses(
          rangeFrame({
            total: 3,
            folders: 1,
            rows: [folder, artifactRow(), artifactRow()],
          }),
        ),
      ).toBe(true);
    });

    it("refuses folders above total", () => {
      expect(
        parses(rangeFrame({ total: 2, folders: 2, rows: [folder, folder] })),
      ).toBe(true);
      expect(
        parses(rangeFrame({ total: 2, folders: 3, rows: [folder, folder] })),
      ).toBe(false);
    });

    it("refuses an artifact row at an offset below `folders`", () => {
      expect(
        parses(
          rangeFrame({
            total: 3,
            folders: 2,
            rows: [folder, artifactRow(), artifactRow()],
          }),
        ),
      ).toBe(false);
    });

    it("refuses a folder row at an offset at or past `folders`", () => {
      expect(
        parses(
          rangeFrame({
            total: 2,
            folders: 0,
            rows: [artifactRow(), folder],
          }),
        ),
      ).toBe(false);
    });

    it("judges a range by its offsets in the level, not its position in the frame", () => {
      expect(
        parses(
          rangeFrame({
            total: 5,
            folders: 1,
            start: 1,
            rows: [artifactRow(), artifactRow()],
          }),
        ),
      ).toBe(true);
      expect(
        parses(
          rangeFrame({
            total: 5,
            folders: 3,
            start: 1,
            rows: [artifactRow(), artifactRow()],
          }),
        ),
      ).toBe(false);
    });

    it("refuses a level of levelsChanged whose folders are above its total", () => {
      const changed = (folders: number) =>
        parses({
          kind: "levelsChanged",
          ...text,
          generation: 1,
          levels: [{ levelId: "l", revision: "r", total: 2, folders }],
        });
      expect(changed(2)).toBe(true);
      expect(changed(3)).toBe(false);
    });
  });

  it("states an ancestor folder step's name as the last segment of its path", () => {
    const entryWith = (name: string) => ({
      artifactId: "a",
      grade: "row",
      answer: {
        state: "live",
        row: {
          ...pinnedRow("file", "a"),
          artifact: {
            ...artifact("file", "a"),
            relativePath: "research/notes/a",
          },
          ancestors: [
            { step: "folder", path: "research", name: "research" },
            { step: "folder", path: "research/notes", name },
          ],
        },
      },
    });
    expect(
      serverFrame.safeParse(pinsFrame([entryWith("research")])).success,
    ).toBe(false);
    expect(serverFrame.safeParse(pinsFrame([entryWith("notes")])).success).toBe(
      true,
    );
  });

  describe("an ancestor artifact step's relativePath", () => {
    const step = {
      step: "artifact",
      id: "p",
      kind: "spec",
      title: "Plan",
      folderName: "plan-2",
    } as const;
    const docs = { step: "folder", path: "docs", name: "docs" } as const;
    const answerWith = (ancestors: readonly object[], rowPath: string | null) =>
      pinsFrame([
        {
          artifactId: "a",
          grade: "row",
          answer: {
            state: "live",
            row: {
              ...pinnedRow("file", "a"),
              artifact: {
                ...artifact("file", "a"),
                parentId: "p",
                relativePath: rowPath,
              },
              ancestors,
            },
          },
        },
      ]);

    it("is required", () => {
      expect(serverFrame.safeParse(answerWith([step], null)).success).toBe(
        false,
      );
    });

    it("keeps null", () => {
      const frame = answerWith([{ ...step, relativePath: null }], null);
      const parsed = serverFrame.safeParse(frame);
      expect(parsed.success).toBe(true);
      expect(parsed.data).toEqual(frame);
    });

    it("keeps a path whose last segment differs from the folder name", () => {
      const frame = answerWith(
        [docs, { ...step, relativePath: "docs/plan" }],
        null,
      );
      const parsed = serverFrame.safeParse(frame);
      expect(parsed.success).toBe(true);
      expect(parsed.data).toEqual(frame);
    });

    it("refuses a chain that leaves out the folders before the step", () => {
      const frame = answerWith([{ ...step, relativePath: "docs/plan" }], null);
      expect(serverFrame.safeParse(frame).success).toBe(false);
    });

    it("refuses a long path whose folders the chain does not spell", () => {
      const frame = answerWith(
        [{ ...step, relativePath: `${"a/".repeat(10_000)}leaf` }],
        null,
      );
      expect(serverFrame.safeParse(frame).success).toBe(false);
    });

    it("refuses folders before the step that are not the folders of its relativePath", () => {
      const frame = answerWith(
        [
          { step: "folder", path: "work", name: "work" },
          { ...step, relativePath: "docs/plan" },
        ],
        null,
      );
      expect(serverFrame.safeParse(frame).success).toBe(false);
    });

    it("refuses trailing folders that are not the folders of the row's own relativePath", () => {
      const ancestors = [
        docs,
        { ...step, relativePath: "docs/plan" },
        { step: "folder", path: "notes", name: "notes" },
      ];
      expect(
        serverFrame.safeParse(answerWith(ancestors, "archive/a")).success,
      ).toBe(false);
      expect(
        serverFrame.safeParse(answerWith(ancestors, "notes/a")).success,
      ).toBe(true);
    });
  });

  it("answers a locate as found, deleted or unknownId, and no other result", () => {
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
      { result: "deleted" },
      { result: "unknownId" },
    ];
    for (const answer of accepted) {
      expect(serverFrame.safeParse(located(answer)).success).toBe(true);
    }
    expect(
      serverFrame.safeParse(located({ result: "unreachable" })).success,
    ).toBe(false);
    expect(
      serverFrame.safeParse(located({ result: "filteredOut" })).success,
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
});

describe("epic.index.subscribe@1.0 open request", () => {
  it("carries the task alone, and drops anything else a client sends", () => {
    const parsed = openRequest.safeParse({
      epicId: "e",
      readMarks: { history: "h", watermark: "0", marks: [] },
    });

    expect(parsed.success).toBe(true);
    expect(parsed.data).toEqual({ epicId: "e" });
    expect(openRequest.safeParse({}).success).toBe(false);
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
    ] as const;
    for (const [refusal, reason] of pairs) {
      const parsed = serverFrame.safeParse(refused(refusal, reason));
      expect(parsed.success).toBe(true);
      expect(parsed.data).toEqual(refused(refusal, reason));
    }
  });

  it("refuses only coverage frames, and has no reason about read state", () => {
    const targets = [
      { target: "level", levelId: "l", generation: 3 },
      { target: "locate", requestId: "q" },
      { target: "markRead", artifactId: "a" },
      { target: "markAllRead" },
    ] as const;
    for (const target of targets) {
      expect(serverFrame.safeParse(refused(target, budget)).success).toBe(
        false,
      );
    }
    const coverage = { target: "coverage", frame: "watch", generation: 3 };
    for (const reason of ["readStateUnavailable", "historyMismatch"]) {
      expect(serverFrame.safeParse(refused(coverage, { reason })).success).toBe(
        false,
      );
    }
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
    ] as const;
    for (const [refusal, reason] of rejected) {
      expect(serverFrame.safeParse(refused(refusal, reason)).success).toBe(
        false,
      );
    }
  });

  it("states the generation inside the coverage target", () => {
    const withGeneration = {
      ...refused({ target: "coverage", frame: "watch" }, budget),
      generation: 3,
    };
    expect(serverFrame.safeParse(withGeneration).success).toBe(false);
  });
});

describe("epic.index.subscribe@1.0 frame sizes", () => {
  it("holds a range to the per-range row cap", () => {
    const rows = (count: number) =>
      Array.from({ length: count }, () => artifactRow());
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
        folders: 0,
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

describe("epic.index.subscribe@1.0 standing", () => {
  it("states whether the index is held as confirmed on every standing", () => {
    for (const indexConfirmed of [true, false]) {
      expect(
        serverFrame.safeParse({ kind: "standing", ...text, indexConfirmed })
          .success,
      ).toBe(true);
    }
    expect(serverFrame.safeParse({ kind: "standing", ...text }).success).toBe(
      false,
    );
  });

  it("carries the authority epoch and the confirmed flag alone", () => {
    const parsed = serverFrame.safeParse({
      kind: "standing",
      ...text,
      readMarks: { state: "applied", history: "h" },
      indexConfirmed: true,
    });

    expect(parsed.success).toBe(true);
    expect(parsed.data).toEqual({
      kind: "standing",
      ...text,
      indexConfirmed: true,
    });
  });

  it("has no frames for read state", () => {
    const clientFrames = [
      {
        kind: "markRead",
        ...clientText,
        history: "h",
        artifactId: "a",
        activity: "1",
      },
      { kind: "markAllRead", ...clientText, requestId: "r", history: "h" },
    ];
    for (const frame of clientFrames) {
      expect(clientFrame.safeParse(frame).success).toBe(false);
    }
    expect(
      serverFrame.safeParse({
        kind: "markAllAnswered",
        ...text,
        requestId: "r",
        outcome: "issued",
      }).success,
    ).toBe(false);
  });

  it("serves rows without a read facet", () => {
    const parsed = serverFrame.safeParse(
      rangeFrame({
        total: 1,
        rows: [{ ...artifactRow(), unread: "self", activity: "5" }],
      }),
    );

    expect(parsed.success).toBe(true);
    expect(parsed.data).toMatchObject({ rows: [artifactRow()] });
  });

  it("drops a filter a client still sends on a level key or a locate", () => {
    const filter = { statuses: [], kinds: [], read: "unread" };
    const watch = clientFrame.safeParse(
      watchFrame([{ ...level, key: { ...level.key, filter } }]),
    );
    expect(watch.success).toBe(true);
    expect(watch.data).toMatchObject({ levels: [{ key: level.key }] });
    expect(JSON.stringify(watch.data)).not.toContain("filter");

    const locate = clientFrame.safeParse({
      kind: "locate",
      ...clientText,
      requestId: "q",
      artifactId: "a00001",
      sort: level.key.sort,
      filter,
    });
    expect(locate.success).toBe(true);
    expect(JSON.stringify(locate.data)).not.toContain("filter");
  });
});

it("is absent from the installed stream registry", () => {
  expect(hostStreamRpcRegistry).not.toHaveProperty("epic.index.subscribe");
});
