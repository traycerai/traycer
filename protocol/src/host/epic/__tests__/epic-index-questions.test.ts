import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  EPIC_INDEX_MAX_PATHS_PER_REQUEST,
  EPIC_INDEX_MAX_SEARCH_HITS,
  EPIC_INDEX_MAX_OPAQUE_VALUE_LENGTH,
  EPIC_INDEX_MAX_SUMMARY_PAGE_ENTRIES,
  type EpicIndexSelection,
} from "@traycer/protocol/host/epic/index-questions";

import { EPIC_INDEX_PIN_FRAME_TARGET_BYTES } from "@traycer/protocol/host/epic/index-subscribe";

const METHODS = [
  "epic.index.resolvePaths",
  "epic.index.searchTitles",
  "epic.index.summarizeSubtrees",
  "epic.index.canExportSelection",
  "epic.index.firstOpenable",
] as const;

function contractOf<M extends (typeof METHODS)[number]>(method: M) {
  return hostRpcRegistry[method][1].versions[0].contract;
}

const objectRef = {
  sha256: "b".repeat(64),
  byteLength: 3,
  mediaType: "text/plain",
  status: "published",
} as const;

const fileArtifact = {
  kind: "file",
  id: "a",
  title: "T",
  parentId: null,
  folderName: "t",
  layout: "file",
  relativePath: null,
  createdAt: 1,
  updatedAt: 2,
  createdManually: false,
} as const;

describe("the artifact index questions", () => {
  it("are unsupported on an older peer and off the released floor", () => {
    for (const method of METHODS) {
      const entry = hostRpcRegistry[method];
      expect(entry.degrade).toEqual({ kind: "unsupported" });
      expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(method);
    }
  });

  it("answer unavailable on every method, saying whether the lane is not open or still loading", () => {
    for (const method of METHODS) {
      const { responseSchema } = contractOf(method);
      for (const reason of ["notOpen", "loading"]) {
        expect(
          responseSchema.safeParse({ kind: "unavailable", reason }).success,
        ).toBe(true);
      }
      expect(responseSchema.safeParse({ kind: "unavailable" }).success).toBe(
        false,
      );
    }
  });
});

describe("epic.index.resolvePaths", () => {
  const { requestSchema, responseSchema } = contractOf(
    "epic.index.resolvePaths",
  );

  it("takes paths strictly ascending, each once, within the cap", () => {
    const request = (paths: readonly string[]) =>
      requestSchema.safeParse({ epicId: "e", paths }).success;
    expect(request(["a", "b/c"])).toBe(true);
    expect(request(["a", "a"])).toBe(false);
    expect(request(["b", "a"])).toBe(false);
    expect(request([])).toBe(false);
    const many = Array.from(
      { length: EPIC_INDEX_MAX_PATHS_PER_REQUEST + 1 },
      (_, index) => `p${String(index).padStart(4, "0")}`,
    );
    expect(request(many.slice(0, EPIC_INDEX_MAX_PATHS_PER_REQUEST))).toBe(true);
    expect(request(many)).toBe(false);
  });

  const artifactAnswer = (
    artifactKind: string,
    naming: "confirmed" | "local" | null,
    object: object,
  ) =>
    responseSchema.safeParse({
      kind: "answer",
      paths: [
        {
          path: "a",
          resolved: {
            result: "artifact",
            artifactId: "a",
            artifactKind,
            title: "T",
            ...(naming === null ? {} : { naming }),
            object,
          },
        },
      ],
    }).success;

  const unknownObjectRef = { ...objectRef, status: "unknown" } as const;

  it("states a file's confirmed object, distinct from unavailable coverage", () => {
    expect(
      artifactAnswer("file", "confirmed", {
        coverage: "confirmed",
        object: objectRef,
      }),
    ).toBe(true);
    expect(
      artifactAnswer("file", "confirmed", {
        coverage: "confirmed",
        object: null,
      }),
    ).toBe(true);
    expect(
      artifactAnswer("file", "confirmed", { coverage: "unavailable" }),
    ).toBe(true);
    expect(artifactAnswer("file", "confirmed", { coverage: "confirmed" })).toBe(
      false,
    );
  });

  it("answers a markdown artifact with a confirmed null object only, under either naming", () => {
    for (const kind of ["spec", "ticket", "story", "review"]) {
      for (const naming of ["confirmed", "local"] as const) {
        expect(
          artifactAnswer(kind, naming, {
            coverage: "confirmed",
            object: null,
          }),
        ).toBe(true);
        expect(
          artifactAnswer(kind, naming, {
            coverage: "confirmed",
            object: objectRef,
          }),
        ).toBe(false);
        expect(artifactAnswer(kind, naming, { coverage: "unavailable" })).toBe(
          false,
        );
        expect(
          artifactAnswer(kind, naming, { coverage: "local", object: null }),
        ).toBe(false);
      }
    }
  });

  it("requires an artifact answer to say how its path was named", () => {
    expect(artifactAnswer("file", null, { coverage: "unavailable" })).toBe(
      false,
    );
  });

  it("states a file's local object with its own status, or none, under either naming", () => {
    for (const naming of ["confirmed", "local"] as const) {
      expect(
        artifactAnswer("file", naming, {
          coverage: "local",
          object: unknownObjectRef,
        }),
      ).toBe(true);
      expect(
        artifactAnswer("file", naming, {
          coverage: "local",
          object: objectRef,
        }),
      ).toBe(true);
      expect(
        artifactAnswer("file", naming, { coverage: "local", object: null }),
      ).toBe(true);
    }
    expect(artifactAnswer("file", "local", { coverage: "local" })).toBe(false);
  });

  it("refuses an unknown status on a confirmed object", () => {
    expect(
      artifactAnswer("file", "confirmed", {
        coverage: "confirmed",
        object: unknownObjectRef,
      }),
    ).toBe(false);
  });

  it("never states a confirmed object of a non-markdown artifact named from local heads", () => {
    for (const kind of ["file", "html", "canvas"]) {
      expect(
        artifactAnswer(kind, "local", {
          coverage: "confirmed",
          object: objectRef,
        }),
      ).toBe(false);
      expect(
        artifactAnswer(kind, "local", {
          coverage: "confirmed",
          object: null,
        }),
      ).toBe(false);
      expect(artifactAnswer(kind, "local", { coverage: "unavailable" })).toBe(
        true,
      );
    }
  });

  it("answers at least one path", () => {
    expect(
      responseSchema.safeParse({ kind: "answer", paths: [] }).success,
    ).toBe(false);
  });
});

