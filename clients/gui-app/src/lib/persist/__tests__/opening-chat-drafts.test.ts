import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const preferenceState = vi.hoisted(() => ({
  desktop: false,
  current: true,
  listeners: new Set<() => void>(),
}));

vi.mock("../preference-storage", () => ({
  accountWriteLifetimeCurrent: () => preferenceState.current,
  captureAccountWriteLifetime: () => ({ accountId: "account-a" }),
  desktopOpeningDraft: vi.fn(),
  desktopPreferencesBridged: () => preferenceState.desktop,
  subscribeAccountPreferences: (listener: () => void) => {
    preferenceState.listeners.add(listener);
    return () => preferenceState.listeners.delete(listener);
  },
}));

import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { COMPOSER_DRAFTS_KEY } from "@traycer-clients/shared/draft-entry-operations";
import {
  changeOpeningDraft,
  destinationKey,
  openingDraftPartitionSchema,
  type DraftDestination,
} from "@traycer-clients/shared/opening-chat-draft";
import {
  OPENING_DRAFT_DB_NAME,
  openDraftWriter,
  purgeOpeningDrafts,
  purgeTaskOpeningDrafts,
} from "../opening-chat-drafts";

const scope: DraftDestination = {
  accountId: "account-a",
  environmentId: null,
  hostId: "host-a",
  epicId: "epic-a",
  chatId: "chat-a",
  ownerUserId: "account-a",
};

function legacyRow(content: unknown, draftId: string): string {
  return JSON.stringify({
    content,
    selection: null,
    browserAnnotations: [],
    resetEpoch: 0,
    revision: 2,
    draftId,
    hostRevision: 0,
    lastTouchedAt: 1,
    generation: 2,
    syncedGeneration: 0,
    ownerHostId: "host-a",
    origin: "own",
    supersedes: null,
    publication: null,
    chatTitle: null,
    epicTitle: null,
  });
}

async function readPrivatePartition(key: string): Promise<unknown> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(OPENING_DRAFT_DB_NAME, 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("Draft database unavailable"));
  });
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction("notes").objectStore("notes").get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error("Draft record unavailable"));
    });
  } finally {
    db.close();
  }
}

