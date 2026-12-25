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

  async function saveBox(row: string): Promise<void> {
    writes += 1;
    await service.setItem({
      requestId: `box-${writes}`,
      id: { key: draftTakeRecordKey(address), accountId: null },
      value: {
        version: 1,
        state: {
          draftPatchesByEpicId: { [address.key]: row },
          draftSlotsByAddress: {
            [address.key]: { draftId: take.freshId, used: false },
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

  async function savedRows(): Promise<Readonly<Record<string, unknown>>> {
    await service.flush();
    const file: unknown = JSON.parse(
      await readFile(join(directory, "new-conversation-drafts.json"), "utf8"),
    );
    const body = isFieldRecord(file) ? file.body : null;
    const state = isFieldRecord(body) ? body.state : null;
    const rows = isFieldRecord(state) ? state.draftPatchesByEpicId : null;
    if (!isFieldRecord(rows)) throw new Error("expected saved rows");
    return rows;
  }

  async function savedBox(): Promise<unknown> {
    const row = (await savedRows())[address.key];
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
    await saveBox(boxRow(draftId, row));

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
      keeps: "the message's folders, set aside or not, when none was picked",
      picked: { settings: pickedChoices.settings, workspace: null },
      sent: { workspace: sentChoices.workspace, keptWorkspace: setAside },
      kept: { workspace: sentChoices.workspace, keptWorkspace: setAside },
    },
  ])("keeps $keeps", async ({ picked, sent, kept }) => {
    await saveBox(boxRow(PICKED_HERE, picked));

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
    await saveBox(before);

    expect(service.canRestoreChatDraftTake(take, false)).toBe(false);
    expect(service.restoreChatDraftTake(take, false)).toBe(false);

    expect(await savedBox()).toEqual(JSON.parse(before));
  });

  it("does not put a message back again after its text was deleted", async () => {
    await saveBox(boxRow(PICKED_HERE, pickedChoices));
    expect(service.restoreChatDraftTake(take, false)).toBe(true);
    await service.flush();
    const emptied = boxRow(PICKED_HERE, pickedChoices);
    await saveBox(emptied);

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
    await saveBox(boxRow(PICKED_HERE, pickedChoices));

    expect(service.chatDraftReturnId(take)).toBe(PICKED_HERE);
    expect(service.restoreChatDraftTake(take, false)).toBe(true);
    await service.flush();
    // The box has moved on; the answer for this take has not.
    await saveBox(boxRow("next-box", { draftEditId: "returned:fresh" }));

    expect(service.chatDraftReturnId(take)).toBe(PICKED_HERE);
  });

  it.each([
    { box: "no row", row: null },
    {
      box: "text",
      row: boxRow(PICKED_HERE, { content: typed("another draft") }),
    },
  ])("answers the take's own id for a box with $box", async ({ row }) => {
    if (row !== null) await saveBox(row);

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
    await saveBox(boxRow(PICKED_HERE, pickedChoices));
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
