import type { JsonContent } from "@traycer/protocol/common/registry";
import { Editor } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildComposerExtensions } from "@/components/chat/composer/editor/editor-config";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { joinComposerEdits } from "@/lib/drafts/join-composer-edits";
import {
  CHECKED_DRAFT_MANIFEST,
  checkedComputerDrafts,
  mirrorComputer,
} from "@/lib/drafts/__tests__/listing-draft-host";
import {
  address,
  createMirroredDraftDeliveryHarness,
  target,
  type Renderer,
} from "@/lib/persist/__tests__/mirrored-draft-delivery-test-support";

let editor: Editor;

beforeEach(() => {
  editor = new Editor({
    extensions: buildComposerExtensions({
      pickerStore: createComposerPickerStore(),
      getPlaceholder: () => "test",
      onSubmit: { current: () => undefined },
      slashProviderId: "claude",
      getHasPastedImageBytes: () => null,
      getIngestPastedComposerImages: () => null,
    }),
  });
});

afterEach(() => editor.destroy());

function doc(text: string): JsonContent {
  editor.commands.setContent({
    type: "doc",
    content: text.split("\n").map((line) => ({
      type: "paragraph",
      content: line.length > 0 ? [{ type: "text", text: line }] : [],
    })),
  });
  return editor.getJSON();
}

function textOf(content: JsonContent): string {
  return (content.content ?? [])
    .map((block) =>
      (block.content ?? [])
        .map((node) => node.text ?? (node.type === "hardBreak" ? "\n" : ""))
        .join(""),
    )
    .join("\n");
}

function joinedText(base: JsonContent, local: JsonContent, saved: JsonContent) {
  return textOf(
    joinComposerEdits(base, local, { from: 1, to: 1 }, saved).content,
  );
}

interface PairCase {
  readonly name: string;
  readonly base: string;
  readonly first: string;
  readonly second: string;
  readonly expected?: string;
}

const collapseCases: PairCase[] = [
  {
    name: "period after a shared phrase",
    base: "please",
    first: "please fix it",
    second: "please fix it.",
    expected: "please fix it.",
  },
  {
    name: "exclamation after a shared phrase",
    base: "base",
    first: "base world",
    second: "base world!",
    expected: "base world!",
  },
  {
    name: "longer continuation",
    base: "please",
    first: "please restart",
    second: "please restart now",
    expected: "please restart now",
  },
  {
    name: "repeated punctuation",
    base: "alpha",
    first: "alpha!",
    second: "alpha!!!",
    expected: "alpha!!!",
  },
  {
    name: "empty base",
    base: "",
    first: "fix it",
    second: "fix it, please",
    expected: "fix it, please",
  },
  {
    name: "space prefix after base",
    base: "hello",
    first: "hello ",
    second: "hello world",
    expected: "hello world",
  },
  {
    name: "space prefix at empty base",
    base: "",
    first: "hello ",
    second: "hello world",
    expected: "hello world",
  },
  {
    name: "shared final letter before a longer insertion",
    base: "hello",
    first: "hello go",
    second: "hello go to",
    expected: "hello go to",
  },
  {
    name: "shared final letter before a longer continuation",
    base: "run",
    first: "run again",
    second: "run again soon",
    expected: "run again soon",
  },
  {
    name: "middle of sentence",
    base: "start end",
    first: "start fix it end",
    second: "start fix it. end",
    expected: "start fix it. end",
  },
  {
    name: "Cyrillic word before punctuation",
    base: "",
    first: "Москва",
    second: "Москва!",
    expected: "Москва!",
  },
  {
    name: "NFD word before punctuation",
    base: "",
    first: "cafe\u0301",
    second: "cafe\u0301.",
    expected: "cafe\u0301.",
  },
  {
    name: "emoji before punctuation",
    base: "",
    first: "👍",
    second: "👍!",
    expected: "👍!",
  },
];

