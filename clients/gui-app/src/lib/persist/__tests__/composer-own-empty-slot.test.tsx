import { expect, it, vi } from "vitest";
import type { DraftDestination } from "@traycer-clients/shared/opening-chat-draft";
import type { ChatDraftTakeReceipt } from "@traycer-clients/shared/landing-send-operations";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import { harness } from "./mirrored-draft-delivery.fixture";
import { openChatWithMainAuth } from "./chat-draft-send-recovery.fixture";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  dispatchCaptured,
  identity,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import { OpeningDraftEditor } from "@/lib/composer/restored-chat-draft";
import type { DraftState } from "@/stores/composer/composer-draft-store";

/**
 * A confirmed opening editor sends from its ordinary slot. Main deletes the
 * row when the take keeps nothing and leases the address a fresh id, so the
 * destination stamp leaves with the row: the editor can no longer tell its own
 * emptied slot from a row that vanished under it. The proof it keeps is bound
 * to main's take receipt for that send (read off `track-chat-draft-send`'s
 * answer by a real Main), survives the deletion, and drops the moment a
 * projection contradicts it.
 *
 * Main's projection reaches the store through its `merge`; where a case needs
 * a lease main did not give, the same records main serves are fed to it.
 */
const SCOPE: DraftDestination = {
  accountId: target.accountId,
  environmentId: null,
  hostId: target.hostId,
  epicId: identity.epicId,
  chatId: identity.chatId,
  ownerUserId: target.accountId,
  baseOwnerUserId: target.accountId,
};

interface Projection {
  readonly leases: Record<string, unknown>;
  readonly drafts: Record<string, unknown>;
}

interface OwnWindow {
  readonly renderer: Renderer;
  readonly editor: OpeningDraftEditor;
  readonly ordinary: ChatDraftAddress;
  readonly key: string;
  readonly seededId: string | null;
  readonly flush: () => Promise<void>;
  readonly drafts: () => Partial<Record<string, DraftState>>;
  readonly owns: (address: ChatDraftAddress) => boolean;
  readonly project: (projection: Projection) => void;
  /** Sends the seeded draft, detaches the editor and returns main's receipt. */
  readonly send: () => Promise<ChatDraftTakeReceipt>;
  /** Makes the next answer to the send claim the take kept its row. */
  readonly keepRowOnNextTake: () => void;
  /** Ends the opening's grant, as its pane's grant ending does. */
  readonly revoke: () => void;
  /** Ends the grant and opens a new one at the same destination. */
  readonly regrant: () => Promise<OpeningDraftEditor>;
  /** Main's receipt for the send, before the editor detaches. */
  readonly dispatch: () => ChatDraftTakeReceipt;
  readonly detach: () => void;
}

