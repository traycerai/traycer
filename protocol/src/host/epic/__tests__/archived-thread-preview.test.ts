import { describe, expect, it } from "vitest";
import {
  ARCHIVED_THREAD_PREVIEW_MAX_GROUPS,
  ARCHIVED_THREAD_PREVIEW_MAX_ID_BYTES,
  ARCHIVED_THREAD_PREVIEW_MAX_INVALIDATIONS,
  ARCHIVED_THREAD_PREVIEW_MAX_TITLE_BYTES,
  ARCHIVED_THREAD_PREVIEW_MAX_TOKEN_CHARS,
  ARCHIVED_THREAD_PREVIEW_PAGE_ROWS,
  ARCHIVED_THREAD_PREVIEW_REPLY_MAX_BYTES,
  previewArchivedThreadsAnswerForRequest,
  previewArchivedThreadsRequestSchema,
  previewArchivedThreadsResponseSchema,
  type ArchivedThreadPreviewAuthority,
  type ArchivedThreadPreviewParent,
  type ArchivedThreadPreviewRow,
  type PreviewArchivedThreadsRequest,
} from "@traycer/protocol/host/epic/archived-thread-preview";
import { hostResponseFrameSchema } from "@traycer/protocol/framework/ws-protocol";
import { utf8ByteLength } from "@traycer/protocol/utils/text/utf8";

/**
 * What a page of archived-thread previews may carry, and what pairing an
 * answer with the request that asked for it lets through. Every request is
 * parsed through the real schema; answers stay plain data, so the schema is
 * what refuses them.
 */

const EPIC = "epic-1";
const VIEWER = "user-1";
const HOST = "host-1";
const MAX_FRAME_BYTES = 1024 * 1024;

const parent = (chatId: string): ArchivedThreadPreviewParent => ({
  chatId,
  ownerUserId: VIEWER,
  originHostId: HOST,
});
const PARENT_A = parent("bot-a");
// Another owner on another host than the viewer and the serving host: pairing
// takes parents as named and never substitutes the viewer's or the host's.
const PARENT_B: ArchivedThreadPreviewParent = {
  chatId: "bot-b",
  ownerUserId: "user-2",
  originHostId: "host-2",
};
const PARENT_C = parent("bot-c");
const KNOWN = [PARENT_A, PARENT_B, PARENT_C];

/** An archived thread row of `of`, with a creation time. */
function row(
  chatId: string,
  of: ArchivedThreadPreviewParent,
  createdAt: number,
): ArchivedThreadPreviewRow {
  return {
    kind: "archive-thread-preview",
    chatId,
    ownerUserId: of.ownerUserId,
    originHostId: of.originHostId,
    title: `Title of ${chatId}`,
    createdAt,
    updatedAt: createdAt,
    archived: true,
    archivedAt: createdAt + 1,
    threadOf: of.chatId,
    chatKind: "thread",
    pendingMove: false,
  };
}

const firstRequest = (
  parents: readonly ArchivedThreadPreviewParent[],
  view: string | null,
): PreviewArchivedThreadsRequest =>
  previewArchivedThreadsRequestSchema.parse({
    kind: "first",
    epicId: EPIC,
    hasDocReplica: false,
    view,
    parents,
  });

const continueRequest = (
  of: ArchivedThreadPreviewParent,
  view: string,
  cursor: string,
): PreviewArchivedThreadsRequest =>
  previewArchivedThreadsRequestSchema.parse({
    kind: "continue",
    epicId: EPIC,
    hasDocReplica: false,
    view,
    parent: of,
    cursor,
  });

const scopeOf = (previousView: string | null) => ({
  epicId: EPIC,
  hasDocReplica: false,
  viewerUserId: VIEWER,
  servingHostId: HOST,
  previousView,
});

const pageGroup = (
  of: ArchivedThreadPreviewParent,
  after: string | null,
  rows: readonly ArchivedThreadPreviewRow[],
  next: string | null,
) => ({ kind: "page" as const, parent: of, after, rows, next });
/** A full page: exactly three rows, newest first, so a `next` may follow. */
const threeRows = (of: ArchivedThreadPreviewParent, prefix: string) =>
  [3, 2, 1].map((n) => row(`${prefix}-${String(n)}`, of, 10 * n));
const noCertified = () => new Map<string, ArchivedThreadPreviewParent>();
const expiredGroup = (of: ArchivedThreadPreviewParent, after: string) => ({
  kind: "expired" as const,
  parent: of,
  after,
});

/** A success answer; its own view is `view-1` unless it says otherwise. */
const successView = (
  previousView: string | null,
  transition: unknown,
  groups: readonly unknown[],
  view: string,
) => ({
  kind: "pages" as const,
  ...scopeOf(previousView),
  view,
  transition,
  groups,
});
const success = (
  previousView: string | null,
  transition: unknown,
  groups: readonly unknown[],
) => successView(previousView, transition, groups, "view-1");

