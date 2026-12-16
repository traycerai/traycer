import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  EPIC_INDEX_MAX_PATHS_PER_REQUEST,
  EPIC_INDEX_MAX_SEARCH_HITS,
  EPIC_INDEX_MAX_OPAQUE_VALUE_LENGTH,
  EPIC_INDEX_MAX_SUMMARY_ARTIFACTS,
} from "@traycer/protocol/host/epic/index-questions";

const METHODS = [
  "epic.index.resolvePaths",
  "epic.index.searchTitles",
  "epic.index.summarizeSubtrees",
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
});

describe("epic.index.summarizeSubtrees", () => {
  const { requestSchema } = contractOf("epic.index.summarizeSubtrees");

  it("takes artifact ids strictly ascending, so a duplicate is rejected", () => {
    const request = (artifactIds: readonly string[]) =>
      requestSchema.safeParse({ epicId: "e", artifactIds }).success;
    expect(request(["a", "b"])).toBe(true);
    expect(request(["a", "a"])).toBe(false);
  });

  const descendantsByKind = {
    spec: 0,
    ticket: 0,
    story: 0,
    review: 0,
    html: 0,
    canvas: 0,
    file: 0,
  } as const;

  interface SelectedSubtree {
    readonly artifactId: string;
    readonly within: string | null;
    readonly subtreeToken: string;
  }

  const subtree = (
    artifactId: string,
    within: string | null,
  ): SelectedSubtree => ({
    artifactId,
    within,
    subtreeToken: `token-${artifactId}`,
  });

  const answer = (
    notLive: readonly string[],
    subtrees: readonly SelectedSubtree[],
  ): boolean =>
    contractOf("epic.index.summarizeSubtrees").responseSchema.safeParse({
      kind: "answer",
      descendantsByKind,
      notLive,
      subtrees,
    }).success;

  it("holds notLive to the request's artifact cap", () => {
    const ids = (count: number) =>
      Array.from(
        { length: count },
        (_, index) => `a${String(index).padStart(4, "0")}`,
      );
    expect(answer(ids(EPIC_INDEX_MAX_SUMMARY_ARTIFACTS), [])).toBe(true);
    expect(answer(ids(EPIC_INDEX_MAX_SUMMARY_ARTIFACTS + 1), [])).toBe(false);
  });

  it("states each live selected artifact with its token, a nested one naming the outermost above it", () => {
    expect(
      answer(
        ["z"],
        [subtree("a", null), subtree("b", "a"), subtree("c", null)],
      ),
    ).toBe(true);
  });

  it("refuses an id that is both live and not live", () => {
    expect(answer(["a"], [subtree("a", null)])).toBe(false);
  });

  it("refuses a within that names an id no subtree lists", () => {
    expect(answer([], [subtree("b", "a")])).toBe(false);
  });

  it("refuses a within that names a subtree itself within another", () => {
    expect(
      answer([], [subtree("a", null), subtree("b", "a"), subtree("c", "b")]),
    ).toBe(false);
  });

  it("refuses subtrees out of artifact id order, and a duplicated one", () => {
    expect(answer([], [subtree("b", null), subtree("a", null)])).toBe(false);
    expect(answer([], [subtree("a", null), subtree("a", null)])).toBe(false);
  });

  it("refuses notLive out of id order", () => {
    expect(answer(["b", "a"], [])).toBe(false);
  });

  it("takes a subtree token of 1 to 512 characters", () => {
    const withToken = (subtreeToken: string) =>
      answer([], [{ artifactId: "a", within: null, subtreeToken }]);
    expect(withToken("t")).toBe(true);
    expect(withToken("t".repeat(EPIC_INDEX_MAX_OPAQUE_VALUE_LENGTH))).toBe(
      true,
    );
    expect(withToken("")).toBe(false);
    expect(withToken("t".repeat(EPIC_INDEX_MAX_OPAQUE_VALUE_LENGTH + 1))).toBe(
      false,
    );
  });

  it("refuses an answer that selects nothing", () => {
    expect(answer([], [])).toBe(false);
  });

  it("holds the ids of notLive and subtrees together to the request's cap", () => {
    const ids = (count: number) =>
      Array.from(
        { length: count },
        (_, index) => `a${String(index).padStart(4, "0")}`,
      );
    expect(
      answer(ids(EPIC_INDEX_MAX_SUMMARY_ARTIFACTS - 1), [subtree("z", null)]),
    ).toBe(true);
    expect(
      answer(ids(EPIC_INDEX_MAX_SUMMARY_ARTIFACTS), [subtree("z", null)]),
    ).toBe(false);
  });

  it("requires subtrees on an answer", () => {
    expect(
      contractOf("epic.index.summarizeSubtrees").responseSchema.safeParse({
        kind: "answer",
        descendantsByKind,
        notLive: [],
      }).success,
    ).toBe(false);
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