async function openWindow(): Promise<OwnWindow> {
  const { main, renderer } = await openChatWithMainAuth(harness);
  const { OpeningDraftEditor } =
    await import("@/lib/composer/restored-chat-draft");
  const { chatDraftKey } = await import("@/lib/drafts/chat-draft-address");
  const { openDraftWriter } = await import("@/lib/persist/opening-chat-drafts");
  // The window works as the signed-in account: its preferences are bound to it.
  const preferences = await import("@/lib/persist/preference-storage");
  const previousTarget = preferences.boundAccountPreferences();
  preferences.bindAccountPreferences({
    accountId: target.accountId,
    legacyEmail: null,
  });
  harness.cleanup.push(() =>
    preferences.bindAccountPreferences(previousTarget),
  );
  const installed = () =>
    preferences.installedAccountPreferences() === target.accountId;
  if (!installed())
    await new Promise<void>((resolve) => {
      const stop = preferences.subscribeAccountPreferences(() => {
        if (!installed()) return;
        stop();
        resolve();
      });
    });
  // The row the editor opens over, authored to main so its base is a row the
  // editor must tell apart.
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  const seededId = renderer.composer.readComposerDraftSnapshot(address).draftId;
  await main.flush();
  const grants: AbortController[] = [];
  const grant = async (pane: string): Promise<OpeningDraftEditor> => {
    const controller = new AbortController();
    grants.push(controller);
    const writer = await openDraftWriter(SCOPE, pane, controller.signal);
    if (writer === null) throw new Error("no grant for the opening");
    // The grant is the real one; the editor opens over the row seeded above.
    return new OpeningDraftEditor({
      ...writer,
      initial: { ...writer.initial, baseDraftId: seededId },
    });
  };
  const editor = await grant("pane-1");
  expect(editor.current.baseDraftId).toBe(seededId);
  const ordinary: ChatDraftAddress = {
    ...address,
    destination: {
      id: editor.isolated.destination?.id ?? "",
      isolated: false,
    },
  };
  const key = chatDraftKey(ordinary);
  const { useComposerDraftStore } = renderer.composer;

  // Observe main's answer to the send, and optionally make the take look kept.
  const receipts: ChatDraftTakeReceipt[] = [];
  let keep = false;
  renderer.port.installDesktopLandingSends({
    ...renderer.landingSends,
    call: (request) => {
      const answer = renderer.landingSends.call(request);
      if (
        request.kind !== "track-chat-draft-send" ||
        answer.kind !== "chat-draft-send-tracked"
      )
        return answer;
      const given = (answer.receipts ?? []).map((receipt) => ({
        ...receipt,
        kept: keep || receipt.kept,
      }));
      receipts.push(...given);
      keep = false;
      return { ...answer, receipts: given };
    },
  });

  const drafts = () => useComposerDraftStore.getState().drafts;
  const w: OwnWindow = {
    renderer,
    editor,
    ordinary,
    key,
    seededId,
    flush: () => main.flush(),
    drafts,
    owns: (at) => renderer.composer.composerOwnsEmptyDraftSlot(drafts(), at),
    project: (projection) => {
      const { merge } = useComposerDraftStore.persist.getOptions();
      if (merge === undefined) throw new Error("expected a merge");
      useComposerDraftStore.setState(
        merge(
          {
            drafts: projection.drafts,
            pendingSubmittedDraftDeletes: {},
            draftSlotsByAddress: projection.leases,
          },
          useComposerDraftStore.getState(),
        ),
      );
    },
    keepRowOnNextTake: () => {
      keep = true;
    },
    revoke: () => grants.at(-1)?.abort(),
    regrant: async () => {
      grants.at(-1)?.abort();
      return grant("pane-2");
    },
    dispatch: () => {
      dispatchCaptured(renderer);
      const receipt = receipts.at(-1);
      if (receipt === undefined) throw new Error("main issued no receipt");
      return receipt;
    },
    detach: () => {
      renderer.composer.detachComposerDraftAfterDispatch(ordinary);
    },
    send: () => {
      const receipt = w.dispatch();
      w.detach();
      return Promise.resolve(receipt);
    },
  };
  return w;
}

it("main's receipt names the taken id and a fresh lease, and the proof holds from the detach through the lease's projection", async () => {
  const w = await openWindow();
  const receipt = await w.send();

  expect(receipt).toMatchObject({
    address: { kind: "chat-composer", key: w.key },
    draftId: w.seededId,
    kept: false,
  });
  expect(receipt.freshId).not.toBe(receipt.draftId);
  expect(w.owns(w.ordinary)).toBe(true);

  // The lease main projects for the slot is the receipt's, and the row is gone.
  w.project({ drafts: {}, leases: { [w.key]: { draftId: receipt.freshId } } });
  expect(w.drafts()[w.key]?.draftId ?? null).toBeNull();
  expect(w.owns(w.ordinary)).toBe(true);
  expect(w.editor.addressFor(w.drafts())).toEqual(w.ordinary);
});

it("keeps the proof across main's real projection after the send", async () => {
  const w = await openWindow();
  await w.send();
  await w.flush();

  expect(w.owns(w.ordinary)).toBe(true);
  expect(w.editor.addressFor(w.drafts())).toEqual(w.ordinary);
});

it("without a receipt a vanished non-null base is still ambiguous: addressFor is isolated", async () => {
  const w = await openWindow();
  w.project({ drafts: {}, leases: {} });

  expect(w.owns(w.ordinary)).toBe(false);
  expect(w.editor.addressFor(w.drafts())).toEqual(w.editor.isolated);
});

it("a take that kept its row records no proof", async () => {
  const w = await openWindow();
  w.keepRowOnNextTake();
  const receipt = await w.send();

  expect(receipt.kept).toBe(true);
  expect(w.owns(w.ordinary)).toBe(false);
});