const bootstrap = { kind: "bootstrap" } as const;
const reset = { kind: "reset" } as const;
const delta = (invalidated: readonly ArchivedThreadPreviewParent[]) => ({
  kind: "delta" as const,
  invalidatedParents: invalidated,
});

const parses = (value: unknown) =>
  previewArchivedThreadsResponseSchema.safeParse(value).success;
const asksFirst = (parents: readonly unknown[]) =>
  previewArchivedThreadsRequestSchema.safeParse({
    kind: "first",
    epicId: EPIC,
    hasDocReplica: false,
    view: null,
    parents,
  }).success;

/** One page of the first group holding the given rows, as a first answer. */
const firstPage = (rows: readonly unknown[]) =>
  success(null, bootstrap, [
    { kind: "page", parent: PARENT_A, after: null, rows, next: null },
  ]);

describe("the archived thread preview request", () => {
  it("takes a first request of up to eight parents and a continuation of one", () => {
    const parents = Array.from(
      { length: ARCHIVED_THREAD_PREVIEW_MAX_GROUPS },
      (_, n) => parent(`bot-${String(n)}`),
    );
    expect(asksFirst(parents)).toBe(true);
    expect(asksFirst([...parents, parent("bot-9")])).toBe(false);
    expect(asksFirst([])).toBe(false);
    expect(continueRequest(PARENT_A, "view-1", "cursor-1").kind).toBe(
      "continue",
    );
  });

  it("refuses a parent named twice by its exact identity, and takes an old and a new spelling of one id", () => {
    expect(asksFirst([PARENT_A, PARENT_A])).toBe(false);
    expect(asksFirst([PARENT_A, PARENT_B])).toBe(true);
    // One bare id under two exact owners is two parents, old and new.
    expect(asksFirst([PARENT_A, { ...PARENT_A, ownerUserId: "user-2" }])).toBe(
      true,
    );
    expect(asksFirst([PARENT_A, { ...PARENT_A, originHostId: "host-9" }])).toBe(
      true,
    );
  });

  it("refuses a key it does not know and a continuation with no cursor", () => {
    expect(
      previewArchivedThreadsRequestSchema.safeParse({
        kind: "first",
        epicId: EPIC,
        hasDocReplica: false,
        view: null,
        parents: [PARENT_A],
        limit: 3,
      }).success,
    ).toBe(false);
    expect(
      previewArchivedThreadsRequestSchema.safeParse({
        kind: "continue",
        epicId: EPIC,
        hasDocReplica: false,
        view: "view-1",
        parent: PARENT_A,
      }).success,
    ).toBe(false);
  });

  it("holds an id to 256 UTF-8 bytes and a token to 2048 characters", () => {
    const astral = "\u{1D49C}";
    const fits = astral.repeat(ARCHIVED_THREAD_PREVIEW_MAX_ID_BYTES / 4);
    expect(asksFirst([{ ...PARENT_A, chatId: fits }])).toBe(true);
    expect(asksFirst([{ ...PARENT_A, chatId: `${fits}a` }])).toBe(false);

    const asksWith = (token: string) =>
      previewArchivedThreadsRequestSchema.safeParse({
        kind: "continue",
        epicId: EPIC,
        hasDocReplica: false,
        view: token,
        parent: PARENT_A,
        cursor: token,
      }).success;
    expect(asksWith("t".repeat(ARCHIVED_THREAD_PREVIEW_MAX_TOKEN_CHARS))).toBe(
      true,
    );
    expect(
      asksWith("t".repeat(ARCHIVED_THREAD_PREVIEW_MAX_TOKEN_CHARS + 1)),
    ).toBe(false);
  });

  it.each(["", "a b", "a/b", "a.b", "a+b", "é", "a\n"])(
    "refuses the unsafe token %j as a view and as a cursor",
    (token) => {
      const asks = (view: string, cursor: string) =>
        previewArchivedThreadsRequestSchema.safeParse({
          kind: "continue",
          epicId: EPIC,
          hasDocReplica: false,
          view,
          parent: PARENT_A,
          cursor,
        }).success;
      expect(asks("view-1", "cursor_1-A")).toBe(true);
      expect(asks(token, "cursor-1")).toBe(false);
      expect(asks("view-1", token)).toBe(false);
    },
  );

  it("keeps an id as it was sent, unnormalized and in any UTF-16 spelling", () => {
    const decomposed = "é";
    const parsed = firstRequest([{ ...PARENT_A, chatId: decomposed }], null);
    expect(parsed.kind === "first" && parsed.parents[0].chatId).toBe(
      decomposed,
    );
    expect(decomposed).not.toBe(decomposed.normalize("NFC"));
  });
});

