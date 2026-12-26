/**
 * Edits the server never answered, placed in the document another server
 * serves. Where the served block still matches the writer's base, the edit
 * applies in place — deletions included. Where the served block differs from
 * the base, only an insertion at a known gap may change it. Other typing
 * stands in its own block and a deletion alone leaves it as it is.
 */
import { updateYFragment } from "@tiptap/y-tiptap";
import { expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { artifactReplaySchema } from "@/stores/epics/open-epic/runtime/worker/artifact-replay-schema";
import { stageArtifactBodyReplay } from "@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay";

import type { BodyBlockTarget } from "../place-uncovered-body-changes";

interface Json {
  readonly type: string;
  readonly text?: string;
  readonly attrs?: Readonly<Record<string, unknown>>;
  readonly marks?: readonly Json[];
  readonly content?: readonly Json[];
}
type Part = Json | string;
type Edit = readonly Json[] | ((body: Y.XmlFragment) => void);

const KEY = "unanswered-body";
const BODY = artifactBodyFragmentName(KEY);

const node = (
  type: string,
  attrs: Json["attrs"],
  content: readonly Part[],
) => ({
  type,
  ...(attrs === undefined ? {} : { attrs }),
  content: content.map((part) =>
    typeof part === "string" ? { type: "text", text: part } : part,
  ),
});
const line = (...parts: readonly Part[]): Json =>
  node("paragraph", undefined, parts);
const heading = (level: number, text: string): Json =>
  node("heading", { level }, [text]);
const code = (language: string, text: string): Json =>
  node("codeBlock", { language }, [text]);
const task = (checked: boolean, ...parts: readonly Part[]): Json =>
  node("taskItem", { checked }, [line(...parts)]);
const tasks = (...items: readonly Json[]): Json =>
  node("taskList", undefined, items);
const bullet = (...parts: readonly Json[]): Json =>
  node("bulletList", undefined, [node("listItem", undefined, parts)]);
const bullets = (...items: readonly (readonly Json[])[]): Json =>
  node(
    "bulletList",
    undefined,
    items.map((parts) => node("listItem", undefined, parts)),
  );
const tableRow = (...cells: readonly Part[]): Json =>
  node(
    "tableRow",
    undefined,
    cells.map((cell) => node("tableCell", undefined, [line(cell)])),
  );
const table = (...rows: readonly Json[]): Json =>
  node("table", undefined, rows);
const mention = (id: string): Json => ({
  type: "mention",
  attrs: { id, label: id },
});
const image = (src: string): Json => ({ type: "image", attrs: { src } });
const preview = (htmlContent: string): Json => ({
  type: "uiPreviewBlock",
  attrs: { htmlContent },
});
const bold = (text: string): Json => ({
  type: "text",
  text,
  marks: [{ type: "bold" }],
});
const link = (text: string): Json => ({
  type: "text",
  text,
  marks: [{ type: "link", attrs: { href: "https://example.com" } }],
});
const br: Json = { type: "hardBreak" };

/** The editor's own way of writing what it shows into the document. */
function write(doc: Y.Doc, content: readonly Json[]): void {
  const meta = { mapping: new Map(), isOMark: new Map() };
  doc.transact(() =>
    updateYFragment(
      doc,
      doc.getXmlFragment(BODY),
      artifactReplaySchema.nodeFromJSON({ type: "doc", content }),
      meta,
    ),
  );
}

function documentWith(content: readonly Json[]): Y.Doc {
  const doc = new Y.Doc();
  onTestFinished(() => doc.destroy());
  write(doc, content);
  return doc;
}

/** What placing `edit` of `base` in the server's `served` writes, and the body. */
function place(
  base: readonly Json[],
  edit: Edit,
  served: readonly Json[],
): { readonly body: string; readonly update: Uint8Array | null } {
  const local = documentWith(base);
  const baseUpdate = Y.encodeStateAsUpdate(local);
  if (typeof edit === "function")
    local.transact(() => edit(local.getXmlFragment(BODY)));
  else write(local, edit);
  const server = documentWith(served);
  const result = stageArtifactBodyReplay(
    KEY,
    server,
    {
      baseUpdate,
      localUpdate: Y.encodeStateAsUpdate(local),
      sourceDocGuid: local.guid,
      includedLocalSequence: 1,
    },
    {
      previous: new Map(),
      translated: new Map(),
      unanswered: {
        all: Y.createDeleteSet(),
        skippedDeletes: new Set(),
        takenBack: Y.createDeleteSet(),
      },
      client: undefined,
      served: undefined,
    },
  );
  if (result.kind !== "placed") throw new Error("expected it to be placed");
  return {
    body: server.getXmlFragment(BODY).toJSON(),
    update: result.update,
  };
}

/** The body after `edit` of `base` was placed in the server's `served`. */
const placed = (
  base: readonly Json[],
  edit: Edit,
  served: readonly Json[],
): string => place(base, edit, served).body;

function deletesNothing(update: Uint8Array | null): boolean {
  return update !== null && Y.decodeUpdate(update).ds.clients.size === 0;
}

/** How a document of `content` reads. */
const reads = (...content: readonly Json[]): string =>
  documentWith(content).getXmlFragment(BODY).toJSON();

/** Puts `replacement` in as a new item where the first line's second was. */
const replaceInline =
  (replacement: Json) =>
  (body: Y.XmlFragment): void => {
    const paragraph = body.get(0);
    if (!(paragraph instanceof Y.XmlElement))
      throw new Error("expected a line");
    const item = new Y.XmlElement(replacement.type);
    for (const [key, value] of Object.entries(replacement.attrs ?? {}))
      item.setAttribute(key, String(value));
    paragraph.delete(1, 1);
    paragraph.insert(1, [item]);
  };

/** Deletes `count` characters of the first line's text and types `text` there. */
const typeOver =
  (at: number, count: number, text: string) =>
  (body: Y.XmlFragment): void => {
    const paragraph = body.get(0);
    const leaf = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
    if (!(leaf instanceof Y.XmlText)) throw new Error("expected text");
    leaf.delete(at, count);
    leaf.insert(at, text);
  };

const A = mention("A");
const B = mention("B");

it.each<{ name: string; base: Json[]; edit: Edit; body: Json[] }>([
  {
    name: "a mention deleted and another put in",
    base: [line("see ", A, " ok")],
    edit: replaceInline(B),
    body: [line("see ", B, " ok")],
  },
  {
    name: "a line break swapped for a mention",
    base: [line("see", br, "ok")],
    edit: [line("see", B, "ok")],
    body: [line("see", B, "ok")],
  },
  {
    name: "a mention swapped for a line break",
    base: [line("see", A, "ok")],
    edit: [line("see", br, "ok")],
    body: [line("see", br, "ok")],
  },
  {
    name: "a mention changed and a word deleted",
    base: [line("see it ", A, " ok")],
    edit: [line("see ", B, " ok")],
    body: [line("see ", B, " ok")],
  },
  {
    name: "a word made bold and another deleted",
    base: [line("one two three")],
    edit: [line("one ", bold("three"))],
    body: [line("one ", bold("three"))],
  },
  {
    name: "a heading's level changed and a word deleted",
    base: [heading(1, "one two")],
    edit: [heading(2, "one")],
    body: [heading(2, "one")],
  },
  {
    name: "a code block's language changed and a word deleted",
    base: [code("js", "one two")],
    edit: [code("ts", "one")],
    body: [code("ts", "one")],
  },
  {
    name: "a task ticked and a word in it deleted",
    base: [tasks(task(false, "buy milk now"), task(false, "rest"))],
    edit: [tasks(task(true, "buy milk"), task(false, "rest"))],
    body: [tasks(task(true, "buy milk"), task(false, "rest"))],
  },
])(
  "applies $name in place when the served block is unchanged",
  ({ base, edit, body }) => {
    expect(placed(base, edit, base)).toBe(reads(...body));
  },
);

it("ticks the task that someone else added a word to", () => {
  expect(
    placed(
      [tasks(task(false, "buy milk now"))],
      [tasks(task(true, "buy milk"))],
      [tasks(task(false, "buy milk now please"))],
    ),
  ).toBe(reads(tasks(task(true, "buy milk now please"))));
});

it.each<{ name: string; base: Json[]; edit: Edit; body: Json[] }>([
  {
    name: "one mention changed into another",
    base: [line("see ", A, " ok")],
    edit: [line("see ", B, " ok")],
    body: [line("see ", B, " ok")],
  },
  {
    name: "one image changed into another",
    base: [image("A")],
    edit: [image("B")],
    body: [image("B")],
  },
  {
    name: "an image changed in a list item",
    base: [bullet(line("one"), image("A"))],
    edit: [bullet(line("one"), image("B"))],
    body: [bullet(line("one"), image("B"))],
  },
  {
    name: "a preview changed",
    base: [preview("A")],
    edit: [preview("B")],
    body: [preview("B")],
  },
  {
    name: "only a word made bold",
    base: [line("one two")],
    edit: [line("one ", bold("two"))],
    body: [line("one ", bold("two"))],
  },
  {
    name: "only a tick",
    base: [tasks(task(false, "buy milk"))],
    edit: [tasks(task(true, "buy milk"))],
    body: [tasks(task(true, "buy milk"))],
  },
  {
    name: "a tick and a word typed on",
    base: [tasks(task(false, "buy milk"))],
    edit: [tasks(task(true, "buy milk now"))],
    body: [tasks(task(true, "buy milk now"))],
  },
  {
    name: "a tick beside a word deleted in another task",
    base: [tasks(task(false, "buy milk"), task(false, "rest well"))],
    edit: [tasks(task(true, "buy milk"), task(false, "rest"))],
    body: [tasks(task(true, "buy milk"), task(false, "rest"))],
  },
])("places $name once", ({ base, edit, body }) => {
  expect(placed(base, edit, base)).toBe(reads(...body));
});

it.each<{ name: string; base: Json[]; edit: Json[] }>([
  {
    name: "a word",
    base: [line("one two", bold("three"))],
    edit: [line("one", bold("three"))],
  },
  {
    name: "the only bold word",
    base: [line("one ", bold("two"), " three")],
    edit: [line("one  three")],
  },
  {
    name: "part of a bold phrase",
    base: [line("one ", bold("two three"))],
    edit: [line("one ", bold("two"))],
  },
  {
    name: "a mention",
    base: [line("see ", A, " ok")],
    edit: [line("see  ok")],
  },
  {
    name: "a word before a bold one that starts the same",
    base: [line("one two ", bold("three"))],
    edit: [line("one ", bold("three"))],
  },
  {
    name: "part of a link",
    base: [line("see ", link("the whole page"), " ok")],
    edit: [line("see ", link("the page"), " ok")],
  },
])(
  "applies deleting $name when the served block is unchanged",
  ({ base, edit }) => {
    expect(placed(base, edit, base)).toBe(reads(...edit));
  },
);

it.each<{ name: string; base: Json[]; edit: Json[] }>([
  {
    name: "a word made bold and another deleted",
    base: [line("one two three")],
    edit: [line("one ", bold("three"))],
  },
  {
    name: "a heading's level changed and a word deleted",
    base: [heading(1, "one two")],
    edit: [heading(2, "one")],
  },
  {
    name: "a mention changed and a word deleted",
    base: [line("see it ", A, " ok")],
    edit: [line("see ", B, " ok")],
  },
  {
    name: "a task ticked and a word in it deleted",
    base: [tasks(task(false, "buy milk now"))],
    edit: [tasks(task(true, "buy milk"))],
  },
])("leaves $name once where the server has it already", ({ base, edit }) => {
  expect(placed(base, edit, edit)).toBe(reads(...edit));
});

it.each([
  {
    name: "left as it was (deletes in the unchanged paragraph)",
    served: "buy milk now",
    expected: "buy milk",
  },
  {
    name: "added a word to (keeps their edited paragraph)",
    served: "buy milk now please",
    expected: "buy milk now please",
  },
])(
  "leaves a task once that someone else ticked too and $name",
  ({ served, expected }) => {
    expect(
      placed(
        [tasks(task(false, "buy milk now"))],
        [tasks(task(true, "buy milk"))],
        [tasks(task(true, served))],
      ),
    ).toBe(reads(tasks(task(true, expected))));
  },
);

it("places a typed letter although the server's line reads the same", () => {
  const edit = [line("one ", bold("three"), "!")];
  expect(placed([line("one two three")], edit, edit)).toBe(
    reads(...edit, ...edit),
  );
});

const known = line("alpha zwei one");

it.each<{ name: string; base: Json[]; edit: Json[] }>([
  {
    name: "in the middle",
    base: [known],
    edit: [line("alpha zwei Zug one")],
  },
  {
    name: "at the start",
    base: [known],
    edit: [line("Zug alpha zwei one")],
  },
  {
    name: "at the end",
    base: [known],
    edit: [line("alpha zwei one Zug")],
  },
  {
    name: "in the middle of another word",
    base: [known],
    edit: [line("alpha zwZugei one")],
  },
  {
    name: "in the second of two equal lines",
    base: [known, known],
    edit: [known, line("alpha zwei Zug one")],
  },
  {
    name: "in the first of two equal lines",
    base: [known, known],
    edit: [line("alpha zwei Zug one"), known],
  },
  {
    name: "in an empty line",
    base: [line("above"), line(), line("below")],
    edit: [line("above"), line("Zug"), line("below")],
  },
  {
    name: "before a bold word",
    base: [line("alpha ", bold("zwei"), " one")],
    edit: [line("alpha Zug ", bold("zwei"), " one")],
  },
  {
    name: "in a bold word",
    base: [line("alpha ", bold("zwei"), " one")],
    edit: [line("alpha ", bold("zwZugei"), " one")],
  },
  {
    name: "in bold in the middle",
    base: [known],
    edit: [line("alpha zwei ", bold("Zug"), " one")],
  },
  {
    name: "before a mention",
    base: [line("see it ", A, " ok")],
    edit: [line("see Zug it ", A, " ok")],
  },
  {
    name: "after a mention",
    base: [line("see it ", A, " all ok")],
    edit: [line("see it ", A, " all Zug ok")],
  },
  {
    name: "in the middle of a heading",
    base: [heading(1, "alpha one")],
    edit: [heading(1, "alpha Zug one")],
  },
  {
    name: "in the middle of code",
    base: [code("js", "let a;\nlet b;")],
    edit: [code("js", "let a;\nlet Zug;\nlet b;")],
  },
  {
    name: "in the middle of a task",
    base: [tasks(task(false, "buy milk now"), task(false, "rest"))],
    edit: [tasks(task(false, "buy Zug milk now"), task(false, "rest"))],
  },
])("puts a word typed $name in the line", ({ base, edit }) => {
  const { body, update } = place(base, edit, base);
  expect(body).toBe(reads(...edit));
  expect(deletesNothing(update)).toBe(true);
});

it.each([
  { name: "before it", at: 6, text: "neu ", reads: "alpha neu zwei Zug one" },
  { name: "at the end", at: 18, text: " neu", reads: "alpha zwei Zug one neu" },
])(
  "puts a word in the middle and another one $name in the line",
  ({ at, text, reads: both }) => {
    const { body, update } = place(
      [known],
      (written) => {
        typeOver(11, 0, "Zug ")(written);
        typeOver(at, 0, text)(written);
      },
      [known],
    );
    expect(body).toBe(reads(line(both)));
    expect(deletesNothing(update)).toBe(true);
  },
);

it.each<{ name: string; edit: Edit; served: Json[]; body: Json[] }>([
  {
    name: "a line someone else typed in",
    edit: [line("alpha zwei Zug one")],
    served: [line("alpha zwei one more")],
    body: [line("alpha zwei Zug one more")],
  },
  {
    name: "a line someone else deleted a word in",
    edit: [line("alpha zwei Zug one")],
    served: [line("alpha one")],
    body: [line("alpha one"), line("alpha zwei Zug one")],
  },
  {
    name: "a line that has such a word already",
    edit: [line("alpha zwei Zug one")],
    served: [line("alpha zwei Zug one")],
    body: [line("alpha zwei Zug Zug one")],
  },
])(
  "keeps $name and inserts at the original gap only when it survived",
  ({ edit, served, body }) => {
    expect(placed([known], edit, served)).toBe(reads(...body));
  },
);

it.each<{ name: string; edit: Edit; body: Json[] }>([
  {
    name: "a line the writer deleted another word in",
    edit: [line("alpha Zug one")],
    body: [line("alpha Zug one")],
  },
  {
    name: "a line a word of which the writer deleted and typed again",
    edit: typeOver(6, 4, "zwei Zug"),
    body: [line("alpha zwei Zug one")],
  },
  {
    name: "a line the writer typed two words in, and what is between them again",
    edit: [line("alpha neu zwei Zug one")],
    body: [line("alpha neu zwei Zug one")],
  },
  {
    name: "a line whose text the writer's editor wrote anew",
    edit: (body) => {
      const paragraph = body.get(0);
      if (!(paragraph instanceof Y.XmlElement))
        throw new Error("expected a line");
      paragraph.delete(0, 1);
      paragraph.insert(0, [new Y.XmlText("alpha zwei Zug one")]);
    },
    body: [line("alpha zwei Zug one")],
  },
  {
    name: "a line the writer put a mention in the middle of",
    edit: [line("alpha zwei ", A, " one")],
    body: [line("alpha zwei ", A, " one")],
  },
  {
    name: "a line the writer broke in the middle",
    edit: [line("alpha zwei", br, " one")],
    body: [line("alpha zwei", br, " one")],
  },
])(
  "updates $name in place when the served block is unchanged",
  ({ edit, body }) => {
    expect(placed([known], edit, [known])).toBe(reads(...body));
  },
);

it("keeps a word typed in the middle of a line someone else deleted", () => {
  expect(
    placed(
      [line("above"), known, line("below")],
      [line("above"), line("alpha zwei Zug one"), line("below")],
      [line("above"), line("below")],
    ),
  ).toBe(reads(line("above"), line("alpha zwei Zug one"), line("below")));
});

it.each<{
  name: string;
  base: Json[];
  edit: Json[];
  served: Json[];
  body: Json[];
}>([
  {
    name: "a whole paragraph when unchanged",
    base: [line("above"), line("remove me"), line("below")],
    edit: [line("above"), line("below")],
    served: [line("above"), line("remove me"), line("below")],
    body: [line("above"), line("below")],
  },
  {
    name: "a whole heading when unchanged",
    base: [heading(2, "remove me"), line("below")],
    edit: [line("below")],
    served: [heading(2, "remove me"), line("below")],
    body: [line("below")],
  },
  {
    name: "a whole image block when unchanged",
    base: [line("above"), image("A"), line("below")],
    edit: [line("above"), line("below")],
    served: [line("above"), image("A"), line("below")],
    body: [line("above"), line("below")],
  },
  {
    name: "a bullet list item while a colleague edited another item",
    base: [bullets([line("first")], [line("remove me")], [line("third")])],
    edit: [bullets([line("first")], [line("third")])],
    served: [
      bullets([line("first colleague")], [line("remove me")], [line("third")]),
    ],
    body: [bullets([line("first colleague")], [line("third")])],
  },
  {
    name: "text inside a bullet list item while a colleague edited another item",
    base: [bullets([line("alpha zwei one")], [line("second")])],
    edit: [bullets([line("alpha zw one")], [line("second")])],
    served: [bullets([line("alpha zwei one")], [line("second colleague")])],
    body: [bullets([line("alpha zw one")], [line("second colleague")])],
  },
  {
    name: "a task item while a colleague edited another task item",
    base: [tasks(task(false, "remove me"), task(false, "keep"))],
    edit: [tasks(task(false, "keep"))],
    served: [tasks(task(false, "remove me"), task(false, "keep colleague"))],
    body: [tasks(task(false, "keep colleague"))],
  },
  {
    name: "a table row while a colleague edited another row",
    base: [table(tableRow("r1c1", "r1c2"), tableRow("r2c1", "r2c2"))],
    edit: [table(tableRow("r2c1", "r2c2"))],
    served: [
      table(tableRow("r1c1", "r1c2"), tableRow("r2c1 colleague", "r2c2")),
    ],
    body: [table(tableRow("r2c1 colleague", "r2c2"))],
  },
  {
    name: "text inside a table cell while a colleague edited a sibling cell in the same row",
    base: [table(tableRow("alpha zwei one", "right cell"))],
    edit: [table(tableRow("alpha zw one", "right cell"))],
    served: [table(tableRow("alpha zwei one", "right cell colleague"))],
    body: [table(tableRow("alpha zw one", "right cell colleague"))],
  },
])("deletes $name", ({ base, edit, served, body }) => {
  expect(placed(base, edit, served)).toBe(reads(...body));
});

it.each<{
  name: string;
  base: Json[];
  edit: Json[];
  served: Json[];
}>([
  {
    name: "a paragraph a colleague edited",
    base: [line("above"), line("remove me"), line("below")],
    edit: [line("above"), line("below")],
    served: [line("above"), line("remove me colleague"), line("below")],
  },
  {
    name: "a word inside a paragraph a colleague edited",
    base: [line("alpha zwei one")],
    edit: [line("alpha zw one")],
    served: [line("alpha zwei one colleague")],
  },
  {
    name: "a word inside a table cell a colleague edited",
    base: [table(tableRow("alpha zwei one", "right cell"))],
    edit: [table(tableRow("alpha zw one", "right cell"))],
    served: [table(tableRow("alpha zwei one colleague", "right cell"))],
  },
])(
  "keeps $name when a colleague changed that same block",
  ({ base, edit, served }) => {
    const result = place(base, edit, served);
    expect(result.body).toBe(reads(...served));
    expect(result.update).toBeNull();
  },
);

it("writes nothing when a pure deletion had already arrived", () => {
  const result = place(
    [line("alpha zwei one")],
    [line("alpha zw one")],
    [line("alpha zw one")],
  );
  expect(result.body).toBe(reads(line("alpha zw one")));
  expect(result.update).toBeNull();
});

it.each([
  ["ab", 1, "aYb", "aYXb"],
  ["ab", 1, "aXb", "aXXb"],
  ["ab", 0, "Yab", "YXab"],
  ["ab", 2, "abY", "abYX"],
  ["aV they tur", 11, "a they turr", "a they turrX"],
  ["a🌼b", 3, "za🌼b", "za🌼Xb"],
  ["hello world", 6, "hello there world", "hello there Xworld"],
])("inserts at a surviving gap in %s at %i on %s", (base, at, seed, want) => {
  const result = place([line(base)], typeOver(at, 0, "X"), [line(seed)]);
  expect(result.body).toBe(reads(line(want)));
  expect(deletesNothing(result.update)).toBe(true);
});

it.each([
  ["go go", 3, "go"],
  ["ab", 1, "abab"],
  ["abc def ghi", 1, "ac def ghi b"],
  ["cat dog park", 0, "at dog park c"],
  ["keep 🌼", 5, "keep 🌻"],
])(
  "keeps both lines if the gap in %s at %i is missing or ambiguous on %s",
  (base, at, seed) => {
    expect(placed([line(base)], typeOver(at, 0, "X"), [line(seed)])).toBe(
      reads(line(seed), line(base.slice(0, at) + "X" + base.slice(at))),
    );
  },
);

it("keeps a delete and retype even where only one insertion is visible", () => {
  const change = (body: Y.XmlFragment) => {
    typeOver(0, 3, "cat")(body);
    typeOver(5, 0, "X")(body);
  };
  expect(placed([line("cat ab rest")], change, [line("dog ab rest")])).toBe(
    reads(line("dog ab rest"), line("cat aXb rest")),
  );
});

it.each([
  {
    base: [line("ab"), line("ab")],
    edit: [line("aXb"), line("ab")],
    seed: [line("aYb")],
  },
  {
    base: [bullets([line("ab")], [line("ab")])],
    edit: [bullets([line("aXb")], [line("ab")])],
    seed: [bullets([line("aYb")])],
  },
  { base: [line()], edit: [line("aXb")], seed: [line("aYb")] },
])(
  "keeps independent edits to ambiguous blocks ($base)",
  ({ base, edit, seed }) => {
    const result = placed(base, edit, seed);
    expect(result).toContain("aYb");
    expect(result).toContain("aXb");
  },
);

it("keeps the server's line and each unanswered digit without cloning the line", () => {
  const server = documentWith([line("900123456712345671234567123456")]);
  const local = documentWith([line("9001234567123456712345671234")]);
  const previous = new Map<string, BodyBlockTarget>();
  for (const [i, digit] of ["5", "6"].entries()) {
    const baseUpdate = Y.encodeStateAsUpdate(local);
    typeOver(28 + i, 0, digit)(local.getXmlFragment(BODY));
    const result = stageArtifactBodyReplay(
      KEY,
      server,
      {
        baseUpdate,
        localUpdate: Y.encodeStateAsUpdate(local),
        sourceDocGuid: local.guid,
        includedLocalSequence: i + 1,
      },
      {
        previous,
        translated: previous,
        unanswered: {
          all: Y.createDeleteSet(),
          skippedDeletes: new Set(),
          takenBack: Y.createDeleteSet(),
        },
        client: undefined,
        served: undefined,
      },
    );
    if (result.kind !== "placed") throw new Error("expected it to be placed");
    expect(deletesNothing(result.update)).toBe(true);
    expect(previous.size).toBe(1);
    for (const target of previous.values()) {
      expect(target.kind).toBe("write");
      expect(target.own).toBeUndefined();
    }
  }
  expect(server.getXmlFragment(BODY).toJSON()).toBe(
    reads(line("90012345671234567123456712345656")),
  );
});
