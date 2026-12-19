import {
  ACCOUNT_A,
  ACCOUNT_B,
  ADDRESS,
  COMPOSER_KEY,
  canvasAnnotation,
  OTHER_ADDRESS,
  doc,
  launchMain,
  openLegacyComposerWindow,
  type DraftWindow,
} from "./durable-drafts.fixture";
import { expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  chatDraftAddressFromKey,
  chatDraftKey,
  scopedComposerDraftKey,
} from "@traycer-clients/shared/chat-draft-address";
import { launchDesktopDraftWindow } from "./desktop-draft-window";
import { holdComposerProjections } from "./mirrored-draft-delivery-test-support";
import type { DesktopStateTestMain } from "./desktop-state-test-bridge";

const UNTOUCHED_ADDRESS = { epicId: "epic-1", chatId: "chat-3" };

const legacyRow = (text: string, draftId: string) => ({
  content: doc(text),
  selection: null,
  draftId,
});

/** The composer record an earlier build left: no row names an account. */
const LEGACY_SEED = {
  [COMPOSER_KEY]: JSON.stringify({
    state: {
      drafts: {
        [chatDraftKey(ADDRESS)]: legacyRow("legacy edited", "draft-edited"),
        [chatDraftKey(OTHER_ADDRESS)]: legacyRow("legacy other", "draft-other"),
        [chatDraftKey(UNTOUCHED_ADDRESS)]: legacyRow(
          "legacy untouched",
          "draft-untouched",
        ),
      },
    },
    version: 1,
  }),
};

/** A window of `accountId`: signed in before its composer store loads. */
async function openAs(
  main: DesktopStateTestMain,
  windowId: string,
  accountId: string,
): Promise<DraftWindow> {
  await launchDesktopDraftWindow(main, windowId, null);
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: accountId, username: accountId },
    profile: {
      userId: accountId,
      userName: accountId,
      email: `${accountId}@example.test`,
    },
  });
  const composer = await import("@/stores/composer/composer-draft-store");
  const { whenDraftRecordServed } =
    await import("@/lib/persist/desktop-drafts");
  await whenDraftRecordServed(COMPOSER_KEY);
  return {
    composer,
    budget: await import("@/lib/composer/landing-image-budget"),
    interviews: await import("@/stores/composer/interview-draft-store"),
    newConversations:
      await import("@/stores/epics/new-conversation-modal-store"),
  };
}

function contentAt(draftWindow: DraftWindow, address: typeof ADDRESS): unknown {
  return draftWindow.composer.useComposerDraftStore.getState().drafts[
    chatDraftKey(address)
  ]?.content;
}

async function seededMain(): Promise<DesktopStateTestMain> {
  const main = await launchMain();
  await openLegacyComposerWindow(main, "seed", LEGACY_SEED);
  return main;
}

/** The keys main's saved composer record holds, as a build that predates account scoping decodes them. */
async function savedKeys(main: DesktopStateTestMain) {
  await main.flush();
  const record = JSON.parse(
    await readFile(
      join(main.directory, "composer-drafts-by-task.json"),
      "utf8",
    ),
  ) as { body: { state: { drafts: Record<string, string> } } };
  const keys = Object.keys(record.body.state.drafts);
  return {
    keys,
    rows: record.body.state.drafts,
    releasedDecoderReads: keys.filter(
      (key) => chatDraftAddressFromKey(key) !== null,
    ),
  };
}