describe("the archived thread preview response", () => {
  it("takes pages, an incomplete group, an expired group and an exact empty page", () => {
    const response = success(null, bootstrap, [
      pageGroup(PARENT_A, null, threeRows(PARENT_A, "a"), "next-1"),
      { kind: "incomplete", parent: PARENT_B, after: null },
      pageGroup(PARENT_C, null, [], null),
    ]);
    expect(previewArchivedThreadsResponseSchema.parse(response)).toEqual(
      response,
    );
    const continued = success("view-0", delta([]), [
      expiredGroup(PARENT_A, "cursor-1"),
    ]);
    expect(previewArchivedThreadsResponseSchema.parse(continued)).toEqual(
      continued,
    );
  });

  it("holds a page to three rows, each archived, a thread and not moving", () => {
    const rows = Array.from(
      { length: ARCHIVED_THREAD_PREVIEW_PAGE_ROWS + 1 },
      (_, n) => row(`a-${String(n)}`, PARENT_A, 100 - n),
    );
    expect(parses(firstPage(rows.slice(0, 3)))).toBe(true);
    expect(parses(firstPage(rows))).toBe(false);
    expect(parses(firstPage([{ ...rows[0], archived: false }]))).toBe(false);
    expect(parses(firstPage([{ ...rows[0], chatKind: "bot" }]))).toBe(false);
    expect(parses(firstPage([{ ...rows[0], pendingMove: true }]))).toBe(false);
    expect(parses(firstPage([{ ...rows[0], archivedAt: null }]))).toBe(true);
    expect(parses(firstPage([{ ...rows[0], visibility: "task" }]))).toBe(false);
  });

  it("holds a title to 4096 UTF-8 bytes", () => {
    const withTitle = (title: string) =>
      parses(firstPage([{ ...row("a-1", PARENT_A, 10), title }]));
    const astral = "\u{1D49C}";
    const fits = astral.repeat(ARCHIVED_THREAD_PREVIEW_MAX_TITLE_BYTES / 4);
    expect(withTitle(fits)).toBe(true);
    expect(withTitle(`${fits}a`)).toBe(false);
  });

  it.each([
    ["createdAt", -1],
    ["createdAt", 1.5],
    ["createdAt", Number.MAX_SAFE_INTEGER + 1],
    ["updatedAt", Number.MAX_SAFE_INTEGER + 1],
    ["archivedAt", Number.MAX_SAFE_INTEGER + 1],
    ["archivedAt", Number.NaN],
  ])("refuses an unsafe %s of %s", (field, value) => {
    expect(
      parses(firstPage([{ ...row("a-1", PARENT_A, 10), [field]: value }])),
    ).toBe(false);
    expect(
      parses(
        firstPage([
          { ...row("a-1", PARENT_A, 10), [field]: Number.MAX_SAFE_INTEGER },
        ]),
      ),
    ).toBe(true);
  });

  it.each(["", "a b", "é", "a/b"])(
    "refuses the unsafe token %j in a view, a cursor and a continuation",
    (token) => {
      const group = (after: string | null, next: string | null) =>
        success("view-0", delta([]), [
          pageGroup(PARENT_A, after, threeRows(PARENT_A, "a"), next),
        ]);
      expect(parses(group("cursor-1", "next-1"))).toBe(true);
      expect(parses(group(token, null))).toBe(false);
      expect(parses(group(null, token))).toBe(false);
      expect(
        parses(
          successView(
            "view-0",
            delta([]),
            [expiredGroup(PARENT_A, "c")],
            token,
          ),
        ),
      ).toBe(false);
      expect(
        parses(success(token, delta([]), [expiredGroup(PARENT_A, "cursor-1")])),
      ).toBe(false);
    },
  );

  it("takes at most 32 distinct invalidated parents, beside a group", () => {
    const invalidated = (parents: readonly ArchivedThreadPreviewParent[]) =>
      parses(
        success("view-0", delta(parents), [
          pageGroup(PARENT_A, null, [], null),
        ]),
      );
    const many = (count: number) =>
      Array.from({ length: count }, (_, n) => parent(`k-${String(n)}`));
    expect(invalidated(many(ARCHIVED_THREAD_PREVIEW_MAX_INVALIDATIONS))).toBe(
      true,
    );
    expect(
      invalidated(many(ARCHIVED_THREAD_PREVIEW_MAX_INVALIDATIONS + 1)),
    ).toBe(false);
    expect(invalidated([PARENT_B, PARENT_B])).toBe(false);
    // An answer with no group is not an answer.
    expect(parses(success("view-0", delta(many(32)), []))).toBe(false);
  });

  it("moves the view only as its transition says", () => {
    const group = [pageGroup(PARENT_A, null, [], null)];
    // A bootstrap has no prior view; every other transition has one.
    expect(parses(success(null, bootstrap, group))).toBe(true);
    expect(parses(success("view-0", bootstrap, group))).toBe(false);
    expect(parses(success(null, reset, group))).toBe(false);
    expect(parses(success(null, delta([]), group))).toBe(false);
    // A reset or a delta with an invalidation names a new view; an empty
    // delta may keep the one it had.
    expect(parses(successView("view-0", reset, group, "view-0"))).toBe(false);
    expect(parses(successView("view-0", reset, group, "view-1"))).toBe(true);
    expect(
      parses(successView("view-0", delta([PARENT_B]), group, "view-0")),
    ).toBe(false);
    expect(
      parses(successView("view-0", delta([PARENT_B]), group, "view-1")),
    ).toBe(true);
    expect(parses(successView("view-0", delta([]), group, "view-0"))).toBe(
      true,
    );
  });

  it("names an unavailable answer by its reason and the asked groups, with no view", () => {
    const unavailable = {
      kind: "unavailable",
      ...scopeOf(null),
      reason: "byte-limit",
      groups: [{ parent: PARENT_A, after: null }],
    };
    expect(previewArchivedThreadsResponseSchema.parse(unavailable)).toEqual(
      unavailable,
    );
    for (const reason of ["transient", "incomplete"]) {
      expect(parses({ ...unavailable, reason })).toBe(true);
    }
    expect(parses({ ...unavailable, view: "view-1" })).toBe(false);
    expect(parses({ ...unavailable, reason: "forbidden" })).toBe(false);
    expect(parses({ ...unavailable, groups: [] })).toBe(false);
  });

  it("answers one continuation under a prior view, or distinct first pages", () => {
    const rows = [row("a-1", PARENT_A, 10)];
    // Two groups cannot carry a cursor; a cursor needs the view it continues.
    expect(
      parses(
        success("view-0", delta([]), [
          pageGroup(PARENT_A, "cursor-1", rows, null),
          pageGroup(PARENT_B, null, [], null),
        ]),
      ),
    ).toBe(false);
    expect(
      parses(
        success(null, bootstrap, [pageGroup(PARENT_A, "cursor-1", rows, null)]),
      ),
    ).toBe(false);
    expect(
      parses(
        success("view-0", delta([]), [
          pageGroup(PARENT_A, "cursor-1", rows, null),
        ]),
      ),
    ).toBe(true);
    // A parent answered twice by its exact identity is refused, empty or not.
    expect(
      parses(
        success(null, bootstrap, [
          pageGroup(PARENT_A, null, [], null),
          pageGroup(PARENT_A, null, [], null),
        ]),
      ),
    ).toBe(false);
    expect(
      parses(
        success(null, bootstrap, [
          { kind: "incomplete", parent: PARENT_A, after: null },
          { kind: "incomplete", parent: PARENT_A, after: null },
        ]),
      ),
    ).toBe(false);
  });

  it("answers an old spelling of an id as incomplete beside a new page, and never two certified pages of one id", () => {
    const old = { ...PARENT_A, ownerUserId: "user-0" };
    const incompleteOld = { kind: "incomplete", parent: old, after: null };
    expect(
      parses(
        success(null, bootstrap, [
          incompleteOld,
          pageGroup(PARENT_A, null, [], null),
        ]),
      ),
    ).toBe(true);
    // Two pages of the same bare id are two certifications of it, even empty.
    expect(
      parses(
        success(null, bootstrap, [
          pageGroup(old, null, [], null),
          pageGroup(PARENT_A, null, [], null),
        ]),
      ),
    ).toBe(false);
    expect(
      parses(
        success(null, bootstrap, [
          pageGroup(old, null, [row("o-1", old, 10)], null),
          pageGroup(PARENT_A, null, threeRows(PARENT_A, "a"), "next-1"),
        ]),
      ),
    ).toBe(false);
  });

  it("refuses a continuation that has no rows to continue from or stands still", () => {
    const full = threeRows(PARENT_A, "a");
    const group = (
      after: string | null,
      next: string | null,
      among: readonly ArchivedThreadPreviewRow[],
    ) =>
      parses(
        success("view-0", delta([]), [pageGroup(PARENT_A, after, among, next)]),
      );
    expect(group("cursor-1", "next-1", full)).toBe(true);
    expect(group("cursor-1", "next-1", [])).toBe(false);
    expect(group("cursor-1", "cursor-1", full)).toBe(false);
    // A cursor follows a full page only; a short page is the end.
    expect(group("cursor-1", "next-1", full.slice(0, 1))).toBe(false);
    expect(group("cursor-1", "next-1", full.slice(0, 2))).toBe(false);
    expect(group("cursor-1", null, full.slice(0, 1))).toBe(true);
    expect(group("cursor-1", null, full.slice(0, 2))).toBe(true);
    expect(group("cursor-1", null, [])).toBe(true);
    expect(group("cursor-1", null, full)).toBe(true);
  });

  it("refuses a row of another parent, another owner or host, or a repeated id, in any group", () => {
    const pages = (groups: readonly unknown[]) =>
      parses(success(null, bootstrap, groups));
    const own = pageGroup(PARENT_A, null, [row("a-1", PARENT_A, 10)], null);
    expect(pages([own])).toBe(true);
    // A row that is another parent's thread, or under another owner or host.
    const foreign = (override: object) =>
      pages([
        pageGroup(
          PARENT_A,
          null,
          [{ ...row("a-1", PARENT_A, 10), ...override }],
          null,
        ),
      ]);
    expect(foreign({ threadOf: "bot-b" })).toBe(false);
    expect(foreign({ ownerUserId: "user-2" })).toBe(false);
    expect(foreign({ originHostId: "host-2" })).toBe(false);
    // The same id in two groups, or twice in one, or as a certified parent.
    const sibling = pageGroup(PARENT_B, null, [row("a-1", PARENT_B, 10)], null);
    expect(pages([own, sibling])).toBe(false);
    expect(
      pages([
        pageGroup(
          PARENT_A,
          null,
          [row("a-1", PARENT_A, 10), row("a-1", PARENT_A, 10)],
          null,
        ),
      ]),
    ).toBe(false);
    expect(
      pages([
        pageGroup(PARENT_A, null, [row("bot-b", PARENT_A, 10)], null),
        pageGroup(PARENT_B, null, [], null),
      ]),
    ).toBe(false);
  });

  it("fits one mebibyte at its largest, in the worst JSON spelling", () => {
    // Every id is 256 one-byte control characters, six bytes each as `\\u0001`
    // on the wire, and made unique by its last three characters, which are
    // controls too. Codes U+0010–U+001F all use six-character JSON escapes.
    const ID_JSON_BYTES = 6 * ARCHIVED_THREAD_PREVIEW_MAX_ID_BYTES + 2;
    const TITLE_JSON_BYTES = 6 * ARCHIVED_THREAD_PREVIEW_MAX_TITLE_BYTES + 2;
    const TOKEN_JSON_BYTES = ARCHIVED_THREAD_PREVIEW_MAX_TOKEN_CHARS + 2;
    const ids: string[] = [];
    const control = (serial: number) => {
      const suffix = Array.from(serial.toString(16).padStart(3, "0"), (digit) =>
        String.fromCharCode(0x10 + Number.parseInt(digit, 16)),
      ).join("");
      const id = `${"\u0001".repeat(ARCHIVED_THREAD_PREVIEW_MAX_ID_BYTES - suffix.length)}${suffix}`;
      ids.push(id);
      return id;
    };
    let serial = 0;
    const fresh = () => control(serial++);
    const identity = (): ArchivedThreadPreviewParent => ({
      chatId: fresh(),
      ownerUserId: fresh(),
      originHostId: fresh(),
    });
    const token = (tag: string) =>
      `${"t".repeat(ARCHIVED_THREAD_PREVIEW_MAX_TOKEN_CHARS - tag.length)}${tag}`;
    const title = "\u0000".repeat(ARCHIVED_THREAD_PREVIEW_MAX_TITLE_BYTES);
    expect(utf8ByteLength(title)).toBe(ARCHIVED_THREAD_PREVIEW_MAX_TITLE_BYTES);
    expect(JSON.stringify(title).length).toBe(TITLE_JSON_BYTES);

    // Eight first pages of three rows: only a single continuation can carry
    // an `after`, so all eight are after nothing.
    const parents = Array.from(
      { length: ARCHIVED_THREAD_PREVIEW_MAX_GROUPS },
      identity,
    );
    const groups = parents.map((of, g) =>
      pageGroup(
        of,
        null,
        Array.from({ length: ARCHIVED_THREAD_PREVIEW_PAGE_ROWS }, (_, r) => ({
          ...row(fresh(), of, Number.MAX_SAFE_INTEGER - r),
          title,
          archivedAt: Number.MAX_SAFE_INTEGER,
        })),
        token(`n${String(g)}`),
      ),
    );
    const invalidated = Array.from(
      { length: ARCHIVED_THREAD_PREVIEW_MAX_INVALIDATIONS },
      identity,
    );
    const epicId = fresh();
    const viewerUserId = fresh();
    const servingHostId = fresh();
    const previous = token("previous");
    const answer = {
      kind: "pages" as const,
      epicId,
      hasDocReplica: false,
      viewerUserId,
      servingHostId,
      previousView: previous,
      view: token("view"),
      transition: delta(invalidated),
      groups,
    };
    const result = previewArchivedThreadsResponseSchema.parse(answer);
    const frame = hostResponseFrameSchema.parse({
      kind: "response",
      requestId: fresh(),
      method: "epic.previewArchivedThreads",
      schemaVersion: { major: 1, minor: 0 },
      result,
      error: null,
    });

    // Every id is unique and escapes to its full six bytes a character.
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => JSON.stringify(id).length === ID_JSON_BYTES)).toBe(
      true,
    );
    // The result holds, as ids, three per parent of a group and of an
    // invalidation, four a row, and the three of the scope; each of its 24
    // titles, 8 next cursors and 2 views is at its widest too. The count is
    // a floor: the keys, numbers and brackets come on top of it.
    const idsInResult =
      3 * (groups.length + invalidated.length) +
      4 * groups.length * ARCHIVED_THREAD_PREVIEW_PAGE_ROWS +
      3;
    expect(idsInResult).toBe(219);
    const floor =
      idsInResult * ID_JSON_BYTES +
      groups.length * ARCHIVED_THREAD_PREVIEW_PAGE_ROWS * TITLE_JSON_BYTES +
      (groups.length + 2) * TOKEN_JSON_BYTES;
    expect(floor).toBe(947_194);
    const bytes = utf8ByteLength(JSON.stringify(result));
    expect(bytes).toBeGreaterThanOrEqual(floor);
    expect(bytes).toBeLessThanOrEqual(ARCHIVED_THREAD_PREVIEW_REPLY_MAX_BYTES);
    expect(utf8ByteLength(JSON.stringify(frame))).toBeLessThanOrEqual(
      MAX_FRAME_BYTES,
    );
    // And it pairs: the invalidated parents are scoped to the view.
    const request = previewArchivedThreadsRequestSchema.parse({
      kind: "first",
      epicId,
      hasDocReplica: false,
      view: previous,
      parents,
    });
    expect(
      previewArchivedThreadsAnswerForRequest(request, answer, {
        viewerUserId,
        servingHostId,
        currentView: previous,
        requestGeneration: 1,
        currentGeneration: 1,
        knownParents: invalidated,
        certifiedParents: noCertified(),
      }),
    ).toEqual(result);
  });
});

