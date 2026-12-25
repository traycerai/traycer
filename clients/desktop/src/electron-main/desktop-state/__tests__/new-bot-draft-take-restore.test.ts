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

  async function savedBox(): Promise<unknown> {
    await service.flush();
    const file: unknown = JSON.parse(
      await readFile(join(directory, "new-conversation-drafts.json"), "utf8"),
    );
    const body = isFieldRecord(file) ? file.body : null;
    const state = isFieldRecord(body) ? body.state : null;
    const rows = isFieldRecord(state) ? state.draftPatchesByEpicId : null;
    const row = isFieldRecord(rows) ? rows[address.key] : null;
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
});
