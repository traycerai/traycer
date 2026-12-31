import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
import {
  draftTakeRecordKey,
  type DraftTake,
  type DraftTakeAddress,
} from "@traycer-clients/shared/draft-take-operations";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { DESKTOP_STATE_ROUTES } from "../desktop-state-routes";
import {
  DesktopStateService,
  nodeDesktopStateFs,
} from "../desktop-state-service";
import { LandingSendStore } from "../landing-send-store";
import { nodeUndeliveredSendsFs } from "../undelivered-sends-store";
import { FakeClock } from "./desktop-state-test-support";

const address: DraftTakeAddress = {
  kind: "new-chat",
  key: stampDraftKey("acct-a", "epic-1"),
};
const quiet = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

const sentChoices = {
  settings: { model: "sent-model" },
  workspace: { folders: ["/sent"] },
};
const pickedChoices = {
  settings: { model: "picked-model" },
  workspace: { folders: ["/picked"] },
};
const take: DraftTake = {
  address,
  draftId: "submitted",
  freshId: "fresh",
  clearRevision: 0,
  clearGeneration: 0,
  submitted: JSON.stringify({
    draftId: "submitted",
    content: typed("the sent message"),
    ...sentChoices,
  }),
  kept: null,
};

/** The id of the window's own that a pick made in the box is saved under. */
const PICKED_HERE = "picked-here";

/** What the Send left: a free id for the next text typed in the box. */
const LEFT_BY_SEND = { draftId: take.freshId, used: false };

/** The New bot row left behind the Send, with what the person did there since. */
function boxRow(
  draftId: string,
  since: Readonly<Record<string, unknown>>,
): string {
  return JSON.stringify({
    draftId,
    draftEditId: "edit-1",
    content: null,
    ...since,
  });
}

