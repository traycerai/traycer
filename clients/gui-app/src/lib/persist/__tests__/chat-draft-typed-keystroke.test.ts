import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { expect, it, vi } from "vitest";
import {
  address,
  createMirroredDraftDeliveryHarness,
  target,
} from "./mirrored-draft-delivery-test-support";
import { openChatWithMainAuth } from "./chat-draft-send-recovery.fixture";
import type { DesktopStateTestMain } from "./desktop-state-test-bridge";

vi.mock("@/lib/composer/strip-base64-image-nodes", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/composer/strip-base64-image-nodes")
    >();
  return {
    ...actual,
    stripBase64ImageNodesWithSelection: vi.fn(
      actual.stripBase64ImageNodesWithSelection,
    ),
  };
});

const COMPOSER_KEY = "traycer-gui-app:composer-drafts-by-task";

const harness = createMirroredDraftDeliveryHarness();
const { openRenderer } = harness;

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

/** Main's saved composer record, once main has written what it holds. */
async function savedComposerRecord(
  main: DesktopStateTestMain,
): Promise<string> {
  await main.flush();
  return readFile(join(main.directory, "composer-drafts-by-task.json"), "utf8");
}

/**
 * Opens a window whose composer record writes are counted, over a main that
 * has signed `account-a` in.
 */
async function openTypingWindow() {
  const opened = await openChatWithMainAuth(harness);
  const { main, ledger } = opened;
  const composerWrites: string[] = [];
  const openWindow = main.openWindow.bind(main);
  vi.spyOn(main, "openWindow").mockImplementation((windowId) => {
    const bridge = openWindow(windowId);
    const setItem = bridge.setItem.bind(bridge);
    bridge.setItem = (request) => {
      if (request.id.key === COMPOSER_KEY) composerWrites.push(windowId);
      return setItem(request);
    };
    return bridge;
  });
  const renderer = await openRenderer(main, ledger, "w2");
  const authored = vi.spyOn(renderer.landingSends, "call");
  const authoredEdits = () =>
    authored.mock.calls.filter(([request]) => request.kind === "author-draft")
      .length;
  await main.flush();
  composerWrites.length = 0;
  return { ...opened, renderer, composerWrites, authoredEdits };
}

it("admits a typed edit as one authored edit with no composer record write, and main keeps the typed row under the window's stamp", async () => {
  const { main, renderer, composerWrites, authoredEdits } =
    await openTypingWindow();
  const store = renderer.composer.useComposerDraftStore.getState();

  store.setAuthoredSnapshot(address, typed("typed"), { from: 6, to: 6 });

  expect(composerWrites).toEqual([]);
  expect(authoredEdits()).toBe(1);
  const row = renderer.composer.readComposerDraftSnapshot(address);
  expect(row.draftEditId).toEqual(expect.any(String));
  expect(row.content).toEqual(typed("typed"));
  const saved = await savedComposerRecord(main);
  expect(composerWrites).toEqual([]);
  expect(saved).toContain("typed");
  expect(saved).toContain(String(row.draftEditId));
});

it("keeps the typed content when the window closes right after the keystroke", async () => {
  const { main, ledger, renderer } = await openTypingWindow();

  renderer.composer.useComposerDraftStore
    .getState()
    .setAuthoredSnapshot(address, typed("typed before the crash"), {
      from: 23,
      to: 23,
    });
  main.closeWindow("w2");
  await main.flush();

  const replacement = await openRenderer(main, ledger, "w3");
  expect(
    replacement.composer.readComposerDraftSnapshot(address).content,
  ).toEqual(typed("typed before the crash"));
});

it.each(["admitted", "refused"])(
  "serializes the same rows for a %s keystroke whether the window holds 1 or 41 other drafts",
  async (outcome) => {
    const { main, renderer } = await openTypingWindow();
    if (outcome === "refused") main.setSignedOut();
    const store = renderer.composer.useComposerDraftStore.getState();
    const { stripBase64ImageNodesWithSelection } =
      await import("@/lib/composer/strip-base64-image-nodes");
    const serialized = vi.mocked(stripBase64ImageNodesWithSelection);
    let otherDrafts = 0;
    async function addOtherDraftsTo(total: number) {
      for (; otherDrafts < total; otherDrafts += 1)
        store.setSnapshot(
          { epicId: address.epicId, chatId: `other-${otherDrafts}` },
          typed(`other ${otherDrafts}`),
          null,
        );
      await main.flush();
    }
    async function rowsSerializedByAKeystroke(text: string) {
      serialized.mockClear();
      store.setAuthoredSnapshot(address, typed(text), { from: 2, to: 2 });
      const rows = serialized.mock.calls.length;
      await main.flush();
      return rows;
    }

    await addOtherDraftsTo(1);
    const withFew = await rowsSerializedByAKeystroke("a");
    await addOtherDraftsTo(41);
    const withMany = await rowsSerializedByAKeystroke("ab");

    expect(withFew).toBeGreaterThan(0);
    expect(withFew).toBeLessThanOrEqual(2);
    expect(withMany).toBe(withFew);
  },
);

it.each(["signed-out", "signing-in"])(
  "writes a refused edit as a record write in the same keystroke, and the content survives a reopen when main is %s",
  async (status) => {
    const { main, ledger, renderer, composerWrites, authoredEdits } =
      await openTypingWindow();
    if (status === "signed-out") main.setSignedOut();
    else main.setSigningIn();

    renderer.composer.useComposerDraftStore
      .getState()
      .setAuthoredSnapshot(address, typed("refused edit"), {
        from: 13,
        to: 13,
      });

    expect(authoredEdits()).toBe(1);
    expect(
      renderer.composer.readComposerDraftSnapshot(address).draftEditId,
    ).toBe(undefined);
    expect(composerWrites).toEqual(["w2"]);
    expect(await savedComposerRecord(main)).toContain("refused edit");
    main.setSignedIn("account-a", "a@example.test");
    const reopened = await openRenderer(main, ledger, "w3");
    expect(
      reopened.composer.readComposerDraftSnapshot(address).content,
    ).toEqual(typed("refused edit"));
  },
);

it("writes a row carrying returned deliveries before it authors, then the stamp, so main keeps the deliveries", async () => {
  const { main, renderer, composerWrites, authoredEdits } =
    await openTypingWindow();
  const store = renderer.composer.useComposerDraftStore.getState();
  store.setSnapshot(address, typed("before"), null);
  renderer.composer.restoreComposerDraftIdentity(
    address,
    {
      draftDeliveries: [
        {
          draftId: "returned-delivery",
          target,
          sourceChatId: "another-chat",
        },
      ],
    },
    target.accountId,
  );
  await main.flush();
  expect(await savedComposerRecord(main)).toContain("returned-delivery");
  composerWrites.length = 0;

  store.setAuthoredSnapshot(address, typed("after"), { from: 6, to: 6 });

  expect(authoredEdits()).toBe(1);
  expect(composerWrites).toEqual(["w2", "w2"]);
  const row = renderer.composer.readComposerDraftSnapshot(address);
  expect(row.draftEditId).toEqual(expect.any(String));
  const saved = await savedComposerRecord(main);
  expect(saved).toContain("returned-delivery");
  expect(saved).toContain("after");
  expect(saved).toContain(String(row.draftEditId));
});
