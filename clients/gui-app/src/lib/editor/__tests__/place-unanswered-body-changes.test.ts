/**
 * Edits the server never answered, placed in the document another server
 * serves. It is unknown whether they arrived there, so what the writer deleted
 * stays, and everything else they did has to be there.
 */
import { updateYFragment } from "@tiptap/y-tiptap";
import { expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { artifactReplaySchema } from "@/stores/epics/open-epic/runtime/worker/artifact-replay-schema";
import { stageArtifactBodyReplay } from "@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay";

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
      unanswered: { all: Y.createDeleteSet(), takenBack: Y.createDeleteSet() },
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
    body: [line("see ", A, " ok"), line("see ", B, " ok")],
  },
  {
    name: "a line break swapped for a mention",
    base: [line("see", br, "ok")],
    edit: [line("see", B, "ok")],
    body: [line("see", br, "ok"), line("see", B, "ok")],
  },
  {
    name: "a mention swapped for a line break",
    base: [line("see", A, "ok")],
    edit: [line("see", br, "ok")],
    body: [line("see", A, "ok"), line("see", br, "ok")],
  },
  {
    name: "a mention changed and a word deleted",
    base: [line("see it ", A, " ok")],
    edit: [line("see ", B, " ok")],
    body: [line("see it ", A, " ok"), line("see ", B, " ok")],
  },
  {
    name: "a word made bold and another deleted",
    base: [line("one two three")],
    edit: [line("one ", bold("three"))],
    body: [line("one two three"), line("one ", bold("three"))],
  },
  {
    name: "a heading's level changed and a word deleted",
    base: [heading(1, "one two")],
    edit: [heading(2, "one")],
    body: [heading(1, "one two"), heading(2, "one")],
  },
  {
    name: "a code block's language changed and a word deleted",
    base: [code("js", "one two")],
    edit: [code("ts", "one")],
    body: [code("js", "one two"), code("ts", "one")],
  },
  {
    name: "a task ticked and a word in it deleted",
    base: [tasks(task(false, "buy milk now"), task(false, "rest"))],
    edit: [tasks(task(true, "buy milk"), task(false, "rest"))],
    body: [tasks(task(true, "buy milk now"), task(false, "rest"))],
  },
])("keeps $name", ({ base, edit, body }) => {
  expect(placed(base, edit, base)).toBe(reads(...body));
});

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
    body: [tasks(task(true, "buy milk"), task(false, "rest well"))],
  },
])("places $name once", ({ base, edit, body }) => {
  expect(placed(base, edit, base)).toBe(reads(...body));
});

it.each<{ name: string; base: Json[]; edit: Edit }>([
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
])("leaves one line where the writer only deleted $name", ({ base, edit }) => {
  expect(placed(base, edit, base)).toBe(reads(...base));
});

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
  { name: "left as it was", served: "buy milk now" },
  { name: "added a word to", served: "buy milk now please" },
])(
  "leaves a task once that someone else ticked too and $name",
  ({ served }) => {
    expect(
      placed(
        [tasks(task(false, "buy milk now"))],
        [tasks(task(true, "buy milk"))],
        [tasks(task(true, served))],
      ),
    ).toBe(reads(tasks(task(true, served))));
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
    body: [line("alpha zwei one more"), line("alpha zwei Zug one")],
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
    body: [line("alpha zwei Zug one"), line("alpha zwei Zug one")],
  },
  {
    name: "a line the writer deleted another word in",
    edit: [line("alpha Zug one")],
    served: [known],
    body: [known, line("alpha Zug one")],
  },
  {
    name: "a line a word of which the writer deleted and typed again",
    edit: typeOver(6, 4, "zwei Zug"),
    served: [known],
    body: [known, line("alpha zwei Zug one")],
  },
  {
    name: "a line the writer typed two words in, and what is between them again",
    edit: [line("alpha neu zwei Zug one")],
    served: [known],
    body: [known, line("alpha neu zwei Zug one")],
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
    served: [known],
    body: [known, line("alpha zwei Zug one")],
  },
  {
    name: "a line the writer put a mention in the middle of",
    edit: [line("alpha zwei ", A, " one")],
    served: [known],
    body: [known, line("alpha zwei ", A, " one")],
  },
  {
    name: "a line the writer broke in the middle",
    edit: [line("alpha zwei", br, " one")],
    served: [known],
    body: [known, line("alpha zwei", br, " one")],
  },
])("keeps $name and the writer's below it", ({ edit, served, body }) => {
  expect(placed([known], edit, served)).toBe(reads(...body));
});

it("keeps a word typed in the middle of a line someone else deleted", () => {
  expect(
    placed(
      [line("above"), known, line("below")],
      [line("above"), line("alpha zwei Zug one"), line("below")],
      [line("above"), line("below")],
    ),
  ).toBe(reads(line("above"), line("alpha zwei Zug one"), line("below")));
});