describe("pairing a preview answer with its request", () => {
  const asked = firstRequest([PARENT_A, PARENT_B], null);
  // A page holds three rows when a cursor follows it, one when it is the end.
  const pageWith = (
    of: ArchivedThreadPreviewParent,
    prefix: string,
    next: string | null,
  ) =>
    pageGroup(
      of,
      null,
      next === null ? [row(`${prefix}-3`, of, 30)] : threeRows(of, prefix),
      next,
    );
  const bothPages = (nextA: string | null, nextB: string | null) => [
    pageWith(PARENT_A, "a", nextA),
    pageWith(PARENT_B, "b", nextB),
  ];
  const authorityFor = (request: PreviewArchivedThreadsRequest) => ({
    viewerUserId: VIEWER,
    servingHostId: HOST,
    currentView: request.view,
    requestGeneration: 3,
    currentGeneration: 3,
    knownParents: KNOWN,
    certifiedParents: noCertified(),
  });
  const pairWith = (
    request: PreviewArchivedThreadsRequest,
    value: unknown,
    authority: ArchivedThreadPreviewAuthority,
  ) => previewArchivedThreadsAnswerForRequest(request, value, authority);
  const pair = (request: PreviewArchivedThreadsRequest, value: unknown) =>
    pairWith(request, value, authorityFor(request));
  const continuing = continueRequest(PARENT_A, "view-0", "cursor-1");

  it("returns an answer that holds the asked groups, in order, under the asked scope", () => {
    const answer = success(null, bootstrap, bothPages("next-a", "next-b"));
    expect(pair(asked, answer)).toEqual(answer);
    // The host names the view it likes: it need not echo any of ours.
    const renamed = successView(
      null,
      bootstrap,
      bothPages(null, null),
      "view-9",
    );
    expect(pair(asked, renamed)).toEqual(renamed);
  });

  it.each([
    ["the task", { epicId: "epic-2" }],
    ["the replica mode", { hasDocReplica: true }],
    ["the viewer", { viewerUserId: "user-2" }],
    ["the serving host", { servingHostId: "host-2" }],
  ])("refuses an answer under another %s", (_name, scope) => {
    const answer = {
      ...success(null, bootstrap, bothPages("next-a", "next-b")),
      ...scope,
    };
    expect(pair(asked, answer)).toBeNull();
  });

  it("refuses an answer whose prior view is not the request's, or the view now held", () => {
    // The answer says it follows view-0; the request asked from nothing.
    const followed = success("view-0", delta([]), bothPages(null, null));
    expect(pair(asked, followed)).toBeNull();
    // The request carries view-0, but the client now holds view-1.
    const resumed = firstRequest([PARENT_A, PARENT_B], "view-0");
    expect(pair(resumed, followed)).toEqual(followed);
    expect(
      pairWith(resumed, followed, {
        ...authorityFor(resumed),
        currentView: "view-1",
      }),
    ).toBeNull();
    expect(
      pairWith(asked, success(null, bootstrap, bothPages(null, null)), {
        ...authorityFor(asked),
        currentView: "view-1",
      }),
    ).toBeNull();
  });

  it("refuses an answer from an older generation, and one for another viewer or host", () => {
    const answer = success(null, bootstrap, bothPages(null, null));
    expect(
      pairWith(asked, answer, {
        ...authorityFor(asked),
        requestGeneration: 2,
        currentGeneration: 3,
      }),
    ).toBeNull();
    expect(
      pairWith(asked, answer, {
        ...authorityFor(asked),
        viewerUserId: "user-2",
      }),
    ).toBeNull();
    expect(
      pairWith(asked, answer, {
        ...authorityFor(asked),
        servingHostId: "host-2",
      }),
    ).toBeNull();
  });

  it("refuses groups that are out of order, short, long, or about another parent", () => {
    const [a, b] = bothPages(null, null);
    expect(pair(asked, success(null, bootstrap, [b, a]))).toBeNull();
    expect(pair(asked, success(null, bootstrap, [a]))).toBeNull();
    expect(
      pair(
        asked,
        success(null, bootstrap, [a, b, pageGroup(PARENT_C, null, [], null)]),
      ),
    ).toBeNull();
    expect(
      pair(
        asked,
        success(null, bootstrap, [
          a,
          pageGroup(PARENT_C, null, [row("c-1", PARENT_C, 5)], null),
        ]),
      ),
    ).toBeNull();
  });

  it("refuses a group answered after another cursor than the one asked", () => {
    const answer = (after: string) =>
      success("view-0", delta([]), [
        pageGroup(PARENT_A, after, [row("a-1", PARENT_A, 10)], null),
      ]);
    expect(pair(continuing, answer("cursor-1"))).toEqual(answer("cursor-1"));
    expect(pair(continuing, answer("cursor-2"))).toBeNull();
    expect(
      pair(
        continuing,
        success("view-0", delta([]), [
          pageGroup(PARENT_B, "cursor-1", [row("b-1", PARENT_B, 10)], null),
        ]),
      ),
    ).toBeNull();
  });

  it("takes invalidations of the view's known parents and of the asked ones only", () => {
    const groups = [expiredGroup(PARENT_A, "cursor-1")];
    expect(
      pair(continuing, success("view-0", delta([PARENT_A, PARENT_C]), groups)),
    ).not.toBeNull();
    expect(
      pair(
        continuing,
        success("view-0", delta([parent("bot-unknown")]), groups),
      ),
    ).toBeNull();
    // Scope is the known parents plus the asked ones: with none known, the
    // asked parent is still in scope, and another is not.
    const none = { ...authorityFor(continuing), knownParents: [] };
    expect(
      pairWith(continuing, success("view-0", delta([PARENT_A]), groups), none),
    ).not.toBeNull();
    expect(
      pairWith(continuing, success("view-0", delta([PARENT_C]), groups), none),
    ).toBeNull();
  });

  it("scopes an invalidation to the exact parent, an old or a new version under one id", () => {
    const old = { ...PARENT_A, ownerUserId: "user-0" };
    const groups = [expiredGroup(PARENT_A, "cursor-1")];
    const authority = { ...authorityFor(continuing), knownParents: [old] };
    // The known old version of bot-a is in scope, as is the asked new one.
    expect(
      pairWith(
        continuing,
        success("view-0", delta([old, PARENT_A]), groups),
        authority,
      ),
    ).not.toBeNull();
    // Another spelling of the same id that nobody holds or asked is not.
    expect(
      pairWith(
        continuing,
        success(
          "view-0",
          delta([{ ...PARENT_A, originHostId: "host-9" }]),
          groups,
        ),
        authority,
      ),
    ).toBeNull();
  });

  describe("a new exact parent for an id the client has certified", () => {
    const old = { ...PARENT_A, ownerUserId: "user-0" };
    const resumed = firstRequest([PARENT_A], "view-0");
    const page = [pageGroup(PARENT_A, null, [], null)];
    const authority = (
      known: readonly ArchivedThreadPreviewParent[],
      certified: readonly ArchivedThreadPreviewParent[],
    ) => ({
      ...authorityFor(resumed),
      knownParents: known,
      certifiedParents: new Map(certified.map((held) => [held.chatId, held])),
    });

    it.each([
      ["withdraws the old one", delta([old]), true],
      ["withdraws the old one and the new", delta([old, PARENT_A]), true],
      ["resets", reset, true],
      ["leaves the old one standing", delta([]), false],
      ["withdraws only the new one", delta([PARENT_A]), false],
      ["withdraws another parent", delta([PARENT_B]), false],
    ])(
      "takes a page of the new one only if the view %s",
      (_name, transition, accepted) => {
        const answer = success("view-0", transition, page);
        const paired = pairWith(
          resumed,
          answer,
          authority([old, PARENT_A, PARENT_B], [old]),
        );
        expect(paired).toEqual(accepted ? answer : null);
      },
    );

    it("takes it with no certified old one: fresh, unchanged, or an old one known but not certified", () => {
      // Fresh: nothing held, so nothing to withdraw.
      const fresh = firstRequest([PARENT_A], null);
      const bootstrapped = success(null, bootstrap, page);
      expect(pair(fresh, bootstrapped)).toEqual(bootstrapped);
      // The same exact parent certified before: the id has not changed hands.
      const unchanged = success("view-0", delta([]), page);
      expect(
        pairWith(resumed, unchanged, authority([PARENT_A], [PARENT_A])),
      ).toEqual(unchanged);
      // The old one was known only as an incomplete group: it was never
      // certified, so a new page needs no withdrawal.
      expect(pairWith(resumed, unchanged, authority([old], []))).toEqual(
        unchanged,
      );
    });
  });

  it("takes a thread that reuses the id of a certified bot only if the view withdraws that bot or resets", () => {
    // Bot x was certified as a parent of the view; B now returns a thread with
    // the same bare id, under B's own owner and origin.
    const botX = parent("bot-x");
    const resumed = firstRequest([PARENT_B], "view-0");
    const answer = (transition: unknown) =>
      success("view-0", transition, [
        pageGroup(PARENT_B, null, [row("bot-x", PARENT_B, 10)], null),
      ]);
    const authority = (
      known: readonly ArchivedThreadPreviewParent[],
      certified: readonly ArchivedThreadPreviewParent[],
    ) => ({
      ...authorityFor(resumed),
      knownParents: [PARENT_B, ...known],
      certifiedParents: new Map(certified.map((held) => [held.chatId, held])),
    });
    const held = authority([botX], [botX]);

    // Nothing withdrawn: the view would hold bot x and a thread x at once.
    expect(pairWith(resumed, answer(delta([])), held)).toBeNull();
    // Withdrawn, or the whole view replaced: the thread takes the id.
    expect(pairWith(resumed, answer(delta([botX])), held)).toEqual(
      answer(delta([botX])),
    );
    expect(pairWith(resumed, answer(reset), held)).toEqual(answer(reset));
    // Another version of x, known as well, is not the certified one.
    const otherX = { ...botX, ownerUserId: "user-0" };
    expect(
      pairWith(
        resumed,
        answer(delta([otherX])),
        authority([botX, otherX], [botX]),
      ),
    ).toBeNull();
    // A bot x known but never certified does not block the thread.
    expect(pairWith(resumed, answer(delta([])), authority([botX], []))).toEqual(
      answer(delta([])),
    );
  });

  it("expires a continuation a reset or its own invalidation cuts, and keeps an unrelated one", () => {
    const rows = [row("a-1", PARENT_A, 10)];
    const live = [pageGroup(PARENT_A, "cursor-1", rows, null)];
    const cut = [expiredGroup(PARENT_A, "cursor-1")];
    // A reset leaves no installable continuation: only an expiry answers.
    expect(pair(continuing, success("view-0", reset, live))).toBeNull();
    expect(pair(continuing, success("view-0", reset, cut))).not.toBeNull();
    // The group's own invalidation does the same.
    expect(
      pair(continuing, success("view-0", delta([PARENT_A]), live)),
    ).toBeNull();
    expect(
      pair(continuing, success("view-0", delta([PARENT_A]), cut)),
    ).not.toBeNull();
    // Another parent's invalidation leaves this continuation as it was.
    expect(
      pair(continuing, success("view-0", delta([PARENT_C]), live)),
    ).not.toBeNull();
  });

  it("returns an unavailable answer for the asked groups, and an empty page is another thing", () => {
    const unavailable = {
      kind: "unavailable",
      ...scopeOf(null),
      reason: "transient",
      groups: [
        { parent: PARENT_A, after: null },
        { parent: PARENT_B, after: null },
      ],
    };
    expect(pair(asked, unavailable)).toEqual(unavailable);
    expect(
      pair(asked, {
        ...unavailable,
        groups: [{ parent: PARENT_A, after: null }],
      }),
    ).toBeNull();
    expect(
      pair(asked, {
        ...unavailable,
        groups: unavailable.groups.slice().reverse(),
      }),
    ).toBeNull();
    // Empty pages answer exactly that: a view, and nothing to retry.
    const empty = success(null, bootstrap, [
      pageGroup(PARENT_A, null, [], null),
      pageGroup(PARENT_B, null, [], null),
    ]);
    expect(pair(asked, empty)).toEqual(empty);
  });

  it("orders rows newest first and, on a tie, by the id's UTF-16 code units", () => {
    // U+1D49C is the pair D835 DC9C in UTF-16, which sorts before U+FF5E by
    // code unit though after it by code point.
    const astral = "\u{1D49C}";
    const bmp = "～";
    const request = firstRequest([PARENT_A], null);
    const rows = (ids: readonly string[]) =>
      success(null, bootstrap, [
        pageGroup(
          PARENT_A,
          null,
          ids.map((id) => row(id, PARENT_A, 50)),
          null,
        ),
      ]);
    expect(pair(request, rows([astral, bmp]))).not.toBeNull();
    expect(pair(request, rows([bmp, astral]))).toBeNull();
    const oldestFirst = success(null, bootstrap, [
      pageGroup(
        PARENT_A,
        null,
        [row("a-old", PARENT_A, 10), row("a-new", PARENT_A, 20)],
        null,
      ),
    ]);
    expect(pair(request, oldestFirst)).toBeNull();
  });
});
