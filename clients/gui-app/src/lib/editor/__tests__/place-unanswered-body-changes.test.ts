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

/** The body after `edit` of `base` was placed in the server's `served`. */
function placed(
  base: readonly Json[],
  edit: Edit,
  served: readonly Json[],
): string {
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
      takenBack: Y.createDeleteSet(),
      client: undefined,
      served: undefined,
    },
  );
  expect(result.kind).toBe("placed");
  return server.getXmlFragment(BODY).toJSON();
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