it("keeps a legacy row the first account edited from the next account and from builds that predate account scoping", async () => {
  const main = await seededMain();
  const first = await openAs(main, "a1", ACCOUNT_A);
  expect(contentAt(first, ADDRESS)).toEqual(doc("legacy edited"));
  first.composer.useComposerDraftStore
    .getState()
    .replaceDraft(ADDRESS, doc("edited as A"), null);
  expect(contentAt(first, ADDRESS)).toEqual(doc("edited as A"));

  const saved = await savedKeys(main);
  expect(saved.keys).toContain(
    scopedComposerDraftKey(ACCOUNT_A, chatDraftKey(ADDRESS)),
  );
  // Only the rows nobody edited stay readable to the released decoder.
  expect
    .soft(saved.releasedDecoderReads.sort())
    .toEqual(
      [chatDraftKey(OTHER_ADDRESS), chatDraftKey(UNTOUCHED_ADDRESS)].sort(),
    );

  const second = await openAs(main, "b1", ACCOUNT_B);
  expect(contentAt(second, ADDRESS)).toBeUndefined();
  expect(contentAt(second, UNTOUCHED_ADDRESS)).toEqual(doc("legacy untouched"));

  const third = await openAs(main, "a2", ACCOUNT_A);
  expect(contentAt(third, ADDRESS)).toEqual(doc("edited as A"));
  expect(contentAt(third, UNTOUCHED_ADDRESS)).toEqual(doc("legacy untouched"));
});

/** A is the first to claim the legacy row; B's window has not yet been told. */
async function claimedByAWhileBIsBehind() {
  const main = await seededMain();
  const held = holdComposerProjections(main, "b1");
  const asA = await openAs(main, "a1", ACCOUNT_A);
  const asB = await openAs(main, "b1", ACCOUNT_B);
  expect(contentAt(asB, ADDRESS)).toEqual(doc("legacy edited"));
  held.hold();
  asA.composer.useComposerDraftStore
    .getState()
    .replaceDraft(ADDRESS, doc("edited as A"), null);
  await main.flush();
  expect(held.count()).toBeGreaterThan(0);
  return { main, held, asB };
}

it("leaves one owner of a legacy row two accounts claimed at once: a write B built on the outdated row neither persists the inherited content nor overwrites A", async () => {
  const { main, held, asB } = await claimedByAWhileBIsBehind();
  // B still holds the unowned row, so this edit builds on its legacy content.
  asB.composer.useComposerDraftStore
    .getState()
    .replaceDraft(ADDRESS, doc("legacy edited, then B"), null);
  await main.flush();
  held.release();
  await main.flush();

  const saved = await savedKeys(main);
  expect.soft(saved.releasedDecoderReads).not.toContain(chatDraftKey(ADDRESS));
  expect(saved.keys).toContain(
    scopedComposerDraftKey(ACCOUNT_A, chatDraftKey(ADDRESS)),
  );
  expect(
    saved.keys.filter(
      (key) =>
        key.startsWith(`acct:${ACCOUNT_B}:`) &&
        key.endsWith(chatDraftKey(ADDRESS)),
    ),
  ).toEqual([]);
  expect(contentAt(await openAs(main, "a2", ACCOUNT_A), ADDRESS)).toEqual(
    doc("edited as A"),
  );
  expect(
    contentAt(await openAs(main, "b2", ACCOUNT_B), ADDRESS),
  ).toBeUndefined();
});

it("keeps B's own new draft at the address after B was told A claimed the legacy row", async () => {
  const { main, held, asB } = await claimedByAWhileBIsBehind();
  held.release();
  await main.flush();

  asB.composer.useComposerDraftStore
    .getState()
    .replaceDraft(ADDRESS, doc("B's own new draft"), null);
  const saved = await savedKeys(main);
  expect(saved.keys).toEqual(
    expect.arrayContaining([
      scopedComposerDraftKey(ACCOUNT_A, chatDraftKey(ADDRESS)),
      scopedComposerDraftKey(ACCOUNT_B, chatDraftKey(ADDRESS)),
    ]),
  );
  // Two accounts' rows never share one draft identity.
  const idOf = (account: string) =>
    (
      JSON.parse(
        saved.rows[scopedComposerDraftKey(account, chatDraftKey(ADDRESS))] ??
          "{}",
      ) as { draftId?: string }
    ).draftId;
  expect(idOf(ACCOUNT_B)).toBeDefined();
  expect(idOf(ACCOUNT_B)).not.toEqual(idOf(ACCOUNT_A));
  expect(contentAt(await openAs(main, "a2", ACCOUNT_A), ADDRESS)).toEqual(
    doc("edited as A"),
  );
  expect(contentAt(await openAs(main, "b2", ACCOUNT_B), ADDRESS)).toEqual(
    doc("B's own new draft"),
  );
});