it.each([
  ["a lease that moved to another id", { draftId: "other-lease" }],
  ["a lease main marked used", { used: true }],
  ["a lease main released", { released: true }],
] as const)("drops the proof on %s", async (_name, change) => {
  const w = await openWindow();
  const receipt = await w.send();
  w.project({ drafts: {}, leases: { [w.key]: { draftId: receipt.freshId } } });
  expect(w.owns(w.ordinary)).toBe(true);

  w.project({
    drafts: {},
    leases: { [w.key]: { draftId: receipt.freshId, ...change } },
  });

  expect(w.owns(w.ordinary)).toBe(false);
  expect(w.editor.addressFor(w.drafts())).toEqual(w.editor.isolated);
});

it("drops the proof when the lease disappears after being seen", async () => {
  const w = await openWindow();
  const receipt = await w.send();
  w.project({ drafts: {}, leases: { [w.key]: { draftId: receipt.freshId } } });

  w.project({ drafts: {}, leases: {} });

  expect(w.owns(w.ordinary)).toBe(false);
});

it("drops the proof when a row appears at the slot", async () => {
  const w = await openWindow();
  const receipt = await w.send();
  w.project({ drafts: {}, leases: { [w.key]: { draftId: receipt.freshId } } });

  w.project({
    drafts: {
      [w.key]: JSON.stringify({
        ...w.renderer.composer.EMPTY_COMPOSER_DRAFT,
        draftId: "someone-elses-row",
      }),
    },
    leases: { [w.key]: { draftId: receipt.freshId } },
  });

  expect(w.owns(w.ordinary)).toBe(false);
});

it("drops the proof on an explicit clear of the slot", async () => {
  const w = await openWindow();
  const receipt = await w.send();
  w.renderer.composer.useComposerDraftStore.getState().clearDraft(w.ordinary);
  w.project({ drafts: {}, leases: { [w.key]: { draftId: receipt.freshId } } });

  expect(w.owns(w.ordinary)).toBe(false);
});

it("drops the proof when the clear revision moves", async () => {
  const w = await openWindow();
  const receipt = await w.send();
  const { preferenceStorage } =
    await import("@/lib/persist/preference-storage");
  const clear = vi
    .spyOn(preferenceStorage, "editClearRevision")
    .mockReturnValue(receipt.clearRevision + 1);

  expect(w.owns(w.ordinary)).toBe(false);
  w.project({ drafts: {}, leases: { [w.key]: { draftId: receipt.freshId } } });
  clear.mockRestore();
  expect(w.owns(w.ordinary)).toBe(false);
});

it("drops the proof for an isolated competitor of the same destination", async () => {
  const w = await openWindow();
  await w.send();
  w.renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(w.editor.isolated, MESSAGE_CONTENT, null);

  expect(w.owns(w.ordinary)).toBe(false);
  expect(w.editor.addressFor(w.drafts())).toEqual(w.editor.isolated);
});

it("is the proof of one destination only: another destination asking does not inherit it", async () => {
  const w = await openWindow();
  await w.send();
  const other: ChatDraftAddress = {
    ...w.ordinary,
    destination: { id: "another-destination", isolated: false },
  };

  expect(w.owns(other)).toBe(false);
  expect(w.owns(w.ordinary)).toBe(true);
});

it("drops the proof when the opening's grant ends", async () => {
  const w = await openWindow();
  await w.send();
  expect(w.owns(w.ordinary)).toBe(true);

  w.revoke();

  expect(w.owns(w.ordinary)).toBe(false);
  expect(w.editor.addressFor(w.drafts())).toEqual(w.editor.isolated);
});

it("drops the proof of a former grant once the same destination is granted again, with the account and clear revision unchanged", async () => {
  const w = await openWindow();
  await w.send();
  expect(w.owns(w.ordinary)).toBe(true);

  const regranted = await w.regrant();

  expect(w.owns(w.ordinary)).toBe(false);
  expect(regranted.isolated).toEqual(w.editor.isolated);
});

it("forms no proof when main's receipt is for another row than the one this editor sent", async () => {
  const w = await openWindow();
  w.dispatch();
  // The editor's row changed identity between the send and the detach.
  w.renderer.composer.useComposerDraftStore.setState((state) => ({
    drafts: {
      ...state.drafts,
      [w.key]: {
        ...w.renderer.composer.readComposerDraftSnapshot(w.ordinary),
        draftId: "some-other-local-row",
      },
    },
  }));
  w.detach();

  expect(w.owns(w.ordinary)).toBe(false);
});

it("never counts an address with no destination as an own empty slot", async () => {
  const w = await openWindow();
  await w.send();

  expect(w.owns(address)).toBe(false);
});
