import { expect, it } from "vitest";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import {
  MESSAGE_CONTENT,
  pendingSend,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { cleanup } from "./mirrored-draft-delivery.fixture";
import {
  boxDraft,
  mainCopyArrives,
  openBoxSend,
  openBoxSendWithFolders,
  SANDBOX,
  stopOntoSandbox,
} from "./mirrored-draft-delivery-returned-box.fixture";
import { address, target } from "./mirrored-draft-delivery-test-support";

const ORDINARY_MESSAGE = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "the next one" }] },
  ],
};

it.each([
  {
    chosenBy: "person" as const,
    hostId: "picked-host",
    outcome:
      "keeps a computer already on the box draft and drops the message's sandbox",
  },
  {
    chosenBy: "hold" as const,
    hostId: "held-host",
    outcome: "replaces a held host on the box draft with the message's sandbox",
  },
])("through main's slot return, $outcome", async ({ chosenBy, hostId }) => {
  const o = await openBoxSend();
  const picked = { ...PICKED_SETTINGS, model: "picked-after-send" };
  const placedHost = { hostId, chosenBy };
  o.newBot.getState().setSettings(address.epicId, picked);
  o.newBot.getState().setPlacedHost(address.epicId, placedHost);
  await o.main.flush();

  stopOntoSandbox(o);

  if (chosenBy === "person") {
    expect(boxDraft(o)).toMatchObject({
      content: MESSAGE_CONTENT,
      settings: picked,
      placedHost,
    });
    expect(boxDraft(o)?.returnedSandbox ?? null).toBeNull();
  } else {
    expect(boxDraft(o)).toMatchObject({
      content: MESSAGE_CONTENT,
      settings: picked,
      returnedSandbox: SANDBOX,
    });
    expect(boxDraft(o)?.placedHost).toBeUndefined();
  }

  await mainCopyArrives(o);

  if (chosenBy === "person") {
    expect(boxDraft(o)).toMatchObject({
      content: MESSAGE_CONTENT,
      settings: picked,
      placedHost,
    });
    expect(boxDraft(o)?.returnedSandbox ?? null).toBeNull();
  } else {
    expect(boxDraft(o)).toMatchObject({
      content: MESSAGE_CONTENT,
      settings: picked,
      returnedSandbox: SANDBOX,
    });
    expect(boxDraft(o)?.placedHost).toBeUndefined();
  }
});

it.each([
  {
    chosenBy: "person" as const,
    hostId: "picked-host",
    outcome:
      "keeps a computer already on the box draft and drops the message's sandbox",
  },
  {
    chosenBy: "hold" as const,
    hostId: "held-host",
    outcome: "replaces a held host on the box draft with the message's sandbox",
  },
])(
  "on an ordinary desktop return without a slot take, $outcome",
  async ({ chosenBy, hostId }) => {
    const o = await openBoxSend();
    const picked = { ...PICKED_SETTINGS, model: "picked-after-send" };
    const placedHost = { hostId, chosenBy };
    o.newBot.getState().setSettings(address.epicId, picked);
    o.newBot.getState().setPlacedHost(address.epicId, placedHost);
    await o.main.flush();

    const unreservedId = crypto.randomUUID();
    const { usePendingSandboxSendStore } =
      await import("@/stores/sandboxes/pending-sandbox-send-store");
    usePendingSandboxSendStore.getState().add(
      pendingSend({
        id: unreservedId,
        userId: target.accountId,
        epicId: address.epicId,
        request: { kind: "chat", parentId: null, placement: null },
        content: ORDINARY_MESSAGE,
      }),
    );
    const { holdPendingSandboxSendOwnership } =
      await import("@/lib/sandboxes/pending-sandbox-send-ownership");
    const locks = installFakeWebLocks();
    cleanup.push(() => locks.restore());
    const owner = holdPendingSandboxSendOwnership(unreservedId);
    cleanup.push(owner.release);
    await owner.ready;

    const returned = o.returns.returnPendingSandboxSendToSandbox(unreservedId, {
      kind: "stage",
      ...SANDBOX,
    });
    expect(returned).toMatchObject({ kind: "task", draftId: undefined });

    if (chosenBy === "person") {
      expect(boxDraft(o)).toMatchObject({
        content: ORDINARY_MESSAGE,
        settings: picked,
        placedHost,
      });
      expect(boxDraft(o)?.returnedSandbox ?? null).toBeNull();
    } else {
      expect(boxDraft(o)).toMatchObject({
        content: ORDINARY_MESSAGE,
        settings: picked,
        returnedSandbox: SANDBOX,
      });
      expect(boxDraft(o)?.placedHost).toBeUndefined();
    }
  },
);

it("keeps a model and a computer main has not heard of when the send is stopped onto its sandbox", async () => {
  const o = await openBoxSend();
  const picked = { ...PICKED_SETTINGS, model: "picked-after-send" };
  const placedHost = { hostId: "picked-host", chosenBy: "person" as const };
  o.newBot.getState().setSettings(address.epicId, picked);
  o.newBot.getState().setPlacedHost(address.epicId, placedHost);

  stopOntoSandbox(o);
  await mainCopyArrives(o);

  expect(boxDraft(o)).toMatchObject({
    content: MESSAGE_CONTENT,
    settings: picked,
    placedHost,
  });
  expect(boxDraft(o)?.returnedSandbox ?? null).toBeNull();
});

it("keeps the message's set-aside folders beside a model main has not heard of when the send is stopped", async () => {
  const o = await openBoxSendWithFolders("set-aside");
  const picked = { ...PICKED_SETTINGS, model: "picked-after-send" };
  o.newBot.getState().setSettings(address.epicId, picked);

  stopOntoSandbox(o);
  await mainCopyArrives(o);

  expect(boxDraft(o)).toMatchObject({
    content: MESSAGE_CONTENT,
    settings: picked,
    workspace: null,
    keptWorkspace: { folders: ["/work/app"] },
  });
});
