import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { MESSAGE_CONTENT, PICKED_SETTINGS, pendingSend } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { pendingLandingDriverRecord } from "../pending-landing-driver-record";

const id = "send-1";
const accountId = "user-1";
const source = { draftId: "draft-1", windowId: "window-1", ownershipEpoch: null, clearRevision: 4 };
const pending = pendingSend({ id, userId: accountId, epicId: "epic-1", dispatch: null, landingSource: source });
const stage = {
  userId: accountId, sendTaken: true, ownerId: null, phase: "handoff", clientRequestId: "create-1",
  createdHostId: "host-1", createdSandboxId: "sandbox-1", failure: null,
  target: { kind: "existing", hostId: "host-1", sandboxId: "sandbox-1", name: "sandbox",
    configuration: { kind: "personal" }, verb: "resume" },
};
// Fixed wire IDs for send-1 keep the fixture independent of the producer.
const chatId = "d703fcad-9320-5a70-8a4f-948b44843d3e";
const dispatch = {
  status: "sending",
  input: {
    epicId: "epic-1", hostId: "host-1", parentId: null, title: "", chatId,
    workspaceMode: "folderless", worktreeIntent: null, settings: PICKED_SETTINGS,
    initialMessage: { messageId: "6f7fd8c5-1c76-578c-951b-b19a42f64c5a",
      clientActionId: "1ae08176-149a-5b60-be9e-84c69c450db9", content: MESSAGE_CONTENT,
      sender: { type: "user", userId: accountId }, settings: PICKED_SETTINGS,
      accountContext: { type: "PERSONAL" }, sentFromHostId: null },
  },
  delivery: { chatId, hostId: "host-1", sandboxId: "sandbox-1", readySeconds: 1 },
};
const read = (record: unknown, stageValue: unknown = stage) => pendingLandingDriverRecord(
  JSON.stringify(record), JSON.stringify(stageValue), id, accountId, 4, false,
);

