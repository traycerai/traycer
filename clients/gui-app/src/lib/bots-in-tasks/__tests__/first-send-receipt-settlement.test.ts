/**
 * A recorded first Send receipt settles the draft's composer row once, however
 * it is finished: behind a readiness gate, across a sign-out, and
 * after a custody transaction that failed once the row had already been
 * detached. Over the rig in `first-send-test-support.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import type { DraftState } from "@/stores/composer/composer-draft-store";
import type { ChatDraft } from "@/stores/task-bots/chat-draft-store";
import {
  BOT,
  BOT_TARGET,
  type Dispatch,
  EPIC,
  type Rig,
  THREAD_TARGET,
  USER,
  bodyAddress,
  bodyText,
  chatRowArrives,
  created,
  doc,
  editBody,
  file,
  held,
  publication,
  reloaded,
  rig,
  sendOf,
  signIn,
  signInAs,
  startFirstSendTest,
  stored,
  typed,
  withAttachment,
} from "./first-send-test-support";

let abortWhen: (() => boolean) | null = null;
let aborted = false;
let afterCommit: {
  readonly when: () => boolean;
  readonly reached: () => void;
  readonly released: Promise<void>;
} | null = null;

beforeEach(() => {
  startFirstSendTest();
  abortWhen = null;
  aborted = false;
  afterCommit = null;
});

// Abort the real custody transaction once `abortWhen` holds: its callback has
// run by then and nothing has committed. Or, once `afterCommit.when` holds,
// hold the writer after the transaction committed and before it hears so.
vi.mock("idb-keyval", async (importOriginal) => {
  const idb = await importOriginal<typeof import("idb-keyval")>();
  return {
    ...idb,
    async promisifyRequest<T>(request: IDBRequest<T> | IDBTransaction) {
      const result = idb.promisifyRequest(request);
      const custody =
        "db" in request &&
        request.db.name === "traycer-chat-drafts" &&
        request.mode === "readwrite" &&
        request.objectStoreNames.contains("drafts")
          ? request
          : null;
      if (custody !== null && abortWhen?.() === true) {
        abortWhen = null;
        aborted = true;
        custody.abort();
      }
      const value = await result;
      if (custody !== null && afterCommit?.when() === true) {
        const gate = afterCommit;
        afterCommit = null;
        gate.reached();
        await gate.released;
      }
      return value;
    },
  };
});

const EMPTY_BODY: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

/** The composer record of a desktop window, not yet served: anything that waits for it waits here. */
function holdHydration(r: Rig) {
  const reached = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  vi.spyOn(r.composer, "pendingComposerDraftRecord").mockImplementation(() => {
    reached.resolve();
    return released.promise;
  });
  return { reached: reached.promise, release: () => released.resolve() };
}

/**
 * A first Send the host answered, its receipt recorded in the draft's custody
 * and its same-chat settlement held behind the composer record. `laterText` is
 * typed into the row while the request is out.
 */
async function receiptBehindHydration(
  r: Rig,
  draft: ChatDraft,
  laterText: string | null,
) {
  const { dispatch, started, answer } = held();
  const sending = sendOf(r, draft, dispatch);
  await started;
  const hydration = holdHydration(r);
  if (laterText !== null) editBody(r, draft, laterText);
  answer({ chatId: draft.chatId, resolution: "created" });
  const first = await Promise.race([
    hydration.reached.then(() => "held" as const),
    sending.then(() => "settled" as const),
  ]);
  expect(first).toBe("held");
  const receipt = await stored(r, draft);
  expect(receipt.pendingBodySettlement).toBeDefined();
  return { dispatch, sending, hydration, receipt };
}