const separateCases: PairCase[] = [
  {
    name: "the and then at empty base",
    base: "",
    first: "the",
    second: "then",
  },
  {
    name: "the and then after a word",
    base: "say ",
    first: "say the",
    second: "say then",
  },
  {
    name: "ASCII apostrophe continues a word",
    base: "",
    first: "can",
    second: "can't",
  },
  {
    name: "curly apostrophe continues a word",
    base: "",
    first: "can",
    second: "can’t",
  },
  { name: "number and decimal", base: "", first: "v2", second: "v2.1" },
  {
    name: "period followed by a digit",
    base: "",
    first: "v2.",
    second: "v2.1",
  },
  {
    name: "extension punctuation continues a word",
    base: "",
    first: "main",
    second: "main.ts",
  },
  {
    name: "punctuation followed by base letter",
    base: "ts",
    first: "maints",
    second: "main.ts",
  },
  { name: "Latin accent is a letter", base: "", first: "caf", second: "café" },
  { name: "Cyrillic plus digit", base: "", first: "Москва", second: "Москва1" },
  {
    name: "NFD combining accent stays attached",
    base: "",
    first: "cafe",
    second: "cafe\u0301",
  },
  {
    name: "skin tone modifier stays whole",
    base: "",
    first: "👍",
    second: "👍🏽",
  },
  { name: "ZWJ sequence stays whole", base: "", first: "👨", second: "👨‍💻" },
  {
    name: "regional indicator sequence stays whole",
    base: "",
    first: "🇺",
    second: "🇺🇸",
  },
  { name: "keycap sequence stays whole", base: "", first: "1", second: "1️⃣" },
];

describe("joinComposerEdits shared insertion prefixes", () => {
  it.each(collapseCases)(
    "collapses $name in either argument order",
    ({ base, first, second, expected }) => {
      const before = doc(base);
      const one = doc(first);
      const two = doc(second);
      expect(joinedText(before, one, two)).toBe(expected);
      expect(joinedText(before, two, one)).toBe(expected);
    },
  );

  it.each(separateCases)(
    "separates touching words and keeps both insertions for $name in either order",
    ({ base, first, second }) => {
      const before = doc(base);
      const one = doc(first);
      const two = doc(second);
      const expectedLength =
        first.length + second.length - base.length + Number(base.endsWith(" "));
      const localFirst = joinedText(before, one, two);
      const savedFirst = joinedText(before, two, one);
      if (base === "") {
        const separate = (left: string, right: string) =>
          /[\p{L}\p{M}\p{N}\p{Pc}]$/u.test(left) &&
          /^[\p{L}\p{M}\p{N}\p{Pc}]/u.test(right);
        expect(localFirst).toBe(
          second + (separate(second, first) ? " " : "") + first,
        );
        expect(savedFirst).toBe(
          first + (separate(first, second) ? " " : "") + second,
        );
        return;
      }
      expect(localFirst).toHaveLength(expectedLength);
      expect(savedFirst).toHaveLength(expectedLength);
      expect([...localFirst].sort()).toEqual([...savedFirst].sort());
    },
  );

  it("recognizes paragraph and hard break line ends symmetrically", () => {
    const base = doc("first");
    const one = doc("first");
    const paragraphs = doc("first\nsecond");
    expect(joinedText(base, one, paragraphs)).toBe("first\nsecond");
    expect(joinedText(base, paragraphs, one)).toBe("first\nsecond");

    const hardBreak: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "first" },
            { type: "hardBreak" },
            { type: "text", text: "second" },
          ],
        },
      ],
    };
    const hardBase: JsonContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "first" }] },
      ],
    };
    expect(joinedText(hardBase, doc("first"), hardBreak)).toBe("first\nsecond");
    expect(joinedText(hardBase, hardBreak, doc("first"))).toBe("first\nsecond");
  });

  it("joins line ends and repeated words when both edits start from an empty paragraph", () => {
    const base = doc("");
    const first = doc("first");
    const paragraph = doc("first\nsecond");
    const hardBreak: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "first" },
            { type: "hardBreak" },
            { type: "text", text: "second" },
          ],
        },
      ],
    };
    const repeated = doc("very very");
    const continued = doc("very very soon");

    expect(joinedText(base, first, paragraph)).toBe("first\nsecond");
    expect(joinedText(base, paragraph, first)).toBe("first\nsecond");
    expect(joinedText(base, first, hardBreak)).toBe("first\nsecond");
    expect(joinedText(base, hardBreak, first)).toBe("first\nsecond");
    expect(joinedText(base, repeated, continued)).toBe("very very soon");
    expect(joinedText(base, continued, repeated)).toBe("very very soon");
  });

  it.each([
    { base: "", first: "very very", second: "", expected: "very very" },
    { base: "very", first: "very very", second: "very", expected: "very very" },
  ])(
    "preserves a writer's own repeated words",
    ({ base, first, second, expected }) => {
      expect(joinedText(doc(base), doc(first), doc(second))).toBe(expected);
      expect(joinedText(doc(base), doc(second), doc(first))).toBe(expected);
    },
  );

  it("keeps formatting from the shared prefix in both argument orders", () => {
    const base = doc("please");
    const bold = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "please " },
            { type: "text", text: "fix it", marks: [{ type: "bold" }] },
          ],
        },
      ],
    } satisfies JsonContent;
    const plain = doc("please fix it.");
    const first = joinComposerEdits(
      base,
      bold,
      { from: 11, to: 11 },
      plain,
    ).content;
    const second = joinComposerEdits(
      base,
      plain,
      { from: 14, to: 14 },
      bold,
    ).content;
    expect(first).toEqual(second);
    expect(textOf(first)).toBe("please fix it.");
    expect(first.content?.[0]?.content).toContainEqual({
      type: "text",
      text: "fix it",
      marks: [{ type: "bold" }],
    });
  });
});

