import { expect } from "vitest";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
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

export const lines = (...texts: readonly string[]): JsonContent => ({
  type: "doc",
  content: texts.map((text) => ({
    type: "paragraph",
    content: [{ type: "text", text }],
  })),
});

export const shownIn = (window: Renderer) =>
  window.composer.readComposerDraftSnapshot(address).content;

export function typeInWindow(window: Renderer, content: JsonContent): void {
  const before = shownIn(window);
  window.composer.useComposerDraftStore
    .getState()
    .setSnapshot(address, content, null);
  window.composer.recordComposerTransaction(address, () => before);
}

/** The chat's draft is `before`, which both windows have heard of. */
export async function openTwoWindows(before: JsonContent | null) {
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
    typeInWindow(one, before);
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
    computer,
    main,
    connect,
    openThird: () => harness.openRenderer(main, ledger, "w3"),
    restart: async () => {
      first.release();
      second.release();
      await ledger.close();
      const next = await main.relaunch();
      harness.preferences = next;
      const nextLedger = await LandingSendsTestMain.attach(
        next.service,
        next.directory,
        new ManualSendsClock(),
      );
      harness.retirements = nextLedger;
      return {
        main: next,
        renderer: await harness.openRenderer(next, nextLedger, "w3"),
      };
    },
    first,
    second,
    one,
    two,
    saveOne: () => save(first),
    saveTwo: () => save(second),
    /** The first window's save is stored, and hears so once `answer` is called. */
    saveOneUnanswered: async () => {
      const answer = Promise.withResolvers<void>();
      computer.answers = answer.promise;
      await main.flush();
      const stored = Promise.withResolvers<void>();
      computer.onStored = stored.resolve;
      const saving = first.session.flush(null);
      try {
        await Promise.race([
          stored.promise,
          saving.then(() => {
            throw new Error("Flush finished before the host stored the draft");
          }),
        ]);
        expect(saved()).toEqual([shownIn(one)]);
      } finally {
        delete computer.onStored;
        computer.answers = Promise.resolve();
      }
      return async (): Promise<void> => {
        answer.resolve();
        await saving;
        await main.flush();
      };
    },
  };
}

export const TYPED_ON = [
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