// The real held desktop record is `first-send-receipt-held-record.test.ts`. The
// readiness gate here lets several settlers meet at one controlled point.
describe("settling a recorded same-chat receipt behind a readiness gate", () => {
  it("keeps the newer words of a competing send's delete tombstone that arrived while it waited", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "sent words");
    const address = bodyAddress(draft);
    const claimedId = r.composer.readComposerDraftSnapshot(address).draftId;
    if (claimedId === null) throw new Error("the opening has no draft ID");
    const newer = doc("sent words, then newer words");
    const { dispatch, sending, hydration } = await receiptBehindHydration(
      r,
      draft,
      "sent words, then newer words",
    );

    // The record that hydration serves holds the other device's delete of the
    // claimed row, with the newer words in its tombstone.
    expect(
      r.composer.applyComposerHostDeleteAtAddress(address, claimedId),
    ).toBe(true);
    hydration.release();
    await sending;

    expect((await stored(r, draft)).pendingBodySettlement).toBeUndefined();
    expect(bodyText(r, draft)).toEqual(newer);
    const row = r.composer.readComposerDraftSnapshot(address);
    expect(row.opening).toBeNull();
    expect(row.openingSendClaim).toBeUndefined();
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["signs out", false],
    ["signs out and returns", true],
  ] as const)(
    "does not settle for an owner who %s while it waited, and settles after the owner is back",
    async (_name, returns) => {
      const r = await rig();
      const draft = await typed(r, THREAD_TARGET, "sent words");
      const { dispatch, sending, hydration } = await receiptBehindHydration(
        r,
        draft,
        null,
      );

      const settled = publication(
        r,
        draft,
        (published) => published.pendingBodySettlement === undefined,
      );
      r.auth.useAuthStore.getState().setSignedOut();
      if (returns) signIn(r);
      hydration.release();
      await sending;

      if (!returns) {
        expect((await stored(r, draft)).pendingBodySettlement).toBeDefined();
        signIn(r);
      }
      await settled;
      expect(
        r.composer.readComposerDraftSnapshot(bodyAddress(draft)).opening,
      ).toBeNull();
      expect(bodyText(r, draft)).toEqual(EMPTY_BODY);
      expect(dispatch).toHaveBeenCalledTimes(1);
    },
  );

  it("settles a closed draft when a composer write starts inside the custody callback", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "sent words");
    const { dispatch, sending, hydration } = await receiptBehindHydration(
      r,
      draft,
      "sent words, then more",
    );
    const writeStarted = Promise.withResolvers<void>();
    const writeFinished = Promise.withResolvers<void>();
    let pending: Promise<void> | undefined;
    const drain = vi
      .spyOn(r.composer, "pendingComposerRecoveryWrite")
      .mockImplementation(() => pending);
    const refresh = vi
      .spyOn(r.composer, "refreshComposerRecoverySource")
      .mockImplementationOnce(() => {
        // Another address in the same composer record starts a write after
        // the outer check, while this transaction needs the served source.
        pending = writeFinished.promise;
        r.composer.useComposerDraftStore
          .getState()
          .setSnapshot(
            { epicId: EPIC, chatId: "unrelated-chat" },
            doc("unrelated edit"),
            null,
          );
        writeStarted.resolve();
        return null;
      });
    try {
      hydration.release();
      await writeStarted.promise;
      expect((await stored(r, draft)).pendingBodySettlement).toBeDefined();
      pending = undefined;
      writeFinished.resolve();
      await sending;

      expect((await stored(r, draft)).pendingBodySettlement).toBeUndefined();
      expect(bodyText(r, draft)).toEqual(doc("sent words, then more"));
      expect(r.composer.refreshComposerRecoverySource).toHaveBeenCalledTimes(2);
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(
        r.composer.readComposerDraftSnapshot({
          epicId: EPIC,
          chatId: "unrelated-chat",
        }).content,
      ).toEqual(doc("unrelated edit"));
    } finally {
      writeFinished.resolve();
      refresh.mockRestore();
      drain.mockRestore();
    }
  });

  it("settles once when a retry overlaps the Send's own finish, and a stale retry later leaves newer typing alone", async () => {
    const r = await rig();
    const draft = await typed(r, THREAD_TARGET, "sent words");
    const address = bodyAddress(draft);
    const { dispatch, sending, hydration, receipt } =
      await receiptBehindHydration(r, draft, "sent words, then more");

    const retry = r.send.finishRecordedReceipt(receipt);
    hydration.release();
    await Promise.all([sending, retry]);

    expect(bodyText(r, draft)).toEqual(doc("sent words, then more"));
    expect((await stored(r, draft)).pendingBodySettlement).toBeUndefined();

    editBody(r, draft, "typed after the settlement");
    const typedRow = r.composer.readComposerDraftSnapshot(address);
    // The receipt this retry holds still says a settlement is pending.
    await r.send.finishRecordedReceipt(receipt);

    expect(bodyText(r, draft)).toEqual(doc("typed after the settlement"));
    expect(r.composer.readComposerDraftSnapshot(address)).toMatchObject({
      draftId: typedRow.draftId,
      opening: null,
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
});

describe("a message that went to another chat", () => {
  const TARGET = "existing-thread";
  const ANCHORED = {
    ...BOT_TARGET,
    thread: { botChatId: BOT, anchorMessageId: "m-1", anchorAt: 3 },
  } as const;
  const destination = { epicId: EPIC, chatId: TARGET };
  const BYTES = new Uint8Array([1, 2, 3, 4]);

  /** The thread's draft holding `words`, with the destination chat's row here. */
  async function anchored(r: Rig, words: string): Promise<ChatDraft> {
    const draft = await typed(r, ANCHORED, words);
    await chatRowArrives(TARGET, USER);
    return draft;
  }

  it.each([
    ["created", false],
    ["created", true],
    ["appended", false],
    ["appended", true],
  ] as const)(
    "settles %s from the durable sibling edit (equal revisions: %s)",
    async (resolution, equalRevision) => {
      const a = await rig();
      const draft = await anchored(a, "initial words");
      const source = bodyAddress(draft);
      const b = await reloaded();
      signIn(b);
      if (equalRevision) editBody(a, draft, "words sent by A");
      const frozen = a.composer.readComposerDraftSnapshot(source);
      const { dispatch, started, answer } = held();
      const sending = sendOf(a, draft, dispatch);
      await started;

      editBody(b, draft, "newer words from B");
      const saved = b.composer.readComposerDraftSnapshot(source);
      expect(saved.draftId).toBe(frozen.draftId);
      expect(saved.revision).toBe(frozen.revision + (equalRevision ? 0 : 1));
      // The windows share disk, while the mirror update to A is still held.
      expect(bodyText(a, draft)).toEqual(frozen.content);
      const chatId = resolution === "created" ? draft.chatId : TARGET;
      answer({ chatId, resolution });
      await sending;
      const receipt = await stored(a, draft);
      await a.send.finishRecordedReceipt(receipt);

      expect(receipt).toMatchObject({ destination: chatId, issue: null });
      expect(receipt.pendingBodySettlement).toBeUndefined();
      expect(
        a.composer.readComposerDraftSnapshot({ epicId: EPIC, chatId }),
      ).toMatchObject({
        content: doc("newer words from B"),
        opening: null,
      });
      if (resolution === "appended")
        expect(bodyText(a, draft)).toEqual(EMPTY_BODY);
      expect(dispatch).toHaveBeenCalledTimes(1);
    },
  );

  /**
   * Sends with nothing typed afterwards. The source row detaches inside the
   * settlement's callback, and that transaction aborts before it commits.
   */
  async function sentThenInterrupted(
    r: Rig,
    resolution: "appended" | "reopened",
  ) {
    const draft = await anchored(r, "sent words");
    const address = bodyAddress(draft);
    const { dispatch, started, answer } = held();
    const sending = sendOf(r, draft, dispatch);
    await started;
    abortWhen = () =>
      r.composer.readComposerDraftSnapshot(address).opening === null;
    answer({ chatId: TARGET, resolution });
    await expect(sending).rejects.toBeDefined();
    abortWhen = null;

    expect(aborted).toBe(true);
    expect(await stored(r, draft)).toMatchObject({ destination: TARGET });
    expect(bodyText(r, draft)).toEqual(EMPTY_BODY);
    return { draft, dispatch };
  }

  it.each([
    ["appended", "retry"],
    ["appended", "restart"],
    ["reopened", "retry"],
    ["reopened", "restart"],
  ] as const)(
    "%s, interrupted before the receipt settled: a %s never brings the sent words back or sends again",
    async (resolution, how) => {
      const r = await rig();
      const { draft, dispatch } = await sentThenInterrupted(r, resolution);
      const session = await resumeReceipt(r, draft, how);

      const receipt = await stored(session, draft);
      expect(receipt).toMatchObject({
        destination: TARGET,
        transfer: null,
        issue: null,
      });
      expect(bodyText(session, draft)).toEqual(EMPTY_BODY);
      expect(
        isEmptyLandingDraftContent(
          session.composer.readComposerDraftSnapshot(destination).content,
        ),
      ).toBe(true);
      expect(
        session.composer.readComposerDraftSnapshot(bodyAddress(draft))
          .openingSendClaim,
      ).toBeUndefined();
      const again = vi.fn<Dispatch>(created(draft));
      await sendOf(session, receipt, again);
      expect(again).not.toHaveBeenCalled();
      expect(dispatch).toHaveBeenCalledTimes(1);
    },
  );

  it("moves an edit typed while the request was out into that chat, once, and does not send again", async () => {
    const r = await rig();
    const draft = await anchored(r, "sent words");
    const { dispatch, started, answer } = held();
    const sending = sendOf(r, draft, dispatch);
    await started;
    editBody(r, draft, "sent words, then more");
    answer({ chatId: TARGET, resolution: "appended" });
    await sending;

    expect(await stored(r, draft)).toMatchObject({
      destination: TARGET,
      transfer: null,
      issue: null,
    });
    expect(r.composer.readComposerDraftSnapshot(destination).content).toEqual(
      doc("sent words, then more"),
    );
    expect(bodyText(r, draft)).toEqual(EMPTY_BODY);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("keeps an edited attachment in the draft until it is uploaded, then moves it once", async () => {
    const r = await rig();
    const attached = await file("notes.txt", BYTES);
    const base = await anchored(r, "sent words");
    const address = bodyAddress(base);
    const store = r.composer.useComposerDraftStore.getState();
    store.replaceDraft(address, withAttachment("sent words", attached), null);
    await r.store.changeChatDraft(base, (current) => ({
      ...current,
      files: [attached],
      revision: current.revision + 1,
    }));
    const draft = await stored(r, base);
    const { dispatch, started, answer } = held();
    const sending = sendOf(r, draft, dispatch);
    await started;
    const edited = withAttachment("sent words, then more", attached);
    store.replaceDraft(address, edited, null);
    answer({ chatId: TARGET, resolution: "reopened" });
    await sending;

    expect(await stored(r, draft)).toMatchObject({
      destination: TARGET,
      issue: { code: "unsent" },
    });
    expect(bodyText(r, draft)).toEqual(edited);
    expect(
      isEmptyLandingDraftContent(
        r.composer.readComposerDraftSnapshot(destination).content,
      ),
    ).toBe(true);

    const upload = vi.fn(() => Promise.resolve());
    await r.send.recoverChatDraft(await stored(r, draft), {
      uploadFiles: upload,
    });
    await r.send.recoverChatDraft(await stored(r, draft), {
      uploadFiles: upload,
    });

    expect(upload).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({ fileName: "notes.txt" }),
    ]);
    expect(r.composer.readComposerDraftSnapshot(destination).content).toEqual(
      edited,
    );
    expect(bodyText(r, draft)).toEqual(EMPTY_BODY);
    expect(await stored(r, draft)).toMatchObject({
      transfer: null,
      issue: null,
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  const EDIT = "sent words, then more";
  const OTHER_ACCOUNT = "someone-else";

  function destinationContent(r: Rig): JsonContent {
    return r.composer.readComposerDraftSnapshot(destination).content;
  }

  function sourceRow(r: Rig, draft: ChatDraft): DraftState {
    return r.composer.readComposerDraftSnapshot(bodyAddress(draft));
  }

  /** The person empties the source box: select all, delete. */
  function deleteSource(r: Rig, draft: ChatDraft): void {
    r.composer.useComposerDraftStore
      .getState()
      .replaceDraft(bodyAddress(draft), EMPTY_BODY, null);
  }

  function occupyDestination(r: Rig, words: string): void {
    r.composer.useComposerDraftStore
      .getState()
      .setSnapshot(destination, doc(words), null);
  }

  /**
   * Sends, types `EDIT` while the request is out, and aborts the first custody
   * write after that edit is visibly installed in the destination chat.
   */
  async function sentWithLaterEditThenInterrupted(
    r: Rig,
    resolution: "appended" | "reopened",
  ) {
    const draft = await anchored(r, "sent words");
    const { dispatch, started, answer } = held();
    const sending = sendOf(r, draft, dispatch);
    await started;
    editBody(r, draft, EDIT);
    abortWhen = () => !isEmptyLandingDraftContent(destinationContent(r));
    answer({ chatId: TARGET, resolution });
    await sending;
    abortWhen = null;

    expect(aborted).toBe(true);
    expect(destinationContent(r)).toEqual(doc(EDIT));
    expect(bodyText(r, draft)).toEqual(doc(EDIT));
    return { draft, dispatch };
  }

  type Resumption = "retry" | "restart";

  async function resumeReceipt(
    r: Rig,
    draft: ChatDraft,
    how: Resumption,
  ): Promise<Rig> {
    if (how === "retry") {
      await r.send.finishRecordedReceipt(await stored(r, draft));
      return r;
    }
    const session = await reloaded();
    await chatRowArrives(TARGET, USER);
    const settled = publication(
      session,
      draft,
      (published) =>
        published.userId === USER &&
        published.destination === TARGET &&
        published.pendingBodySettlement === undefined &&
        published.recovery === undefined &&
        published.issue === null,
    );
    signIn(session);
    await settled;
    return session;
  }

  async function expectResolved(
    r: Rig,
    draft: ChatDraft,
    dispatch: { readonly mock: { readonly calls: readonly unknown[] } },
    {
      destinationWords,
      sourceWords,
    }: {
      destinationWords: JsonContent;
      sourceWords: JsonContent;
    },
  ): Promise<void> {
    const receipt = await stored(r, draft);
    expect(receipt).toMatchObject({
      destination: TARGET,
      transfer: null,
      issue: null,
    });
    expect(destinationContent(r)).toEqual(destinationWords);
    expect(bodyText(r, draft)).toEqual(sourceWords);
    if (sourceWords === EMPTY_BODY)
      expect(sourceRow(r, draft).openingSendClaim).toBeUndefined();
    const again = vi.fn<Dispatch>(created(draft));
    await sendOf(r, receipt, again);
    expect(again).not.toHaveBeenCalled();
    expect(dispatch.mock.calls).toHaveLength(1);
  }

  describe("a later edit whose transfer was interrupted after the destination showed it", () => {
    it.each([
      ["appended", "retained", "retry"],
      ["reopened", "retained", "restart"],
      ["appended", "edited", "retry"],
      ["reopened", "edited", "restart"],
      ["appended", "consumed", "retry"],
      ["reopened", "consumed", "restart"],
    ] as const)(
      "%s, destination %s, then a %s: the edit is not duplicated or overwritten, and the source is cleaned up",
      async (resolution, fate, how) => {
        const r = await rig();
        const { draft, dispatch } = await sentWithLaterEditThenInterrupted(
          r,
          resolution,
        );
        let expected = doc(EDIT);
        if (fate === "edited") {
          expected = doc("edited in the destination");
          r.composer.useComposerDraftStore
            .getState()
            .replaceDraft(destination, expected, null);
        }
        if (fate === "consumed") {
          expected = EMPTY_BODY;
          const { draftId } = r.composer.readComposerDraftSnapshot(destination);
          const store = r.composer.useComposerDraftStore.getState();
          store.clearDraft(destination);
          if (draftId !== null)
            store.fenceAndDetachSubmittedDraft(destination, draftId, null);
        }

        const session = await resumeReceipt(r, draft, how);

        await expectResolved(session, draft, dispatch, {
          destinationWords: expected,
          sourceWords: EMPTY_BODY,
        });
      },
    );

    it.each(["retained", "edited"] as const)(
      "settles concurrent retries once, destination %s",
      async (fate) => {
        const r = await rig();
        const { draft, dispatch } = await sentWithLaterEditThenInterrupted(
          r,
          "appended",
        );
        let expected = doc(EDIT);
        if (fate === "edited") {
          expected = doc("edited in the destination");
          r.composer.useComposerDraftStore
            .getState()
            .replaceDraft(destination, expected, null);
        }
        const receipt = await stored(r, draft);

        await Promise.all([
          r.send.finishRecordedReceipt(receipt),
          r.send.finishRecordedReceipt(receipt),
          r.send.recoverChatDraft(receipt, null),
        ]);

        await expectResolved(r, draft, dispatch, {
          destinationWords: expected,
          sourceWords: EMPTY_BODY,
        });
      },
    );

    it("cleans up from a stale browser window without overwriting another window's destination", async () => {
      const a = await rig();
      const draft = await anchored(a, "sent words");
      const { dispatch, started, answer } = held();
      const sending = sendOf(a, draft, dispatch);
      await started;
      editBody(a, draft, EDIT);

      const b = await reloaded();
      signIn(b);
      expect(bodyText(b, draft)).toEqual(doc(EDIT));
      expect(destinationContent(b)).toEqual(EMPTY_BODY);
      abortWhen = () => !isEmptyLandingDraftContent(destinationContent(a));
      answer({ chatId: TARGET, resolution: "appended" });
      await sending;
      expect(aborted).toBe(true);
      const keep = doc("edited by the destination window");
      a.composer.useComposerDraftStore
        .getState()
        .replaceDraft(destination, keep, null);
      expect(destinationContent(b)).toEqual(EMPTY_BODY);

      await b.send.recoverChatDraft(await stored(b, draft), null);

      const reopened = await reloaded();
      signIn(reopened);
      await expectResolved(reopened, draft, dispatch, {
        destinationWords: keep,
        sourceWords: EMPTY_BODY,
      });
    });

    it("keeps a sibling's different source at the prepared revision during cleanup", async () => {
      const a = await rig();
      const draft = await anchored(a, "sent words");
      const b = await reloaded();
      signIn(b);
      const { dispatch, started, answer } = held();
      const sending = sendOf(a, draft, dispatch);
      await started;
      editBody(a, draft, EDIT);
      abortWhen = () => !isEmptyLandingDraftContent(destinationContent(a));
      answer({ chatId: TARGET, resolution: "appended" });
      await sending;
      expect(aborted).toBe(true);
      const onA = sourceRow(a, draft);
      editBody(b, draft, "independent sibling edit");
      const onB = sourceRow(b, draft);
      expect(onB.draftId).toBe(onA.draftId);
      expect(onB.revision).toBe(onA.revision);

      await a.send.finishRecordedReceipt(await stored(a, draft));

      await expectResolved(a, draft, dispatch, {
        destinationWords: doc(EDIT),
        sourceWords: doc("independent sibling edit"),
      });
    });

    it("resumes the receipt acknowledgement after a restart without moving the edit again", async () => {
      const r = await rig();
      const draft = await anchored(r, "sent words");
      const { dispatch, started, answer } = held();
      const sending = sendOf(r, draft, dispatch);
      await started;
      editBody(r, draft, EDIT);
      const acknowledge = vi
        .spyOn(r.composer, "acknowledgeComposerTransfer")
        .mockReturnValueOnce(false);
      try {
        answer({ chatId: TARGET, resolution: "appended" });
        await sending;
        expect(acknowledge).toHaveBeenCalledTimes(1);
        expect(bodyText(r, draft)).toEqual(EMPTY_BODY);
        expect((await stored(r, draft)).issue).toMatchObject({
          code: "unsent",
        });
        const keep = doc("already edited at the destination");
        r.composer.useComposerDraftStore
          .getState()
          .replaceDraft(destination, keep, null);

        const session = await resumeReceipt(r, draft, "restart");

        await expectResolved(session, draft, dispatch, {
          destinationWords: keep,
          sourceWords: EMPTY_BODY,
        });
      } finally {
        acknowledge.mockRestore();
      }
    });

    it("keeps what was typed in the source after the interruption", async () => {
      const r = await rig();
      const { draft, dispatch } = await sentWithLaterEditThenInterrupted(
        r,
        "reopened",
      );
      const fresh = doc("fresh thoughts");
      r.composer.useComposerDraftStore
        .getState()
        .replaceDraft(bodyAddress(draft), fresh, null);

      await resumeReceipt(r, draft, "retry");

      await expectResolved(r, draft, dispatch, {
        destinationWords: doc(EDIT),
        sourceWords: fresh,
      });
    });

    it("finishes the source cleanup when the owner returns after an account switch at the commit, and leaves the other account's row alone", async () => {
      const r = await rig();
      const draft = await anchored(r, "sent words");
      const { dispatch, started, answer } = held();
      const sending = sendOf(r, draft, dispatch);
      await started;
      editBody(r, draft, EDIT);
      const commit = Promise.withResolvers<void>();
      const reached = Promise.withResolvers<void>();
      afterCommit = {
        when: () => !isEmptyLandingDraftContent(destinationContent(r)),
        reached: () => reached.resolve(),
        released: commit.promise,
      };
      answer({ chatId: TARGET, resolution: "appended" });
      await Promise.race([
        reached.promise,
        sending.then(() => {
          throw new Error("the transfer never reached its custody commit");
        }),
      ]);
      expect(destinationContent(r)).toEqual(doc(EDIT));

      // At the commit the account changes, and the other account types in the
      // box at the same address.
      r.auth.useAuthStore.getState().setSignedOut();
      signInAs(r, OTHER_ACCOUNT);
      editBody(r, draft, "other account words");
      r.auth.useAuthStore.getState().setSignedOut();
      commit.resolve();
      await sending;

      const cleaned = publication(
        r,
        draft,
        (published) =>
          r.auth.useAuthStore.getState().profile?.userId === USER &&
          published.userId === USER &&
          published.destination === TARGET &&
          published.issue === null &&
          published.recovery === undefined,
      );
      signIn(r);
      await cleaned;

      await expectResolved(r, draft, dispatch, {
        destinationWords: doc(EDIT),
        sourceWords: EMPTY_BODY,
      });
      r.auth.useAuthStore.getState().setSignedOut();
      signInAs(r, OTHER_ACCOUNT);
      expect(bodyText(r, draft)).toEqual(doc("other account words"));
    });
  });

  describe("a source the person deleted on purpose", () => {
    const destinations = [
      ["empty", null],
      ["occupied", "occupied words"],
    ] as const;

    function expectedDestination(occupant: string | null): JsonContent {
      return occupant === null ? EMPTY_BODY : doc(occupant);
    }

    it.each(destinations)(
      "before the transfer, an %s destination: no unsent issue, no claim, nothing moved or sent again",
      async (_name, occupant) => {
        const r = await rig();
        const draft = await anchored(r, "sent words");
        if (occupant !== null) occupyDestination(r, occupant);
        const { dispatch, started, answer } = held();
        const sending = sendOf(r, draft, dispatch);
        await started;
        const hydration = holdHydration(r);
        editBody(r, draft, EDIT);
        answer({ chatId: TARGET, resolution: "reopened" });
        const first = await Promise.race([
          hydration.reached.then(() => "held" as const),
          sending.then(() => "settled" as const),
        ]);
        expect(first).toBe("held");

        deleteSource(r, draft);
        hydration.release();
        await sending;

        await expectResolved(r, draft, dispatch, {
          destinationWords: expectedDestination(occupant),
          sourceWords: EMPTY_BODY,
        });
      },
    );

    it.each(destinations)(
      "during a file upload, an %s destination: no unsent issue, no claim, nothing moved or sent again",
      async (_name, occupant) => {
        const r = await rig();
        const attached = await file("notes.txt", BYTES);
        const base = await anchored(r, "sent words");
        const address = bodyAddress(base);
        const store = r.composer.useComposerDraftStore.getState();
        store.replaceDraft(
          address,
          withAttachment("sent words", attached),
          null,
        );
        await r.store.changeChatDraft(base, (current) => ({
          ...current,
          files: [attached],
          revision: current.revision + 1,
        }));
        const draft = await stored(r, base);
        if (occupant !== null) occupyDestination(r, occupant);
        const { dispatch, started, answer } = held();
        const sending = sendOf(r, draft, dispatch);
        await started;
        store.replaceDraft(address, withAttachment(EDIT, attached), null);
        answer({ chatId: TARGET, resolution: "appended" });
        await sending;

        const upload = Promise.withResolvers<void>();
        const asked = Promise.withResolvers<void>();
        const uploader = vi.fn(() => {
          asked.resolve();
          return upload.promise;
        });
        const recovering = r.send.recoverChatDraft(await stored(r, draft), {
          uploadFiles: uploader,
        });
        await Promise.race([
          asked.promise,
          recovering.then(() => {
            throw new Error("the transfer never asked for the upload");
          }),
        ]);
        deleteSource(r, draft);
        upload.resolve();
        await recovering;

        expect(uploader).toHaveBeenCalledTimes(1);
        await expectResolved(r, draft, dispatch, {
          destinationWords: expectedDestination(occupant),
          sourceWords: EMPTY_BODY,
        });
      },
    );
  });

  describe("a send the host refused as a mismatch", () => {
    it("still moves its unsent words after a competing send's delete tombstoned the source", async () => {
      const r = await rig();
      const draft = await typed(r, THREAD_TARGET, "my words");
      const address = bodyAddress(draft);
      const claimedId = r.composer.readComposerDraftSnapshot(address).draftId;
      if (claimedId === null) throw new Error("the opening has no draft ID");
      const { dispatch, started, answer } = held();
      const sending = sendOf(r, draft, dispatch);
      await started;
      expect(
        r.composer.applyComposerHostDeleteAtAddress(address, claimedId),
      ).toBe(true);
      answer({
        chatId: draft.chatId,
        refusal: {
          kind: "mismatch" as const,
          message: "That message was already sent.",
          remedy: "Open the thread it went to.",
          destination,
        },
      });
      await sending;
      expect(await stored(r, draft)).toMatchObject({
        destination: null,
        transfer: destination,
        issue: { code: "mismatch" },
      });

      await chatRowArrives(TARGET, USER);
      await r.send.recoverChatDraft(await stored(r, draft), null);

      expect(destinationContent(r)).toEqual(doc("my words"));
      expect(await stored(r, draft)).toMatchObject({
        destination: TARGET,
        transfer: null,
        issue: null,
      });
      expect(dispatch).toHaveBeenCalledTimes(1);
    });
  });
});