/** What main's saved composer record holds beside its rows. */
async function savedSidecars(main: DesktopStateTestMain) {
  await main.flush();
  const record = JSON.parse(
    await readFile(
      join(main.directory, "composer-drafts-by-task.json"),
      "utf8",
    ),
  ) as {
    body: {
      state: {
        draftSlotsByAddress: Record<string, { draftId: string } | undefined>;
        canvasByWindow: Record<string, Record<string, string> | undefined>;
      };
    };
  };
  return record.body.state;
}

const savedLegacyRow = (text: string, draftId: string) =>
  JSON.stringify({
    content: doc(text),
    selection: null,
    browserAnnotations: [],
    resetEpoch: 0,
    revision: 1,
    draftId,
    hostRevision: 0,
    lastTouchedAt: 1_700_000_000_000,
    generation: 1,
    syncedGeneration: 0,
    ownerHostId: null,
    origin: null,
    supersedes: null,
    publication: null,
    chatTitle: null,
    epicTitle: null,
    opening: null,
  });

it("moves a legacy row's lease and window canvas annotation with it on the claim, and keeps the legacy key gone after the claimed draft is deleted", async () => {
  const main = await launchMain();
  const canonical = chatDraftKey(ADDRESS);
  const scoped = scopedComposerDraftKey(ACCOUNT_A, canonical);
  await main.service.setItem({
    requestId: "seed-legacy-composer-record",
    id: { key: COMPOSER_KEY, accountId: null },
    value: {
      version: 1,
      state: {
        drafts: {
          [canonical]: savedLegacyRow("legacy edited", "draft-edited"),
          [chatDraftKey(OTHER_ADDRESS)]: savedLegacyRow(
            "legacy other",
            "draft-other",
          ),
          [chatDraftKey(UNTOUCHED_ADDRESS)]: savedLegacyRow(
            "legacy untouched",
            "draft-untouched",
          ),
        },
        pendingSubmittedDraftDeletes: {},
        draftSlotsByAddress: {
          [canonical]: { draftId: "draft-edited", used: true },
        },
        canvasByWindow: {
          a1: { [canonical]: JSON.stringify([canvasAnnotation("c1", null)]) },
        },
      },
    },
  });
  await main.flush();

  const asA = await openAs(main, "a1", ACCOUNT_A);
  expect(
    asA.composer.useComposerDraftStore.getState().drafts[canonical]
      ?.browserAnnotations,
  ).toMatchObject([{ annotationId: "c1" }]);
  asA.composer.useComposerDraftStore
    .getState()
    .replaceDraft(ADDRESS, doc("edited as A"), null);
  expect(asA.composer.readComposerDraftSnapshot(ADDRESS).draftId).toBe(
    "draft-edited",
  );

  // The exact source row's lease and annotation follow it to the claimant's key.
  const claimed = await savedSidecars(main);
  expect(claimed.draftSlotsByAddress[scoped]).toMatchObject({
    draftId: "draft-edited",
  });
  expect(claimed.draftSlotsByAddress[canonical]).toBeUndefined();
  expect(Object.keys(claimed.canvasByWindow.a1 ?? {})).toEqual([scoped]);

  expect(asA.composer.applyComposerHostDelete("draft-edited")).toBe(true);
  const deleted = await savedKeys(main);
  expect(deleted.keys).not.toContain(canonical);
  expect(deleted.releasedDecoderReads.sort()).toEqual(
    [chatDraftKey(OTHER_ADDRESS), chatDraftKey(UNTOUCHED_ADDRESS)].sort(),
  );
  expect(
    (await savedSidecars(main)).draftSlotsByAddress[canonical],
  ).toBeUndefined();

  for (const [windowId, account] of [
    ["b1", ACCOUNT_B],
    ["a2", ACCOUNT_A],
  ] as const) {
    const reloaded = await openAs(main, windowId, account);
    expect(contentAt(reloaded, UNTOUCHED_ADDRESS)).toEqual(
      doc("legacy untouched"),
    );
    expect(contentAt(reloaded, OTHER_ADDRESS)).toEqual(doc("legacy other"));
    expect(contentAt(reloaded, ADDRESS)).not.toEqual(doc("legacy edited"));
    expect(contentAt(reloaded, ADDRESS)).not.toEqual(doc("edited as A"));
  }
});

