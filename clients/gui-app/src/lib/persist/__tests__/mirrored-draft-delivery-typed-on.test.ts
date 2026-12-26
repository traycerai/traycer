/**
 * Two windows of the desktop app on one chat: a person types on in one of them
 * before it has heard that the other one's text was saved.
 */
import { expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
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
} from "./mirrored-draft-delivery-test-support";

const harness = createMirroredDraftDeliveryHarness();

const lines = (...texts: readonly string[]): JsonContent => ({
  type: "doc",
  content: texts.map((text) => ({
    type: "paragraph",
    content: [{ type: "text", text }],
  })),
});

const shownIn = (window: Renderer) =>
  window.composer.readComposerDraftSnapshot(address).content;

function type(window: Renderer, content: JsonContent): void {
  window.composer.useComposerDraftStore
    .getState()
    .setSnapshot(address, content, null);
  window.composer.recordComposerAuthoredEdit(address);
}

/** The chat's draft is `before`, which both windows have heard of. */
async function openTwoWindows(before: JsonContent | null) {
  installFreshIndexedDb();
  const { main, ledger, renderer: one } = await harness.start();
  const computer = checkedComputerDrafts(target.hostId, target.accountId);
  const connect = async (window: Renderer) => {
    // Each window is opened over fresh modules, this registry among them.
    const { recordNegotiatedHostManifest } =
      await import("@traycer-clients/shared/host-transport/negotiated-manifest-registry");
    recordNegotiatedHostManifest(target.hostId, CHECKED_DRAFT_MANIFEST);
    const mirrored = mirrorComputer(window.mirror, computer);
    await mirrored.listed;
    window.mirror.bindComposerDraftHost(address, target.hostId);
    return mirrored;
  };
  const first = await connect(one);
  const save = async ({ session }: typeof first): Promise<void> => {
    await main.flush();
    await session.refresh();
    await session.flush(null);
    await main.flush();
  };
  if (before !== null) {
    type(one, before);
    await save(first);
  }
  const two = await harness.openRenderer(main, ledger, "w2");
  const second = await connect(two);
  const saved = (): readonly JsonContent[] =>
    [...computer.rows.values()].flatMap((draft) =>
      draft.kind === "chat-composer" ? [draft.portable.content] : [],
    );
  return {
    saved,
    one,
    two,
    saveOne: () => save(first),
    saveTwo: () => save(second),
    /** The first window's save is stored, and hears so once `answer` is called. */
    saveOneUnanswered: async () => {
      const answer = Promise.withResolvers<void>();
      computer.answers = answer.promise;
      await main.flush();
      const saving = first.session.flush(null);
      await vi.waitFor(() => {
        expect(saved()).toEqual([shownIn(one)]);
      });
      computer.answers = Promise.resolve();
      return async (): Promise<void> => {
        answer.resolve();
        await saving;
        await main.flush();
      };
    },
  };
}

const TYPED_ON = [
  {
    how: "on in a new draft's only word",
    before: null,
    other: lines("hello"),
    typed: lines("helloworld"),
  },
  {
    how: "on in the last word of an older draft",
    before: lines("hello world"),
    other: lines("hello world local"),
    typed: lines("hello world locally"),
  },
  {
    how: "a new line",
    before: lines("hello"),
    other: lines("hello world"),
    typed: lines("hello world", "and more"),
  },
  {
    how: "the same word again before it",
    before: null,
    other: lines("hello"),
    typed: lines("hellohello"),
  },
  {
    how: "the same line again above it",
    before: lines("before"),
    other: lines("hello"),
    typed: lines("hello", "hello"),
  },
];

it.each(TYPED_ON)(
  "keeps another window's text once and all that is typed: $how",
  async ({ before, other, typed }) => {
    const { one, two, saveOne, saveTwo, saved } = await openTwoWindows(before);
    type(one, other);
    await saveOne();
    expect(shownIn(two)).toEqual(other);

    type(two, typed);
    await saveTwo();
    await saveOne();
    expect(saved()).toEqual([typed]);
    expect(shownIn(one)).toEqual(typed);
    expect(shownIn(two)).toEqual(typed);
  },
  20_000,
);

it.each(TYPED_ON)(
  "keeps it once where the first window has no answer to its save yet: $how",
  async ({ before, other, typed }) => {
    const { one, two, saveOneUnanswered, saveTwo, saved } =
      await openTwoWindows(before);
    type(one, other);
    const answer = await saveOneUnanswered();
    expect(shownIn(two)).toEqual(other);

    type(two, typed);
    await saveTwo();
    await answer();
    expect(saved()).toEqual([typed]);
    expect(shownIn(one)).toEqual(typed);
    expect(shownIn(two)).toEqual(typed);
  },
  20_000,
);

it.each(TYPED_ON)(
  "keeps it once in the first window too, which types on after the second saved: $how",
  async ({ before, other, typed }) => {
    const { one, two, saveOne, saveTwo, saved } = await openTwoWindows(before);
    type(two, other);
    await saveTwo();
    expect(shownIn(one)).toEqual(other);

    type(one, typed);
    await saveOne();
    await saveTwo();
    expect(saved()).toEqual([typed]);
    expect(shownIn(one)).toEqual(typed);
    expect(shownIn(two)).toEqual(typed);
  },
  20_000,
);
