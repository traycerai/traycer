import { waitingSandboxSendWithFolders } from "./mirrored-draft-delivery.fixture";
import { expect } from "vitest";
import {
  NEW_CONVERSATION_DRAFTS_KEY,
  stampDraftKey,
} from "@traycer-clients/shared/draft-entry-operations";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import type { DesktopStateTestMain } from "./desktop-state-test-bridge";
import type { ReturnedPendingSandboxSend } from "@/lib/sandboxes/pending-sandbox-send";
import {
  address,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";

const SANDBOX = {
  target: {
    kind: "existing",
    hostId: "sandbox-host",
    sandboxId: "sandbox-1",
    name: "box",
    configuration: { kind: "personal" },
    verb: "start",
  },
  clientRequestId: null,
} as const;

/** What the steps below need of a waiting send. */
interface OpenSend {
  readonly main: DesktopStateTestMain;
  readonly renderer: Renderer;
  readonly sendId: string;
  readonly firstLine: Promise<void>;
  readonly record: (returned: ReturnedPendingSandboxSend) => void;
  readonly notices: {
    readonly hold: () => void;
    readonly release: () => void;
    readonly count: () => number;
  };
  readonly newBot: typeof import("@/stores/epics/new-conversation-modal-store").useNewConversationModalStore;
  readonly returns: typeof import("@/lib/sandboxes/pending-sandbox-send");
}

/** A waiting send whose task composer is open, so the person can pick in it. */
async function openBoxSend() {
  return openBoxSendWithFolders("none");
}

/** {@link openBoxSend} of a draft whose folders the person may have set aside. */
async function openBoxSendWithFolders(folders: "none" | "set-aside") {
  const o = await waitingSandboxSendWithFolders(folders);
  o.renderer.mirror.bindNewChatDraftHost(address.epicId, target.hostId);
  // Main's word of the emptied box would take a pick made before it lands.
  await o.main.flush();
  return o;
}

/**
 * Stop the send onto its sandbox, holding back main's copy of the draft. Main
 * is not flushed first: that drops a pick from this window.
 */
function stopOntoSandbox(o: OpenSend) {
  o.notices.hold();
  const returned = o.returns.returnPendingSandboxSendToSandbox(o.sendId, {
    kind: "stage",
    ...SANDBOX,
  });
  expect(returned).toMatchObject({ kind: "task" });
  o.returns.afterSandboxReturn(o.sendId, returned, o.record);
}

/** Let main's copy reach the window; the record is written once it has. */
async function mainCopyArrives(o: OpenSend) {
  await o.main.flush();
  expect(o.notices.count()).toBeGreaterThan(0);
  o.notices.release();
  await o.main.flush();
  await o.firstLine;
}

function boxDraft(o: OpenSend) {
  return o.newBot.getState().draftPatchesByEpicId[address.epicId];
}

/** The task's New bot row as a restarted main reads it, `null` with none. */
async function newBotRowOnDisk(main: DesktopStateTestMain): Promise<unknown> {
  const fresh = await main.reopen();
  const snapshot = await fresh.open({
    requestId: "load-again",
    importReport: { kind: "complete", values: {} },
  });
  const value = snapshot.records[NEW_CONVERSATION_DRAFTS_KEY]?.value ?? null;
  const state = isFieldRecord(value) ? value.state : null;
  const rows = isFieldRecord(state) ? state.draftPatchesByEpicId : null;
  const row = isFieldRecord(rows)
    ? rows[stampDraftKey(target.accountId, address.epicId)]
    : null;
  return typeof row === "string" ? JSON.parse(row) : null;
}

/** The task's New bot row as a main loaded again from disk reads it. */
async function boxOnDisk(main: DesktopStateTestMain): Promise<unknown> {
  const row = await newBotRowOnDisk(main);
  if (row === null) throw new Error("expected a saved row");
  return row;
}

export type { OpenSend };
export {
  SANDBOX,
  openBoxSend,
  openBoxSendWithFolders,
  stopOntoSandbox,
  mainCopyArrives,
  boxDraft,
  boxOnDisk,
  newBotRowOnDisk,
};