const harness = createMirroredDraftDeliveryHarness();

const lines = (...texts: readonly string[]): JsonContent => ({
  type: "doc",
  content: texts.map((text) => ({
    type: "paragraph",
    content: [{ type: "text", text }],
  })),
});

function typeInWindow(window: Renderer, text: string): void {
  window.composer.useComposerDraftStore
    .getState()
    .setSnapshot(address, lines(text), {
      from: text.length + 1,
      to: text.length + 1,
    });
  window.composer.recordComposerAuthoredEdit(address);
}

it("saves the two-window shared prefix once", async () => {
  installFreshIndexedDb();
  const { main, ledger, renderer: one } = await harness.start();
  const computer = checkedComputerDrafts(target.hostId, target.accountId);
  const connect = async (window: Renderer) => {
    const { recordNegotiatedHostManifest } =
      await import("@traycer-clients/shared/host-transport/negotiated-manifest-registry");
    recordNegotiatedHostManifest(target.hostId, CHECKED_DRAFT_MANIFEST);
    const mirrored = mirrorComputer(window.mirror, computer);
    await mirrored.listed;
    window.mirror.bindComposerDraftHost(address, target.hostId);
    return mirrored;
  };
  const first = await connect(one);
  const saveFirst = async (): Promise<void> => {
    await main.flush();
    await first.session.refresh();
    await first.session.flush(null);
    await main.flush();
  };
  typeInWindow(one, "please");
  await saveFirst();
  const two = await harness.openRenderer(main, ledger, "w2");
  await connect(two);
  typeInWindow(one, "please fix it.");
  await main.flush();
  expect(two.composer.readComposerDraftSnapshot(address).content).toEqual(
    lines("please fix it."),
  );
  const savedDraft = [...computer.rows.values()][0];
  if (savedDraft.kind !== "chat-composer") {
    throw new Error("expected saved chat-composer draft");
  }
  const remote = {
    ...savedDraft,
    revision: 2,
    portable: { ...savedDraft.portable, content: lines("please fix it") },
  };
  computer.rows.set(remote.draftId, remote);
  await two.mirror.applyIncomingDraftDocument(remote);
  expect(two.composer.readComposerDraftSnapshot(address).content).toEqual(
    lines("please fix it."),
  );
  expect(two.composer.readComposerDraftSnapshot(address).hostRevision).toBe(2);
  await main.flush();
  await first.session.flush([savedDraft.draftId]);
  await main.flush();
  const updatedDraft = computer.rows.get(savedDraft.draftId);
  expect(
    updatedDraft?.kind === "chat-composer"
      ? updatedDraft.portable.content
      : null,
  ).toEqual(lines("please fix it."));
});