describe("putting a taken message back into a New bot box", () => {
  let directory = "";
  let service: DesktopStateService;
  let writes = 0;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "traycer-new-bot-take-"));
    service = new DesktopStateService({
      directory,
      routes: DESKTOP_STATE_ROUTES,
      fs: nodeDesktopStateFs,
      clock: new FakeClock(10_000),
      logger: quiet,
    });
    await service.load();
  });

  afterEach(async () => {
    await service.flush();
    await rm(directory, { recursive: true, force: true });
  });

  async function saveBox(
    row: string,
    lease: { readonly draftId: string; readonly used: boolean },
  ): Promise<void> {
    writes += 1;
    await service.setItem({
      requestId: `box-${writes}`,
      id: { key: draftTakeRecordKey(address), accountId: null },
      value: {
        version: 1,
        state: {
          draftPatchesByEpicId: { [address.key]: row },
          draftSlotsByAddress: {
            [address.key]: lease,
          },
        },
      },
    });
    await service.flush();
  }

  /** A window's write of its own row: a field edit, as the drafts store sends. */
  async function writeRow(row: string): Promise<void> {
    writes += 1;
    await service.setItem({
      requestId: `row-${writes}`,
      id: { key: draftTakeRecordKey(address), accountId: null },
      edit: {
        version: 1,
        fields: [
          {
            kind: "set",
            path: ["draftPatchesByEpicId", address.key],
            value: row,
          },
        ],
      },
    });
    await service.flush();
  }

  async function savedState(): Promise<Record<string, unknown>> {
    await service.flush();
    const file: unknown = JSON.parse(
      await readFile(join(directory, "new-conversation-drafts.json"), "utf8"),
    );
    const body = isFieldRecord(file) ? file.body : null;
    const state = isFieldRecord(body) ? body.state : null;
    if (!isFieldRecord(state)) throw new Error("expected a saved state");
    return state;
  }

  async function savedRows(): Promise<Readonly<Record<string, unknown>>> {
    const rows = (await savedState()).draftPatchesByEpicId;
    if (!isFieldRecord(rows)) throw new Error("expected saved rows");
    return rows;
  }

  /** The box's saved row, or `null` while it holds none. */
  async function savedBox(): Promise<unknown> {
    const row = (await savedRows())[address.key];
    if (row === undefined) return null;
    if (typeof row !== "string") throw new Error("expected a saved row");
    return JSON.parse(row);
  }

  it.each([
    {
      since: "settings and a folder",
      draftId: PICKED_HERE,
      row: pickedChoices,
      kept: pickedChoices,
    },
    {
      since: "settings, beside an empty paragraph",
      draftId: PICKED_HERE,
      row: {
        content: { type: "doc", content: [{ type: "paragraph" }] },
        settings: pickedChoices.settings,
      },
      kept: {
        settings: pickedChoices.settings,
        workspace: sentChoices.workspace,
      },
    },
    {
      since: "a folder",
      draftId: PICKED_HERE,
      row: { workspace: pickedChoices.workspace },
      kept: {
        settings: sentChoices.settings,
        workspace: pickedChoices.workspace,
      },
    },
    {
      since: "settings and a folder, under the id the Send left,",
      draftId: take.freshId,
      row: pickedChoices,
      kept: pickedChoices,
    },
  ])("brings the message beside $since picked there", async (box) => {
    const { draftId, row, kept } = box;
    await saveBox(boxRow(draftId, row), LEFT_BY_SEND);

    expect(service.canRestoreChatDraftTake(take, false)).toBe(true);
    expect(service.restoreChatDraftTake(take, false)).toBe(true);

    expect(await savedBox()).toMatchObject({
      draftId,
      content: typed("the sent message"),
      ...kept,
    });
  });

  const ownHost = { hostId: "picked-host", chosenBy: "person" };
  const heldHost = { hostId: "held-host", chosenBy: "hold" };
  const sentHost = { hostId: "sent-host", chosenBy: "person" };
  const returnedSandbox = {
    target: { kind: "existing", hostId: "sent-sandbox" },
    clientRequestId: null,
    userId: "acct-a",
  };
  const setAside = { folders: ["/set-aside"] };

  it.each([
    {
      keeps: "the host the person picked, and not where the message was going",
      picked: { placedHost: ownHost },
      sent: { placedHost: sentHost, returnedSandbox },
      kept: { placedHost: ownHost },
    },
    {
      keeps: "where the message was going, over a held host",
      picked: { placedHost: heldHost },
      sent: { placedHost: sentHost, returnedSandbox },
      kept: { placedHost: sentHost, returnedSandbox },
    },
    {
      keeps: "the message's sandbox alone, and not a held host",
      picked: { placedHost: heldHost },
      sent: { returnedSandbox },
      kept: { returnedSandbox },
    },
    {
      keeps: "a held host when the message names none",
      picked: { placedHost: heldHost },
      sent: {},
      kept: { placedHost: heldHost },
    },
    {
      keeps: "folders set aside, and not the message's folders",
      picked: { workspace: null, keptWorkspace: setAside },
      sent: { workspace: sentChoices.workspace },
      kept: { workspace: null, keptWorkspace: setAside },
    },
    {
      keeps: "empty folders set aside, and not the message's folders",
      picked: { workspace: null, keptWorkspace: null },
      sent: { workspace: sentChoices.workspace },
      kept: { workspace: null, keptWorkspace: null },
    },
    {
      keeps: "the message's folders, set aside or not, when none was picked",
      picked: { settings: pickedChoices.settings, workspace: null },
      sent: { workspace: sentChoices.workspace, keptWorkspace: setAside },
      kept: { workspace: sentChoices.workspace, keptWorkspace: setAside },
    },
  ])("keeps $keeps", async ({ picked, sent, kept }) => {
    await saveBox(boxRow(PICKED_HERE, picked), LEFT_BY_SEND);

    expect(
      service.restoreChatDraftTake(
        {
          ...take,
          submitted: JSON.stringify({
            draftId: "submitted",
            content: typed("the sent message"),
            settings: sentChoices.settings,
            ...sent,
          }),
        },
        false,
      ),
    ).toBe(true);

    const box = await savedBox();
    if (!isFieldRecord(box)) throw new Error("expected a saved draft");
    expect(box.content).toEqual(typed("the sent message"));
    expect({
      placedHost: box.placedHost,
      returnedSandbox: box.returnedSandbox,
      workspace: box.workspace,
      keptWorkspace: box.keptWorkspace,
    }).toEqual(kept);
  });

  it.each([
    { holding: "text", row: { content: typed("another draft") } },
    { holding: "captures", row: { captures: { userId: "acct-a" } } },
  ])("leaves a box that holds $holding as it is", async ({ row }) => {
    const before = boxRow(PICKED_HERE, { ...pickedChoices, ...row });
    await saveBox(before, LEFT_BY_SEND);

    expect(service.canRestoreChatDraftTake(take, false)).toBe(false);
    expect(service.restoreChatDraftTake(take, false)).toBe(false);

    expect(await savedBox()).toEqual(JSON.parse(before));
  });

  /** The box's message sent as a new bot's first one, and the create's end. */
  async function sendAndRefuse(end: {
    readonly clientActionId: string | undefined;
    readonly fromChat: boolean;
    readonly typedSince: JsonContent | null;
  }) {
    const sent = boxRow("sent-draft", {
      ...sentChoices,
      content: typed("the sent message"),
    });
    await saveBox(sent, { draftId: "sent-draft", used: true });
    const store = new LandingSendStore({
      directory,
      fs: nodeUndeliveredSendsFs,
      clock: new FakeClock(10_000),
      logger: quiet,
      ledger: service,
    });
    store.load();
    store.attachWindows(() => ["w1"]);
    const scope = {
      hostId: "host",
      accountId: "acct-a",
      epicId: "epic-1",
      chatId: "chat-1",
    };
    const target = { hostId: scope.hostId, accountId: scope.accountId };
    const tracked = store.call(
      {
        kind: "track-chat-draft-send",
        send: {
          ...scope,
          messageId: "message-1",
          clientActionId: end.clientActionId,
          drafts: [
            {
              draftId: "sent-draft",
              target,
              source: {
                address,
                draftId: "sent-draft",
                row: sent,
                clearRevision: 0,
                observedEditId: "edit-1",
              },
            },
          ],
        },
      },
      "w1",
      {},
    );
    expect(tracked.response.kind).toBe("chat-draft-send-tracked");
    expect(await savedBox()).toBeNull();
    if (end.typedSince !== null) {
      const slots = (await savedState()).draftSlotsByAddress;
      const slot = isFieldRecord(slots) ? slots[address.key] : null;
      const draftId = isFieldRecord(slot) ? slot.draftId : null;
      if (typeof draftId !== "string") throw new Error("expected a free id");
      await saveBox(boxRow(draftId, { content: end.typedSince }), {
        draftId,
        used: true,
      });
    }
    const answer = store.call(
      {
        kind: "refuse-chat-draft-send",
        messageId: "message-1",
        scope,
        ...(end.clientActionId === undefined
          ? {}
          : { clientActionId: end.clientActionId }),
        ...(end.fromChat ? { fromChat: true } : {}),
      },
      "w1",
      {},
    ).response;
    const box = await savedBox();
    store.dispose();
    return { answer, box };
  }

  it.each([
    {
      ended: "its sender says the create made no chat",
      clientActionId: "action-1",
      fromChat: false,
      returned: "slot",
      holds: { content: typed("the sent message"), ...sentChoices },
    },
    {
      ended: "the chat can exist after all",
      clientActionId: "action-1",
      fromChat: true,
      returned: "displaced",
      holds: null,
    },
    {
      ended: "no create is named",
      clientActionId: undefined,
      fromChat: false,
      returned: "displaced",
      holds: null,
    },
  ])(
    "answers $returned to a refused new bot's first message when $ended",
    async ({ clientActionId, fromChat, returned, holds }) => {
      const { answer, box } = await sendAndRefuse({
        clientActionId,
        fromChat,
        typedSince: null,
      });

      expect(answer).toMatchObject({ returned });
      if (holds === null) expect(box).toBeNull();
      else expect(box).toMatchObject(holds);
    },
  );

  it("leaves other text in the box when a refused new bot's message comes back", async () => {
    const { answer, box } = await sendAndRefuse({
      clientActionId: "action-1",
      fromChat: false,
      typedSince: typed("another draft"),
    });

    expect(answer).toMatchObject({ returned: "displaced" });
    expect(box).toMatchObject({ content: typed("another draft") });
  });

  it("does not put a message back again after its text was deleted", async () => {
    await saveBox(boxRow(PICKED_HERE, pickedChoices), LEFT_BY_SEND);
    expect(service.restoreChatDraftTake(take, false)).toBe(true);
    await service.flush();
    const emptied = boxRow(PICKED_HERE, pickedChoices);
    await saveBox(emptied, LEFT_BY_SEND);

    expect(service.restoreChatDraftTake(take, false)).toBe(false);

    expect(await savedBox()).toEqual(JSON.parse(emptied));
  });

  it("goes on in the pick's row, with its place on its computer and past its edits", async () => {
    const place = {
      ownerHostId: "host-a",
      hostRevision: 4,
      syncedGeneration: 2,
      origin: "own",
      publication: { status: "unpublished" },
      supersedes: null,
    };
    await saveBox(
      boxRow(PICKED_HERE, {
        ...pickedChoices,
        ...place,
        generation: 3,
        selection: { from: 1, to: 1 },
      }),
      LEFT_BY_SEND,
    );
    const sent: DraftTake = {
      ...take,
      submitted: JSON.stringify({
        draftId: "submitted",
        content: typed("the sent message"),
        ...sentChoices,
        ownerHostId: "host-b",
        hostRevision: 9,
        syncedGeneration: 7,
        generation: 7,
      }),
    };

    expect(service.restoreChatDraftTake(sent, false)).toBe(true);

    expect(await savedBox()).toMatchObject({
      ...place,
      draftId: PICKED_HERE,
      draftEditId: "returned:fresh",
      generation: 1_007,
      selection: null,
      content: typed("the sent message"),
    });
  });

  it("answers the id it goes back under, before the restore and after it", async () => {
    await saveBox(boxRow(PICKED_HERE, pickedChoices), LEFT_BY_SEND);

    expect(service.chatDraftReturnId(take)).toBe(PICKED_HERE);
    expect(service.restoreChatDraftTake(take, false)).toBe(true);
    await service.flush();
    // The box has moved on; the answer for this take has not.
    await saveBox(
      boxRow("next-box", { draftEditId: "returned:fresh" }),
      LEFT_BY_SEND,
    );

    expect(service.chatDraftReturnId(take)).toBe(PICKED_HERE);
  });

  it.each([
    { box: "no row", row: null },
    {
      box: "text",
      row: boxRow(PICKED_HERE, { content: typed("another draft") }),
    },
  ])("answers the take's own id for a box with $box", async ({ row }) => {
    if (row !== null) await saveBox(row, LEFT_BY_SEND);

    expect(service.chatDraftReturnId(take)).toBe(take.freshId);
  });

  it("refuses the window's late write of the pick, and admits one that has seen the return", async () => {
    // Main holds a window's row writes to its own edits once it tracks these.
    onTestFinished(
      service.trackMirroredDraftRetirements({
        retiredState: () => "live",
        retirementReady: () => true,
        onRetirementChange: () => () => undefined,
      }),
    );
    await saveBox(boxRow(PICKED_HERE, pickedChoices), LEFT_BY_SEND);
    expect(service.restoreChatDraftTake(take, false)).toBe(true);
    await service.flush();

    await writeRow(boxRow(PICKED_HERE, pickedChoices));
    expect(await savedBox()).toMatchObject({
      draftEditId: "returned:fresh",
      content: typed("the sent message"),
    });

    await writeRow(
      boxRow(PICKED_HERE, {
        draftEditId: "returned:fresh",
        content: typed("typed after the return"),
      }),
    );
    expect(await savedBox()).toMatchObject({
      content: typed("typed after the return"),
    });
  });

  it("brings along a pick in the row saved before the account was known, and retires that row", async () => {
    await service.setItem({
      requestId: "unstamped-box",
      id: { key: draftTakeRecordKey(address), accountId: null },
      value: {
        version: 1,
        state: {
          draftPatchesByEpicId: {
            "epic-1": boxRow(PICKED_HERE, pickedChoices),
          },
        },
      },
    });
    await service.flush();

    expect(service.chatDraftReturnId(take)).toBe(PICKED_HERE);
    expect(service.restoreChatDraftTake(take, false)).toBe(true);

    expect(await savedBox()).toMatchObject({
      draftId: PICKED_HERE,
      content: typed("the sent message"),
      ...pickedChoices,
    });
    expect(Object.keys(await savedRows())).toEqual([address.key]);
  });
});