describe("epic.index.resolvePaths answers", () => {
  const { responseSchema } = contractOf("epic.index.resolvePaths");

  it("states a path as unconfirmed, distinct from notFound", () => {
    const answer = (resolved: object) =>
      responseSchema.safeParse({
        kind: "answer",
        paths: [{ path: "a", resolved }],
      }).success;
    expect(answer({ result: "unconfirmed" })).toBe(true);
    expect(answer({ result: "notFound" })).toBe(true);
    expect(answer({ result: "unknown" })).toBe(false);
  });

  it("holds the answer to the request's path cap", () => {
    const entries = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        path: `p${index}`,
        resolved: { result: "notFound" },
      }));
    const answer = (count: number) =>
      responseSchema.safeParse({ kind: "answer", paths: entries(count) })
        .success;
    expect(answer(EPIC_INDEX_MAX_PATHS_PER_REQUEST)).toBe(true);
    expect(answer(EPIC_INDEX_MAX_PATHS_PER_REQUEST + 1)).toBe(false);
  });
});

describe("epic.index.searchTitles", () => {
  const { requestSchema, responseSchema } = contractOf(
    "epic.index.searchTitles",
  );
  const request = {
    epicId: "e",
    query: "x",
    kinds: [],
    limit: 10,
    cursor: null,
  } as const;

  it("bounds the page limit", () => {
    const withLimit = (limit: number) =>
      requestSchema.safeParse({ ...request, limit }).success;
    expect(withLimit(1)).toBe(true);
    expect(withLimit(EPIC_INDEX_MAX_SEARCH_HITS)).toBe(true);
    expect(withLimit(0)).toBe(false);
    expect(withLimit(EPIC_INDEX_MAX_SEARCH_HITS + 1)).toBe(false);
  });

  it("takes kinds strictly ascending", () => {
    const withKinds = (kinds: readonly string[]) =>
      requestSchema.safeParse({ ...request, kinds }).success;
    expect(withKinds(["html", "spec"])).toBe(true);
    expect(withKinds(["spec", "html"])).toBe(false);
    expect(withKinds(["html", "html"])).toBe(false);
  });

  it("answers a page, a cursorExpired, or unavailable", () => {
    expect(
      responseSchema.safeParse({
        kind: "answer",
        hits: [{ artifact: fileArtifact, ancestors: [] }],
        nextCursor: null,
      }).success,
    ).toBe(true);
    expect(responseSchema.safeParse({ kind: "cursorExpired" }).success).toBe(
      true,
    );
  });

  it("states each artifact step of a hit's chain with its relativePath", () => {
    const step = {
      step: "artifact",
      id: "p",
      kind: "spec",
      title: "Plan",
      folderName: "plan-2",
    } as const;
    const docs = { step: "folder", path: "docs", name: "docs" } as const;
    const page = (ancestors: readonly object[]) => ({
      kind: "answer",
      hits: [{ artifact: { ...fileArtifact, parentId: "p" }, ancestors }],
      nextCursor: null,
    });
    expect(responseSchema.safeParse(page([step])).success).toBe(false);
    const withPath = { ...step, relativePath: "docs/plan" };
    const parsed = responseSchema.safeParse(page([docs, withPath]));
    expect(parsed.success).toBe(true);
    expect(parsed.data).toEqual(page([docs, withPath]));
  });

  it("refuses a hit whose chain does not spell the folders of its artifact steps", () => {
    const step = {
      step: "artifact",
      id: "p",
      kind: "spec",
      title: "Plan",
      folderName: "plan-2",
      relativePath: "docs/plan",
    } as const;
    expect(
      responseSchema.safeParse({
        kind: "answer",
        hits: [{ artifact: fileArtifact, ancestors: [step] }],
        nextCursor: null,
      }).success,
    ).toBe(false);
  });
});

