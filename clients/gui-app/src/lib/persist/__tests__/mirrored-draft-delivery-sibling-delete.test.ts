import { describe, expect, it } from "vitest";
import type { DraftDocument } from "@traycer/protocol/host";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { draftTestWritePress } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { mirroredDraft } from "./mirrored-draft-delivery.fixture";
import {
  address,
  composerDoc,
  createMirroredDraftDeliveryHarness,
  holdComposerProjections,
  mountEchoHost,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import { newBotRowOnDisk } from "./mirrored-draft-delivery-returned-box.fixture";
import { makeAnnotation } from "./per-account-task-drafts-phone.fixture";

interface Holder {
  draftId(): string;
  patch(): unknown;
  clear(): void;
}

const harness = createMirroredDraftDeliveryHarness();
const { openRenderer, start, cleanup } = harness;
const epicId = address.epicId;
const emptyDoc: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

/** `renderer`'s New bot modules. Call it before the next window opens. */
async function newBot(renderer: Renderer) {
  const modal = await import("@/stores/epics/new-conversation-modal-store");
  const inventory = await import("@/lib/drafts/draft-inventory-actions");
  const store = modal.useNewConversationModalStore;
  const patch = () => store.getState().draftPatchesByEpicId[epicId];
  return {
    renderer,
    modal,
    inventory,
    patch,
    draftId(): string {
      const draftId = patch()?.draftId ?? null;
      if (draftId === null) throw new Error("expected a New bot draft");
      return draftId;
    },
    type(content: JsonContent): void {
      store.getState().setContent(epicId, content);
      modal.recordNewChatAuthoredEdit(epicId);
    },
    pickModel(): void {
      store.getState().setSettings(epicId, PICKED_SETTINGS);
      modal.recordNewChatAuthoredEdit(epicId);
    },
    addCard(): void {
      modal.setNewConversationAnnotations(epicId, target.accountId, [
        makeAnnotation("cafe11", "note"),
      ]);
    },
    clear(): void {
      store.getState().clearDraft(epicId, null);
    },
  };
}

/** What the tables below take of {@link twoWindows}. */
interface Windows {
  readonly main: { flush(): Promise<void> };
  readonly a: Holder & {
    readonly renderer: Renderer;
    type(content: JsonContent): void;
    addCard(): void;
  };
  readonly computer: {
    readonly session: { flush(ids: readonly string[]): Promise<unknown> };
    emitDelete(draftId: string, revision: number): void;
  };
}

/** Two windows: main's word to `a` can be held, so it misses `b`'s edits. */
async function twoWindows() {
  const { main, ledger, renderer } = await start();
  const b = await newBot(renderer);
  const toA = holdComposerProjections(main, "a");
  cleanup.push(() => toA.release());
  const a = await newBot(await openRenderer(main, ledger, "a"));
  a.renderer.mirror.bindNewChatDraftHost(epicId, target.hostId);
  const computer = mountEchoHost(a.renderer, target.hostId);
  await computer.subscribed;
  return { main, ledger, a, b, toA, computer };
}

/** `a` writes `content`, which both windows, main and `a`'s computer get. */
async function writtenByA(
  {
    main,
    a,
    computer,
  }: {
    readonly main: { flush(): Promise<void> };
    readonly a: {
      type(content: JsonContent): void;
      draftId(): string;
    };
    readonly computer: {
      readonly session: { flush(ids: readonly string[]): Promise<unknown> };
    };
  },
  content: JsonContent,
): Promise<string> {
  a.type(content);
  await main.flush();
  const draftId = a.draftId();
  await computer.session.flush([draftId]);
  await main.flush();
  return draftId;
}

function mirroredNewBot(draftId: string): DraftDocument {
  return mirroredDraft({
    draftId,
    kind: "new-chat",
    chatId: null,
    content: composerDoc("from the computer"),
  });
}

describe("deleting a New bot draft another window has written in since", () => {
  it.each([
    {
      newer: "text",
      begun: composerDoc("first"),
      edit: (b: { type(content: JsonContent): void }) =>
        b.type(composerDoc("newer")),
      kept: { content: composerDoc("newer") },
    },
    {
      newer: "a card",
      begun: emptyDoc,
      edit: (b: { addCard(): void }) => b.addCard(),
      kept: { captures: { records: [{ annotationId: "cafe11" }] } },
    },
  ])(
    "keeps the other window's $newer, shows it at once and deletes nothing",
    async ({ begun, edit, kept }) => {
      const windows = await twoWindows();
      const { main, a, b, toA, computer } = windows;
      const draftId = await writtenByA(windows, begun);
      toA.hold();
      edit(b);
      await main.flush();
      expect(a.patch()).toMatchObject({ content: begun });

      a.clear();

      expect(a.patch()).toMatchObject({ draftId, ...kept });
      await main.flush();
      toA.release();
      await main.flush();
      expect(b.patch()).toMatchObject({ draftId, ...kept });
      expect(await newBotRowOnDisk(main)).toMatchObject({ draftId, ...kept });
      // The id is still live: the next edit here lands on the same draft.
      a.type(composerDoc("and on"));
      await main.flush();
      await computer.session.flush([draftId]);
      expect(b.patch()).toMatchObject({
        draftId,
        content: composerDoc("and on"),
      });
      expect(computer.deletes).toEqual([]);
    },
  );

  it("answers that nothing was deleted when Drafts asks for the delete", async () => {
    const windows = await twoWindows();
    const { main, a, b, toA, computer } = windows;
    const draftId = await writtenByA(windows, composerDoc("first"));
    toA.hold();
    b.type(composerDoc("newer"));
    await main.flush();

    const outcome = a.inventory.deleteNewChatDraftRow(
      { epicId, draftId, ownerHostId: target.hostId },
      null,
      draftTestWritePress(),
    );

    expect(outcome).toEqual({ deleted: false });
    await main.flush();
    await computer.session.flush([draftId]);
    expect(computer.deletes).toEqual([]);
    expect(await newBotRowOnDisk(main)).toMatchObject({
      content: composerDoc("newer"),
    });
  });

  it.each([
    {
      since: "emptied the box",
      begun: composerDoc("first"),
      edit: (b: { type(content: JsonContent): void }) => b.type(emptyDoc),
    },
    {
      since: "picked a model for an empty box",
      begun: emptyDoc,
      edit: (b: { pickModel(): void }) => b.pickModel(),
    },
  ])(
    "deletes the draft everywhere when the other window only $since",
    async ({ begun, edit }) => {
      const windows = await twoWindows();
      const { main, a, b, toA, computer } = windows;
      const draftId = await writtenByA(windows, begun);
      toA.hold();
      edit(b);
      await main.flush();

      a.clear();

      expect(a.patch()).toBeUndefined();
      await main.flush();
      toA.release();
      await main.flush();
      await computer.session.flush([draftId]);
      expect(b.patch()).toBeUndefined();
      expect(await newBotRowOnDisk(main)).toBeNull();
      expect(computer.deletes).toEqual([draftId]);
    },
  );
});

describe("deleting a New bot draft this window has the latest of", () => {
  it.each([
    {
      held: "an edit typed just before",
      prepare: async (windows: Windows): Promise<Holder> => {
        await writtenByA(windows, composerDoc("first"));
        windows.a.type(composerDoc("mine, last"));
        return windows.a;
      },
    },
    {
      held: "a draft adopted from its computer and never edited",
      prepare: async ({ main, a }: Windows): Promise<Holder> => {
        await a.renderer.mirror.applyIncomingDraftDocument(
          mirroredNewBot(crypto.randomUUID()),
        );
        await main.flush();
        return a;
      },
    },
    {
      held: "a draft with only a card",
      prepare: async ({ main, a }: Windows): Promise<Holder> => {
        a.addCard();
        await main.flush();
        return a;
      },
    },
  ])("deletes $held, in main too", async ({ prepare }) => {
    const windows = await twoWindows();
    const { main, b, computer } = windows;
    const a = await prepare(windows);
    const draftId = a.draftId();

    a.clear();

    expect(a.patch()).toBeUndefined();
    await main.flush();
    await computer.session.flush([draftId]);
    expect(b.patch()).toBeUndefined();
    expect(await newBotRowOnDisk(main)).toBeNull();
    expect(computer.deletes).toEqual([draftId]);
  });

  it("deletes a draft restored by reloading the window, in main too", async () => {
    const windows = await twoWindows();
    const { main, ledger, b } = windows;
    const draftId = await writtenByA(windows, composerDoc("first"));
    const reloaded = await newBot(await openRenderer(main, ledger, "a"));
    expect(reloaded.draftId()).toBe(draftId);

    reloaded.clear();

    expect(reloaded.patch()).toBeUndefined();
    await main.flush();
    expect(b.patch()).toBeUndefined();
    expect(await newBotRowOnDisk(main)).toBeNull();
  });
});

describe("clearing a draft id main's New bot slot has moved off", () => {
  it.each([
    {
      how: "a delete",
      clearOld: ({ a }: Windows) => a.clear(),
    },
    {
      how: "its computer's delete",
      clearOld: ({ computer }: Windows, draftId: string) =>
        computer.emitDelete(draftId, 5),
    },
  ])(
    "leaves the other window's newer draft after $how",
    async ({ clearOld }) => {
      const windows = await twoWindows();
      const { main, a, b, toA } = windows;
      const draftId = await writtenByA(windows, composerDoc("first"));
      toA.hold();
      b.clear();
      b.type(composerDoc("newer"));
      await main.flush();
      const newer = b.draftId();
      expect(newer).not.toBe(draftId);
      expect(a.draftId()).toBe(draftId);

      clearOld(windows, draftId);

      await main.flush();
      toA.release();
      await main.flush();
      const kept = { draftId: newer, content: composerDoc("newer") };
      expect(await newBotRowOnDisk(main)).toMatchObject(kept);
      expect(a.patch()).toMatchObject(kept);
      expect(b.patch()).toMatchObject(kept);
    },
  );
});