describe("marked pending driver record", () => {
  it("identifies the original unclaimed record and its exact deterministic claimed message", () => {
    expect(read(pending)?.state).toBe("unclaimed");
    expect(read({ ...pending, dispatch })?.state).toBe("claimed");
  });

  it("holds a changed source, account, stage or message identity", () => {
    expect(read({ ...pending, landingSource: { ...source, clearRevision: 5 } })).toBeNull();
    expect(read({ ...pending, userId: "user-2" })).toBeNull();
    expect(read({ ...pending, dispatch }, { ...stage, createdHostId: "host-2" })).toBeNull();
    expect(read({ ...pending, dispatch: { ...dispatch, input: { ...dispatch.input, chatId: "different" } } })).toBeNull();
    expect(read({ ...pending, dispatch: { ...dispatch, input: { ...dispatch.input,
      initialMessage: { ...dispatch.input.initialMessage, content: { type: "doc", content: [] } } } } })).toBeNull();
  });

  it("binds an existing target to its actual staged host and sandbox", () => {
    expect(read(pending, { ...stage, createdHostId: "other-host" })).toBeNull();
    expect(read(pending, { ...stage, createdSandboxId: "other-sandbox" })).toBeNull();
    expect(read(pending, { ...stage, createdHostId: null })).toBeNull();
    expect(read(pending, { ...stage, phase: "staged", createdHostId: null, createdSandboxId: null })?.state)
      .toBe("unclaimed");
  });

  it("binds inline bytes and by-hash flags to the original image", () => {
    const bytes = Buffer.from("known image bytes");
    const hash = createHash("sha256").update(bytes).digest("hex");
    const attrs = { id: "image-1", hash, byHashEligible: true, mimeType: "image/png" };
    const sourceContent = { ...MESSAGE_CONTENT, content: [...(MESSAGE_CONTENT.content ?? []),
      { type: "imageAttachment", attrs }] };
    const marked = { ...pending, content: sourceContent };
    const hashDispatch = { ...dispatch, input: { ...dispatch.input, initialMessage: {
      ...dispatch.input.initialMessage, content: sourceContent, attachmentsByHash: true,
    } } };
    expect(read({ ...marked, dispatch: hashDispatch })?.state).toBe("claimed");
    expect(read({ ...marked, dispatch: { ...hashDispatch, input: { ...hashDispatch.input,
      initialMessage: { ...hashDispatch.input.initialMessage, attachmentsByHash: false } } } })).toBeNull();
    const { hash: _hash, ...inlineAttrs } = attrs;
    const inlineContent = { ...sourceContent, content: [...(MESSAGE_CONTENT.content ?? []),
      { type: "imageAttachment", attrs: { ...inlineAttrs, b64content: bytes.toString("base64") } }] };
    const inlineDispatch = { ...dispatch, input: { ...dispatch.input, initialMessage: {
      ...dispatch.input.initialMessage, content: inlineContent,
    } } };
    expect(read({ ...marked, dispatch: inlineDispatch })?.state).toBe("claimed");
    const altered = { ...inlineContent, content: [...(MESSAGE_CONTENT.content ?? []),
      { type: "imageAttachment", attrs: { ...inlineAttrs, b64content: Buffer.from("wrong").toString("base64") } }] };
    expect(read({ ...marked, dispatch: { ...inlineDispatch, input: { ...inlineDispatch.input,
      initialMessage: { ...inlineDispatch.input.initialMessage, content: altered } } } })).toBeNull();
  });

  it("holds a model substitution and unexpected browser annotations without evidence", () => {
    expect(read({ ...pending, dispatch: { ...dispatch, input: { ...dispatch.input,
      settings: { ...PICKED_SETTINGS, model: "different" }, initialMessage: {
        ...dispatch.input.initialMessage, settings: { ...PICKED_SETTINGS, model: "different" },
      } } } })).toBeNull();
    expect(read({ ...pending, dispatch: { ...dispatch, input: { ...dispatch.input,
      initialMessage: { ...dispatch.input.initialMessage, browserAnnotations: [] } } } })).toBeNull();
  });

  it("holds return, Stop, retry mailbox and unsupported claim shapes", () => {
    expect(read({ ...pending, returnRequested: { saveInDrafts: true } })).toBeNull();
    expect(read({ ...pending, stopRequested: true })).toBeNull();
    expect(read(pending, { ...stage, retryRequest: { id: "retry" } })).toBeNull();
    expect(read({ ...pending, dispatch: { ...dispatch, blocker: "host" } })).toBeNull();
  });

  it("lets a create's presence run ahead of a creating stage only while unclaimed", () => {
    const creating = { ...stage, phase: "creating", createdHostId: null, createdSandboxId: null,
      target: { ...stage.target, kind: "existing" } };
    const ahead = { ...pending, createdSandbox: { sandboxId: "sandbox-1", rowSeen: false } };
    expect(read(ahead, creating)?.state).toBe("unclaimed");
    expect(read(ahead, { ...stage, createdSandboxId: "sandbox-2" })).toBeNull();
    expect(read({ ...ahead, dispatch }, { ...stage, createdSandboxId: "sandbox-2" })).toBeNull();
  });

  it("accepts exactly the claim a refused wake leaves, and nothing wider", () => {
    expect(read({ ...pending, dispatch: { ...dispatch, blocker: "wake" } })?.state).toBe("claimed");
    expect(read({ ...pending, dispatch: { ...dispatch, blocker: "wake", wakeFailureCode: "credits" } })?.state)
      .toBe("claimed");
    expect(read({ ...pending, dispatch: { ...dispatch, status: "uncertain", blocker: "wake" } })).toBeNull();
    expect(read({ ...pending, dispatch: { ...dispatch, blocker: "wake", wakeFailureCode: "" } })).toBeNull();
    expect(read({ ...pending, dispatch: { ...dispatch, wakeFailureCode: "credits" } })).toBeNull();
    expect(read({ ...pending, dispatch: { ...dispatch, blocker: "wake", wakeFailureCode: "credits", extra: 1 } }))
      .toBeNull();
  });

  it("proves an unclaimed record on a failed stage only for its return, never a claim", () => {
    const refused = { ...stage, failure: { kind: "not-sent" } };
    expect(read(pending, refused)).toBeNull();
    expect(pendingLandingDriverRecord(JSON.stringify(pending), JSON.stringify(refused), id, accountId, 4, true)?.state)
      .toBe("unclaimed");
    expect(pendingLandingDriverRecord(JSON.stringify({ ...pending, dispatch }), JSON.stringify(refused),
      id, accountId, 4, true)).toBeNull();
    expect(pendingLandingDriverRecord(JSON.stringify(pending), JSON.stringify({ ...stage, failure: "not-sent" }),
      id, accountId, 4, true)).toBeNull();
  });

  it("keeps a claim provable after main consumed a Retry, and holds a malformed one", () => {
    const retried = { ...pending, dispatch, observationRequestedAt: 2, retryHandledId: "retry-1" };
    expect(read(retried)?.state).toBe("claimed");
    expect(read({ ...retried, dispatch: { ...dispatch, status: "uncertain" } })?.state).toBe("claimed");
    expect(read({ ...retried, retryHandledId: "" })).toBeNull();
    expect(read({ ...retried, retryHandledId: 7 })).toBeNull();
  });
});
