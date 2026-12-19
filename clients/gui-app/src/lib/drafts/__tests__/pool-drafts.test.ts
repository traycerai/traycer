import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  DraftDocument,
  DraftWrite,
  HostRpcRegistry,
} from "@traycer/protocol/host";
import { afterEach, describe, expect, it } from "vitest";

import {
  composerDocument,
  typed,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import { createAccountHost } from "@/lib/host/__tests__/account-host-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  deletePoolDraft,
  savePoolDraft,
  type PoolDraft,
} from "@/lib/drafts/pool-drafts";

interface PoolFixture {
  readonly client: HostClient<HostRpcRegistry>;
  readonly sent: () => ReadonlyArray<string>;
  readonly upserted: DraftWrite[];
}

/** A real typed client over a recording transport; upsert throws `refusal` if given. */
function pool(input: {
  readonly listed: ReadonlyArray<DraftDocument>;
  readonly refusal?: Error;
  readonly deleted?: boolean;
}): PoolFixture {
  const upserted: DraftWrite[] = [];
  const host = createAccountHost({
    "drafts.list": () => ({
      drafts: [...input.listed],
      tombstones: [],
      snapshotSeq: 1,
      scopeId: null,
    }),
    "drafts.upsert": ({ draft }) => {
      if (input.refusal !== undefined) throw input.refusal;
      upserted.push(draft);
      return { draft: { ...chatDraft(), ...draft } };
    },
    "drafts.delete": () => ({ deleted: input.deleted ?? true }),
  });
  return {
    client: host.client,
    sent: () => host.sent().map((request) => request.method),
    upserted,
  };
}

function rpcError(code: "update-required" | "RPC_ERROR"): HostRpcError {
  return new HostRpcError({
    code,
    message: code,
    requestId: "r1",
    method: "drafts.upsert",
    fatalDetails: null,
  });
}

function chatDraft(): Extract<PoolDraft, { kind: "chat-composer" }> {
  const draft = composerDocument("draft-1", 4, {
    epicId: "epic-1",
    chatId: "chat-1",
  });
  if (draft.kind !== "chat-composer") throw new Error("fixture kind");
  return draft;
}

afterEach(() => {
  useAuthStore.getState().setSignedOut();
});

describe("pool drafts", () => {
  it("saves new content over the draft, keeping its target and revision", async () => {
    const draft = chatDraft();
    const { client, upserted } = pool({ listed: [draft] });
    expect(await savePoolDraft(client, draft, typed("edited"))).toMatchObject({
      draftId: "draft-1",
      portable: { content: typed("edited") },
    });
    expect(upserted).toMatchObject([
      {
        draftId: "draft-1",
        kind: "chat-composer",
        target: draft.target,
        revision: 4,
        portable: { content: typed("edited"), selection: null },
      },
    ]);
  });

  it("sends an unsent New bot's opening unchanged, and null for an ordinary draft", async () => {
    const opening = {
      messageId: "message-1",
      clientActionId: "action-1",
      thread: null,
      fork: null,
    };
    const opened: PoolDraft = { ...chatDraft(), opening };
    const sentOpening = pool({ listed: [opened] });
    await savePoolDraft(sentOpening.client, opened, typed("edited"));
    const sentOrdinary = pool({ listed: [chatDraft()] });
    await savePoolDraft(sentOrdinary.client, chatDraft(), typed("edited"));

    expect(sentOpening.upserted).toMatchObject([
      { kind: "chat-composer", opening },
    ]);
    expect(sentOrdinary.upserted).toMatchObject([
      { kind: "chat-composer", opening: null },
    ]);
  });

  it("answers update-required for the typed refusal without re-reading the list", async () => {
    const draft = chatDraft();
    const { client, sent } = pool({
      listed: [draft],
      refusal: rpcError("update-required"),
    });
    expect(await savePoolDraft(client, draft, typed("x"))).toBe(
      "update-required",
    );
    expect(sent()).toEqual(["drafts.upsert"]);
  });

  it("answers gone for a generic error only when the row is no longer listed", async () => {
    const draft = chatDraft();
    const failure = rpcError("RPC_ERROR");
    const gone = pool({ listed: [], refusal: failure });
    expect(await savePoolDraft(gone.client, draft, typed("x"))).toBe("gone");

    const listed = pool({ listed: [draft], refusal: failure });
    await expect(
      savePoolDraft(listed.client, draft, typed("x")),
    ).rejects.toMatchObject({ code: "RPC_ERROR" });
  });

  it("deletes by id and reports the pool's answer", async () => {
    const { client, sent } = pool({ listed: [], deleted: false });
    expect(await deletePoolDraft(client, "draft-1")).toBe(false);
    expect(sent()).toEqual(["drafts.delete"]);
  });
});