describe("private opening chat drafts", () => {
  beforeEach(async () => {
    preferenceState.desktop = false;
    preferenceState.current = true;
    for (const listener of preferenceState.listeners) listener();
    await Promise.resolve();
    await purgeTaskOpeningDrafts("cleanup");
    window.localStorage.clear();
    window.sessionStorage.clear();
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(OPENING_DRAFT_DB_NAME);
      request.onsuccess = () => resolve();
      request.onerror = () =>
        reject(
          request.error ?? new Error("Draft database cleanup unavailable"),
        );
      request.onblocked = () =>
        reject(new Error("Draft database is still open"));
    });
  });

  it("keeps a private note separate from a legacy row and its session sidecars", async () => {
    const key = chatDraftKey({ epicId: scope.epicId, chatId: scope.chatId });
    const row = legacyRow(
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "rich base" },
              { type: "hardBreak" },
            ],
          },
        ],
      },
      "legacy-draft",
    );
    const sidecarKey = `${COMPOSER_DRAFTS_KEY}:canvasByWindow:legacy-window`;
    const sidecar = JSON.stringify({
      [key]: [{ annotationId: "private-marker" }],
    });
    window.localStorage.setItem(COMPOSER_DRAFTS_KEY, row);
    window.localStorage.setItem(sidecarKey, sidecar);

    const writer = await openDraftWriter(
      scope,
      "pane-a",
      new AbortController().signal,
    );
    expect(writer).not.toBeNull();
    if (writer === null) throw new Error("opening writer was not admitted");
    expect(writer.initial).toMatchObject({
      text: "",
      separate: true,
      unverified: true,
      edited: false,
    });
    expect(
      await writer.save({
        ...writer.initial,
        text: "new local note",
        selection: { from: 14, to: 14 },
        sequence: 1,
        edited: true,
      }),
    ).toBe(true);
    expect(
      await writer.finish({
        ...writer.initial,
        text: "new local note",
        selection: { from: 14, to: 14 },
        sequence: 1,
        edited: true,
      }),
    ).toEqual({ kind: "conflict" });

    expect(window.localStorage.getItem(COMPOSER_DRAFTS_KEY)).toBe(row);
    expect(window.localStorage.getItem(sidecarKey)).toBe(sidecar);
    const destination = destinationKey(scope);
    const partition = openingDraftPartitionSchema.parse({
      [destination]: await readPrivatePartition(destination),
    });
    expect(Object.values(partition[destination] ?? {})).toContainEqual(
      expect.objectContaining({ text: "new local note", separate: true }),
    );
  });

  it("keeps both equal-sequence browser writers instead of choosing by revision", () => {
    const request = (writer: string, epoch: string) => ({
      scope,
      writer,
      epoch,
      action: { kind: "begin" as const, draftId: `draft-${writer}` },
    });
    const first = changeOpeningDraft({}, request("tab-a", "epoch-a"), {
      row: undefined,
      sidecars: [],
    });
    const second = changeOpeningDraft(
      first.partition,
      request("tab-b", "epoch-b"),
      { row: undefined, sidecars: [] },
    );
    const partition = openingDraftPartitionSchema.parse(second.partition);
    expect(Object.keys(partition[destinationKey(scope)] ?? {}).sort()).toEqual([
      "tab-a",
      "tab-b",
    ]);
    expect(
      changeOpeningDraft(
        partition,
        {
          ...request("tab-a", "epoch-a"),
          action: {
            kind: "save",
            edit: { text: "A", selection: null, sequence: 1, edited: true },
          },
        },
        { row: undefined, sidecars: [] },
      ).result,
    ).toEqual({ kind: "saved" });
    expect(
      changeOpeningDraft(
        partition,
        {
          ...request("tab-b", "epoch-b"),
          action: {
            kind: "save",
            edit: { text: "B", selection: null, sequence: 1, edited: true },
          },
        },
        { row: undefined, sidecars: [] },
      ).result,
    ).toEqual({ kind: "saved" });
  });

  it("keeps rich and sidecar-only bases unchanged when an opening editor is untouched", () => {
    const request = {
      scope,
      writer: "tab-a",
      epoch: "epoch-a",
      action: { kind: "begin" as const, draftId: "draft-a" },
    };
    const rich = changeOpeningDraft({}, request, {
      row: legacyRow(
        {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "rich" },
                { type: "mention", attrs: { id: "m1" } },
              ],
            },
          ],
        },
        "rich-draft",
      ),
      sidecars: [],
    });
    const noOp = changeOpeningDraft(
      rich.partition,
      {
        ...request,
        action: { kind: "finish", sequence: 0, draftId: "draft-a" },
      },
      {
        row: legacyRow(
          {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "rich" },
                  { type: "mention", attrs: { id: "m1" } },
                ],
              },
            ],
          },
          "rich-draft",
        ),
        sidecars: [],
      },
    );
    expect(noOp.result).toEqual({ kind: "unchanged" });
    expect(noOp.adopted).toBeUndefined();

    const sidecarOnly = changeOpeningDraft({}, request, {
      row: null,
      sidecars: ["annotation"],
    });
    const sidecarNoOp = changeOpeningDraft(
      sidecarOnly.partition,
      {
        ...request,
        action: { kind: "finish", sequence: 0, draftId: "draft-a" },
      },
      { row: null, sidecars: ["annotation"] },
    );
    expect(sidecarNoOp.result).toEqual({ kind: "unchanged" });
    expect(sidecarNoOp.adopted).toBeUndefined();
  });

  it("serializes concurrent browser edits from separate panes without losing either note", async () => {
    const firstSignal = new AbortController();
    const secondSignal = new AbortController();
    const [first, second] = await Promise.all([
      openDraftWriter(scope, "pane-a", firstSignal.signal),
      openDraftWriter(scope, "pane-b", secondSignal.signal),
    ]);
    if (first === null || second === null)
      throw new Error("opening writers were not admitted");

    const firstEdit = {
      ...first.initial,
      text: "note A",
      selection: { from: 6, to: 6 },
      sequence: 1,
      edited: true,
    };
    const secondEdit = {
      ...second.initial,
      text: "note B",
      selection: { from: 6, to: 6 },
      sequence: 1,
      edited: true,
    };
    expect(
      await Promise.all([first.save(firstEdit), second.save(secondEdit)]),
    ).toEqual([true, true]);

    const destination = destinationKey(scope);
    const partition = openingDraftPartitionSchema.parse({
      [destination]: await readPrivatePartition(destination),
    });
    expect(Object.values(partition[destination] ?? {})).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: "note A", edited: true }),
        expect.objectContaining({ text: "note B", edited: true }),
      ]),
    );
    firstSignal.abort();
    secondSignal.abort();
  });

  it("recovers another pane's saved note for the same task and chat", async () => {
    const destination = destinationKey(scope);
    const untouchedSignal = new AbortController();
    const untouched = await openDraftWriter(
      scope,
      "pane-untouched",
      untouchedSignal.signal,
    );
    if (untouched === null)
      throw new Error("untouched opening writer was not admitted");
    expect(await readPrivatePartition(destination)).toBeUndefined();
    untouchedSignal.abort();
    expect(await readPrivatePartition(destination)).toBeUndefined();

    const firstSignal = new AbortController();
    const secondSignal = new AbortController();
    const first = await openDraftWriter(scope, "pane-a", firstSignal.signal);
    if (first === null) throw new Error("opening writer was not admitted");
    const note = {
      ...first.initial,
      text: "recoverable note",
      selection: { from: 16, to: 16 },
      sequence: 1,
      edited: true,
    };

    expect(await first.save(note)).toBe(true);
    firstSignal.abort();

    const second = await openDraftWriter(scope, "pane-b", secondSignal.signal);
    if (second === null) throw new Error("opening writer was not admitted");
    expect(second.otherNotes).toBe(true);
    expect(await second.recover?.()).toEqual(["recoverable note"]);
    const partition = openingDraftPartitionSchema.parse({
      [destination]: await readPrivatePartition(destination),
    });
    expect(Object.keys(partition[destination] ?? {})).toHaveLength(1);
    secondSignal.abort();
  });

  it("keeps a failed browser save only for its exact pane until sign-out", async () => {
    const open = vi.spyOn(indexedDB, "open").mockImplementation(() => {
      throw new Error("IndexedDB unavailable");
    });
    const signal = new AbortController();
    const againSignal = new AbortController();
    const otherSignal = new AbortController();
    const signedOutSignal = new AbortController();
    try {
      const failed = await openDraftWriter(
        scope,
        "pane-reopened",
        signal.signal,
      );
      if (failed === null) throw new Error("opening writer was not admitted");
      expect(open).toHaveBeenCalled();
      expect(failed.unsaved).toBe(true);
      const note = {
        ...failed.initial,
        text: "private memory note",
        selection: { from: 19, to: 19 },
        sequence: 1,
        edited: true,
      };
      expect(await failed.save(note)).toBe(false);
      signal.abort();

      const reopened = await openDraftWriter(
        scope,
        "pane-reopened",
        againSignal.signal,
      );
      if (reopened === null)
        throw new Error("reopened writer was not admitted");
      expect(reopened.initial).toMatchObject({
        text: note.text,
        selection: note.selection,
        sequence: note.sequence,
        separate: true,
        edited: true,
      });
      expect(reopened.initial.epoch).not.toBe(note.epoch);
      expect(await failed.save({ ...note, text: "late", sequence: 2 })).toBe(
        false,
      );

      const sibling = await openDraftWriter(
        scope,
        "pane-sibling",
        otherSignal.signal,
      );
      if (sibling === null) throw new Error("sibling writer was not admitted");
      expect(sibling.initial.text).toBe("");
      expect(sibling.initial.edited).toBe(false);
      const differentHost = await openDraftWriter(
        { ...scope, hostId: "host-b" },
        "pane-reopened",
        otherSignal.signal,
      );
      expect(differentHost?.initial.text).toBe("");
      expect(await differentHost?.recover?.()).toEqual([]);

      preferenceState.current = false;
      for (const listener of preferenceState.listeners) listener();
      preferenceState.current = true;
      const signedOutReopen = await openDraftWriter(
        scope,
        "pane-reopened",
        signedOutSignal.signal,
      );
      if (signedOutReopen === null)
        throw new Error("writer after sign-out was not admitted");
      expect(signedOutReopen.initial.text).toBe("");
      expect(signedOutReopen.initial.edited).toBe(false);
    } finally {
      signal.abort();
      againSignal.abort();
      otherSignal.abort();
      signedOutSignal.abort();
      open.mockRestore();
    }
  });

  it("purges the targeted note even when storage fails after opening", async () => {
    const first = new AbortController();
    const returned = new AbortController();
    const probe = new AbortController();
    const writer = await openDraftWriter(scope, "pane", first.signal);
    if (!writer) throw new Error("Opening writer was not admitted");
    expect(writer.unsaved).toBe(false);
    const open = vi.spyOn(indexedDB, "open").mockImplementation(() => {
      throw new Error("Storage disabled");
    });
    try {
      const save = writer.save({
        ...writer.initial,
        edited: true,
        sequence: 1,
        text: "unsaved",
      });
      first.abort("left");
      const reopened = await openDraftWriter(scope, "pane", returned.signal);
      expect(await save).toBe(false);
      expect(reopened?.initial.text).toBe("unsaved");
      returned.abort("left");
      const target = { hostId: scope.hostId, chatId: scope.chatId };
      await expect(purgeOpeningDrafts(scope.epicId, target)).rejects.toThrow(
        "Storage disabled",
      );
      const after = await openDraftWriter(scope, "pane", probe.signal);
      expect(after?.initial.text).toBe("");
    } finally {
      first.abort();
      returned.abort();
      probe.abort();
      open.mockRestore();
    }
  });

  it("excludes active writers, empty edits, and other scopes while keeping browser recovery read-only", async () => {
    const activeSignal = new AbortController();
    const active = await openDraftWriter(
      scope,
      "pane-active",
      activeSignal.signal,
    );
    if (active === null)
      throw new Error("active opening writer was not admitted");
    expect(
      await active.save({
        ...active.initial,
        text: "active sibling note",
        selection: { from: 19, to: 19 },
        sequence: 1,
        edited: true,
      }),
    ).toBe(true);

    const emptySignal = new AbortController();
    const empty = await openDraftWriter(
      scope,
      "pane-empty",
      emptySignal.signal,
    );
    if (empty === null)
      throw new Error("empty opening writer was not admitted");
    expect(
      await empty.save({
        ...empty.initial,
        text: "",
        selection: null,
        sequence: 1,
        edited: true,
      }),
    ).toBe(true);
    emptySignal.abort();

    for (const [index, otherScope] of [
      { ...scope, environmentId: "env-other" },
      { ...scope, hostId: "host-other" },
      { ...scope, epicId: "epic-other" },
      { ...scope, chatId: "chat-other" },
    ].entries()) {
      const otherSignal = new AbortController();
      const other = await openDraftWriter(
        otherScope,
        `pane-other-${index}`,
        otherSignal.signal,
      );
      if (other === null)
        throw new Error("other-scope opening writer was not admitted");
      expect(
        await other.save({
          ...other.initial,
          text: `other scope note ${index}`,
          selection: null,
          sequence: 1,
          edited: true,
        }),
      ).toBe(true);
      otherSignal.abort();
    }

    const probeSignal = new AbortController();
    const probe = await openDraftWriter(
      scope,
      "pane-probe",
      probeSignal.signal,
    );
    if (probe === null)
      throw new Error("probe opening writer was not admitted");
    expect(probe.otherNotes).toBe(false);
    expect(await probe.recover?.()).toEqual([]);
    probeSignal.abort();

    const abandonedSignal = new AbortController();
    const abandoned = await openDraftWriter(
      scope,
      "pane-abandoned",
      abandonedSignal.signal,
    );
    if (abandoned === null)
      throw new Error("abandoned opening writer was not admitted");
    expect(
      await abandoned.save({
        ...abandoned.initial,
        text: "abandoned browser note",
        selection: { from: 22, to: 22 },
        sequence: 1,
        edited: true,
      }),
    ).toBe(true);
    abandonedSignal.abort();

    const reopenedSignal = new AbortController();
    const reopened = await openDraftWriter(
      { ...scope, baseOwnerUserId: null },
      "pane-changed-tile",
      reopenedSignal.signal,
    );
    if (reopened === null)
      throw new Error("reopened opening writer was not admitted");
    expect(reopened.otherNotes).toBe(true);
    expect(await reopened.recover?.()).toEqual(["abandoned browser note"]);
    expect(await reopened.recover?.()).toEqual(["abandoned browser note"]);

    reopenedSignal.abort();
    expect(await reopened.recover?.()).toEqual([]);
    activeSignal.abort();
  });

  it("saves the final IME edit after the pane aborts as unavailable", async () => {
    const signal = new AbortController();
    const writer = await openDraftWriter(scope, "pane-ime", signal.signal);
    if (writer === null) throw new Error("opening writer was not admitted");
    signal.abort("unavailable");
    const finalEdit = {
      ...writer.initial,
      text: "final composed word",
      selection: { from: 19, to: 19 },
      sequence: 1,
      edited: true,
    };

    expect(await writer.save(finalEdit)).toBe(true);
    const destination = destinationKey(scope);
    const partition = openingDraftPartitionSchema.parse({
      [destination]: await readPrivatePartition(destination),
    });
    expect(Object.values(partition[destination] ?? {})).toContainEqual(
      expect.objectContaining({ text: "final composed word", edited: true }),
    );
  });

  it("purges only the selected task's private browser notes", async () => {
    const firstScope = { ...scope, chatId: "chat-a" };
    const secondScope = { ...scope, chatId: "chat-b" };
    const otherTask = { ...scope, epicId: "epic-other", chatId: "chat-c" };
    const targets = [firstScope, secondScope, otherTask];
    for (const [index, target] of targets.entries()) {
      const writer = await openDraftWriter(
        target,
        `pane-${index}`,
        new AbortController().signal,
      );
      if (writer === null) throw new Error("opening writer was not admitted");
      const note = {
        ...writer.initial,
        text: `private note ${index}`,
        selection: { from: 14, to: 14 },
        sequence: 1,
        edited: true,
      };
      expect(await writer.save(note)).toBe(true);
    }

    await purgeTaskOpeningDrafts(scope.epicId);

    expect(
      await readPrivatePartition(destinationKey(firstScope)),
    ).toBeUndefined();
    expect(
      await readPrivatePartition(destinationKey(secondScope)),
    ).toBeUndefined();
    expect(
      JSON.stringify(await readPrivatePartition(destinationKey(otherTask))),
    ).toContain("private note 2");
  });
});