describe("epic.index.summarizeSubtrees", () => {
  const { requestSchema, responseSchema } = contractOf(
    "epic.index.summarizeSubtrees",
  );
  const emptySelection: EpicIndexSelection = {
    positions: [],
    include: [],
    exclude: [],
  };
  const root = { kind: "root" } as const;
  const artifact = { kind: "artifact", artifactId: "parent" } as const;
  const folder = { kind: "folder", path: "docs", parent: root } as const;
  const attachedFolder = {
    kind: "folder",
    path: "docs",
    parent: artifact,
  } as const;
  const secondRootFolder = {
    kind: "folder",
    path: "notes",
    parent: root,
  } as const;
  const opens = (selection: EpicIndexSelection, cursor: string | null) =>
    requestSchema.safeParse({ epicId: "e", selection, cursor }).success;

  it("accepts canonical positions with a first-page or continuation cursor", () => {
    const selection: EpicIndexSelection = {
      positions: [artifact, attachedFolder, folder, secondRootFolder, root],
      include: ["a", "b"],
      exclude: ["c"],
    };
    expect(opens(selection, null)).toBe(true);
    expect(opens(selection, "next-page")).toBe(true);
    expect(opens(selection, "")).toBe(false);
    expect(
      opens(selection, "c".repeat(EPIC_INDEX_MAX_OPAQUE_VALUE_LENGTH + 1)),
    ).toBe(false);
  });

  it("validates the order of same-kind positions and reports a duplicate on the positions list", () => {
    expect(
      opens({ ...emptySelection, positions: [secondRootFolder, folder] }, null),
    ).toBe(false);
    expect(
      opens({ ...emptySelection, positions: [folder, attachedFolder] }, null),
    ).toBe(false);
    const duplicate = requestSchema.safeParse({
      epicId: "e",
      selection: { ...emptySelection, positions: [folder, folder] },
      cursor: null,
    });
    expect(duplicate).toMatchObject({
      success: false,
      error: {
        issues: [
          expect.objectContaining({ path: ["selection", "positions", 1] }),
        ],
      },
    });
  });

  it("requires strictly ascending and disjoint picks", () => {
    expect(opens({ ...emptySelection, include: ["b", "a"] }, null)).toBe(false);
    expect(opens({ ...emptySelection, exclude: ["a", "a"] }, null)).toBe(false);
    expect(
      opens({ ...emptySelection, include: ["a"], exclude: ["a"] }, null),
    ).toBe(false);
  });

  const pickRoom = (cursor: string | null): number =>
    EPIC_INDEX_PIN_FRAME_TARGET_BYTES -
    JSON.stringify({
      epicId: "e",
      selection: { ...emptySelection, include: [""] },
      cursor,
    }).length;

  it("accepts an exact-fit fully escaped continuation and refuses one extra byte", () => {
    const cursor = "\0".repeat(EPIC_INDEX_MAX_OPAQUE_VALUE_LENGTH);
    const exactFit = "a".repeat(pickRoom(cursor));
    expect(opens({ ...emptySelection, include: [exactFit] }, cursor)).toBe(
      true,
    );
    expect(
      opens({ ...emptySelection, include: [exactFit + "a"] }, cursor),
    ).toBe(false);
  });

  it("counts incoming unknown request fields before projection", () => {
    const request = { epicId: "e", selection: emptySelection, cursor: null };
    expect(
      requestSchema.safeParse({ ...request, extra: "small" }).success,
    ).toBe(true);
    expect(
      requestSchema.safeParse({
        ...request,
        extra: "界".repeat(Math.floor(EPIC_INDEX_PIN_FRAME_TARGET_BYTES / 3)),
      }).success,
    ).toBe(false);
  });

  const zeroCounts = {
    spec: 0,
    ticket: 0,
    story: 0,
    review: 0,
    html: 0,
    canvas: 0,
    file: 0,
  } as const;
  const oneSpec = { ...zeroCounts, spec: 1 };
  const subtree = (artifactId: string) => ({
    artifactId,
    subtreeToken: "token",
    selected: 1,
  });
  const page = {
    kind: "answer",
    notLive: [],
    subtrees: [],
    selectedByKind: zeroCounts,
    descendantsByKind: zeroCounts,
    nextCursor: null,
  } as const;
  const parses = (overrides: object) =>
    responseSchema.safeParse({ ...page, ...overrides }).success;

  it("returns an outermost subtree with its selected weight and both kind counts", () => {
    const answer = {
      ...page,
      subtrees: [{ ...subtree("a"), selected: 3 }],
      notLive: ["z"],
      selectedByKind: { ...zeroCounts, spec: 2, ticket: 1 },
      descendantsByKind: { ...zeroCounts, file: 1 },
      nextCursor: "next",
    };
    expect(responseSchema.safeParse(answer)).toMatchObject({
      success: true,
      data: answer,
    });
  });

  it("accepts an empty continuation and a cursorExpired answer", () => {
    expect(parses({ nextCursor: "next" })).toBe(true);
    expect(responseSchema.safeParse({ kind: "cursorExpired" }).success).toBe(
      true,
    );
  });

  it("requires a positive selected weight and a bounded non-empty token", () => {
    const withToken = (subtreeToken: string) =>
      parses({
        subtrees: [{ ...subtree("a"), subtreeToken }],
        selectedByKind: oneSpec,
      });
    expect(parses({ subtrees: [{ ...subtree("a"), selected: 0 }] })).toBe(
      false,
    );
    expect(withToken("")).toBe(false);
    expect(withToken("t".repeat(EPIC_INDEX_MAX_OPAQUE_VALUE_LENGTH))).toBe(
      true,
    );
    expect(withToken("t".repeat(EPIC_INDEX_MAX_OPAQUE_VALUE_LENGTH + 1))).toBe(
      false,
    );
  });

  it("checks agreement between subtree weights, selected counts, and descendants", () => {
    expect(
      parses({
        subtrees: [{ ...subtree("a"), selected: 2 }],
        selectedByKind: oneSpec,
      }),
    ).toBe(false);
    expect(parses({ descendantsByKind: oneSpec, nextCursor: "next" })).toBe(
      false,
    );
  });

  it("refuses unordered or duplicated ids and overlap between the lists", () => {
    const twoSpecs = { ...zeroCounts, spec: 2 };
    expect(
      parses({
        subtrees: [subtree("b"), subtree("a")],
        selectedByKind: twoSpecs,
      }),
    ).toBe(false);
    expect(
      parses({
        subtrees: [subtree("a"), subtree("a")],
        selectedByKind: twoSpecs,
      }),
    ).toBe(false);
    expect(parses({ notLive: ["b", "a"] })).toBe(false);
    expect(
      parses({
        subtrees: [subtree("a")],
        selectedByKind: oneSpec,
        notLive: ["a"],
      }),
    ).toBe(false);
  });

  it("holds subtrees and missing picks to one shared page entry cap", () => {
    const notLive = Array.from(
      { length: EPIC_INDEX_MAX_SUMMARY_PAGE_ENTRIES },
      (_, index) => `p${String(index).padStart(5, "0")}`,
    );
    const answer = { subtrees: [subtree("a")], selectedByKind: oneSpec };
    expect(parses({ ...answer, notLive: notLive.slice(1) })).toBe(true);
    expect(parses({ ...answer, notLive })).toBe(false);
  });

  it("refuses a summary page above the UTF-8 byte target even below the entry cap", () => {
    const id = "界".repeat(Math.floor(EPIC_INDEX_PIN_FRAME_TARGET_BYTES / 3));
    expect(parses({ notLive: [id.slice(100)] })).toBe(true);
    expect(parses({ notLive: [id] })).toBe(false);
  });

  it("checks incoming unknown reply fields before projection", () => {
    expect(parses({ extra: "small" })).toBe(true);
    expect(
      parses({
        extra: "界".repeat(Math.floor(EPIC_INDEX_PIN_FRAME_TARGET_BYTES / 3)),
      }),
    ).toBe(false);
  });

  const oversizedEntry = {
    kind: "unavailable",
    reason: "entryTooLarge",
  } as const;

  it("permits a terminal refusal for a missing pick too large for an empty answer", () => {
    const id = "a".repeat(pickRoom(null));
    expect(opens({ ...emptySelection, include: [id] }, null)).toBe(true);
    expect(parses({ notLive: [id] })).toBe(false);
    expect(responseSchema.safeParse(oversizedEntry)).toMatchObject({
      success: true,
      data: oversizedEntry,
    });
  });

  it("permits the same refusal for an outermost subtree too large for an empty answer", () => {
    const id = "a".repeat(pickRoom(null));
    expect(opens({ ...emptySelection, positions: [root] }, null)).toBe(true);
    expect(parses({ subtrees: [subtree(id)], selectedByKind: oneSpec })).toBe(
      false,
    );
    expect(responseSchema.safeParse(oversizedEntry).success).toBe(true);
    expect(
      responseSchema.safeParse({ ...oversizedEntry, nextCursor: "more" })
        .success,
    ).toBe(false);
  });

  it("keeps the terminal reason local to subtree summaries", () => {
    for (const method of METHODS) {
      if (method === "epic.index.summarizeSubtrees") continue;
      expect(
        contractOf(method).responseSchema.safeParse(oversizedEntry).success,
      ).toBe(false);
    }
  });
});