const ownedRow = (text: string, draftId: string, accountId: string) =>
  JSON.stringify({
    ...(JSON.parse(savedLegacyRow(text, draftId)) as object),
    accountId,
  });

type SavedCanvasEntry =
  | { annotationId: string }[]
  | { live: { annotationId: string }[] };

const annotationIdsOf = (entry: SavedCanvasEntry) =>
  Array.isArray(entry) ? entry : entry.live;

/** The annotation ids main's saved record holds for window `windowId`, by the draft key they ride under. */
async function savedCanvasIds(main: DesktopStateTestMain, windowId: string) {
  const byKey = (await savedSidecars(main)).canvasByWindow[windowId] ?? {};
  return Object.fromEntries(
    Object.entries(byKey).map(([key, value]) => [
      key,
      annotationIdsOf(JSON.parse(value) as SavedCanvasEntry).map(
        (annotation) => annotation.annotationId,
      ),
    ]),
  );
}

it("keeps a canonical canvas annotation with the account that owns the canonical row when another account's scoped row holds the same address", async () => {
  const main = await launchMain();
  const canonical = chatDraftKey(ADDRESS);
  const scopedA = scopedComposerDraftKey(ACCOUNT_A, canonical);
  const scopedB = scopedComposerDraftKey(ACCOUNT_B, canonical);
  await main.service.setItem({
    requestId: "seed-canonical-owned-and-scoped-rows",
    id: { key: COMPOSER_KEY, accountId: null },
    value: {
      version: 1,
      state: {
        drafts: {
          [canonical]: ownedRow("A canonical row", "draft-a", ACCOUNT_A),
          [scopedB]: ownedRow("B scoped row", "draft-b", ACCOUNT_B),
        },
        pendingSubmittedDraftDeletes: {},
        canvasByWindow: {
          w1: { [canonical]: JSON.stringify([canvasAnnotation("c1", null)]) },
        },
      },
    },
  });
  await main.flush();

  const asB = await openAs(main, "w1", ACCOUNT_B);
  expect(contentAt(asB, ADDRESS)).toEqual(doc("B scoped row"));
  expect(asB.composer.readComposerDraftSnapshot(ADDRESS)).toMatchObject({
    draftId: "draft-b",
    browserAnnotations: [],
  });
  const afterB = await savedCanvasIds(main, "w1");
  expect(Object.keys(afterB)).not.toContain(scopedB);
  expect(Object.values(afterB).flat()).toEqual(["c1"]);
  expect(
    Object.keys(afterB).every((key) => key === canonical || key === scopedA),
  ).toBe(true);
  const rowsAfterB = (await savedKeys(main)).rows;
  expect(JSON.parse(rowsAfterB[scopedB] ?? "{}")).toMatchObject({
    draftId: "draft-b",
    browserAnnotations: [],
  });

  const asA = await openAs(main, "w1", ACCOUNT_A);
  expect(contentAt(asA, ADDRESS)).toEqual(doc("A canonical row"));
  expect(asA.composer.readComposerDraftSnapshot(ADDRESS)).toMatchObject({
    draftId: "draft-a",
    browserAnnotations: [{ annotationId: "c1" }],
  });
  const afterA = await savedCanvasIds(main, "w1");
  expect(Object.keys(afterA)).not.toContain(scopedB);
  expect(Object.values(afterA).flat()).toEqual(["c1"]);
  expect(
    (await savedKeys(main)).keys
      .filter((key) => key.endsWith(canonical))
      .sort(),
  ).toEqual([scopedA, scopedB].sort());
});
