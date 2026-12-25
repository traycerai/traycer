import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

  /** The box's saved row, or `null` while it holds none. */
  async function savedBox(): Promise<unknown> {
    const rows = (await savedState()).draftPatchesByEpicId;
    const row = isFieldRecord(rows) ? rows[address.key] : undefined;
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
      draftId: take.freshId,
      content: typed("the sent message"),
      ...kept,
    });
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
});