describe("epic.index.canExportSelection", () => {
  const { requestSchema, responseSchema } = contractOf(
    "epic.index.canExportSelection",
  );
  const selection: EpicIndexSelection = {
    positions: [{ kind: "root" }],
    include: ["child", "parent"],
    exclude: ["other"],
  };

  it("takes a canonical level selection and directly included rows", () => {
    const request = { epicId: "epic", selection };
    expect(requestSchema.parse(request)).toEqual(request);
    expect(
      requestSchema.safeParse({
        ...request,
        selection: { ...selection, include: ["parent", "child"] },
      }).success,
    ).toBe(false);
    expect(
      requestSchema.safeParse({
        ...request,
        selection: { ...selection, exclude: ["child"] },
      }).success,
    ).toBe(false);
  });

  it("bounds the full request in UTF-8 bytes before dropping unknown fields", () => {
    const request = { epicId: "", selection };
    const room =
      EPIC_INDEX_PIN_FRAME_TARGET_BYTES -
      new TextEncoder().encode(JSON.stringify(request)).length;
    const epicId = "界".repeat(Math.floor(room / 3)) + "a".repeat(room % 3);
    const exactFit = { ...request, epicId };
    expect(requestSchema.safeParse(exactFit).success).toBe(true);
    expect(
      requestSchema.safeParse({ ...exactFit, epicId: epicId + "a" }).success,
    ).toBe(false);
    expect(requestSchema.safeParse({ ...exactFit, extra: "" }).success).toBe(
      false,
    );
  });

  it("returns a boolean answer for a confirmed positive or negative", () => {
    const positive = { kind: "answer", eligible: true };
    const negative = { kind: "answer", eligible: false };
    expect(responseSchema.parse(positive)).toEqual(positive);
    expect(responseSchema.parse(negative)).toEqual(negative);
    expect(responseSchema.safeParse({ kind: "answer" }).success).toBe(false);
  });
});

describe("epic.index.firstOpenable", () => {
  const { requestSchema, responseSchema } = contractOf(
    "epic.index.firstOpenable",
  );

  it("needs at least one kind", () => {
    expect(
      requestSchema.safeParse({ epicId: "e", kinds: ["spec"] }).success,
    ).toBe(true);
    expect(requestSchema.safeParse({ epicId: "e", kinds: [] }).success).toBe(
      false,
    );
  });

  it("answers a null artifact when the task holds none of those kinds", () => {
    expect(
      responseSchema.safeParse({ kind: "answer", artifact: null }).success,
    ).toBe(true);
    expect(
      responseSchema.safeParse({ kind: "answer", artifact: fileArtifact })
        .success,
    ).toBe(true);
  });
});
