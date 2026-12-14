import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { pendingLandingDriverRecord } from "../pending-landing-driver-record";
import {
  annotated,
  cards,
  cropHash,
  firstCrop as first,
  lastCrop as last,
} from "./marked-annotation-fixtures";
import {
  accountId,
  dispatch,
  id,
  pending,
  source,
  stage,
} from "./marked-driver-fixtures";

const read = (record: unknown, stageValue: unknown) =>
  pendingLandingDriverRecord(
    JSON.stringify(record),
    JSON.stringify(stageValue),
    id,
    accountId,
    4,
    false,
  );

describe("marked pending driver record", () => {
  it("keeps an empty whole sidecar distinct from an ordinary claim", () => {
    const request = { ...annotated.request, browserAnnotations: [] };
    const empty = { ...annotated, request };
    const withEmpty = {
      ...dispatch,
      input: {
        ...dispatch.input,
        initialMessage: {
          ...dispatch.input.initialMessage,
          browserAnnotations: [],
        },
      },
    };
    expect(read({ ...empty, dispatch: withEmpty }, stage)?.state).toBe(
      "claimed",
    );
    expect(read({ ...empty, dispatch }, stage)).toBeNull();
    expect(
      read({ ...empty, request: { ...request, extra: true } }, stage),
    ).toBeNull();
  });

  it("proves each appended crop in order without consuming an editor image of the same hash", () => {
    const { b64content } = first.attrs;
    const original = {
      id: "original",
      mimeType: "image/png",
      byHashEligible: true,
    };
    const body = MESSAGE_CONTENT.content ?? [];
    const saved = {
      type: "imageAttachment",
      attrs: { ...original, hash: cropHash },
    };
    const inline = { ...saved, attrs: { ...original, b64content } };
    const record = {
      ...annotated,
      content: { ...MESSAGE_CONTENT, content: [...body, saved] },
    };
    const claim = (nodes: readonly unknown[], sidecar: unknown) =>
      read(
        {
          ...record,
          dispatch: {
            ...dispatch,
            input: {
              ...dispatch.input,
              initialMessage: {
                ...dispatch.input.initialMessage,
                content: { ...MESSAGE_CONTENT, content: [...body, ...nodes] },
                browserAnnotations: sidecar,
              },
            },
          },
        },
        stage,
      );
    const nodes = [inline, first, last];
    expect(claim(nodes, cards)?.state).toBe("claimed");
    expect(claim(nodes, [...cards].reverse())).toBeNull();
    expect(claim(nodes, undefined)).toBeNull();
    expect(claim([first, last], cards)).toBeNull();
    expect(claim([inline, first], cards)).toBeNull();
    expect(claim([inline, last, first], cards)).toBeNull();
    expect(claim([...nodes, first], cards)).toBeNull();
    for (const change of [
      { id: first.attrs.id },
      { b64content: Buffer.from("different").toString("base64") },
      { hash: "a".repeat(64) },
      { size: 1 },
      { mimeType: "image/gif" },
      { byHashEligible: true },
    ]) {
      const replaced = { ...last, attrs: { ...last.attrs, ...change } };
      expect(claim([inline, first, replaced], cards)).toBeNull();
    }
  });

  it("admits a held wake only as a sending claim's sole extra field", () => {
    const wakeUnconfirmed = {
      kind: "unconfirmed",
      requestedAt: 10,
      name: "sandbox",
      evidence: { verb: "resume", result: "unproved", cause: null },
    };
    const held = { ...dispatch, wakeUnconfirmed };
    expect(read({ ...pending, dispatch: held }, stage)?.state).toBe("claimed");
    for (const extra of [
      { status: "uncertain" },
      { blocker: "wake" },
      { wakeFailureCode: "credits" },
      { wakeUnconfirmed: { ...wakeUnconfirmed, requestedAt: "now" } },
      { wakeUnconfirmed: { ...wakeUnconfirmed, extra: 1 } },
    ]) {
      expect(
        read({ ...pending, dispatch: { ...held, ...extra } }, stage),
      ).toBeNull();
    }
  });

  it("identifies the original unclaimed record and its exact deterministic claimed message", () => {
    expect(read(pending, stage)?.state).toBe("unclaimed");
    expect(read({ ...pending, dispatch }, stage)?.state).toBe("claimed");
  });

  it("holds a changed source, account, stage or message identity", () => {
    expect(
      read(
        { ...pending, landingSource: { ...source, clearRevision: 5 } },
        stage,
      ),
    ).toBeNull();
    expect(read({ ...pending, userId: "user-2" }, stage)).toBeNull();
    expect(
      read({ ...pending, dispatch }, { ...stage, createdHostId: "host-2" }),
    ).toBeNull();
    expect(
      read(
        {
          ...pending,
          dispatch: {
            ...dispatch,
            input: { ...dispatch.input, chatId: "different" },
          },
        },
        stage,
      ),
    ).toBeNull();
    expect(
      read(
        {
          ...pending,
          dispatch: {
            ...dispatch,
            input: {
              ...dispatch.input,
              initialMessage: {
                ...dispatch.input.initialMessage,
                content: { type: "doc", content: [] },
              },
            },
          },
        },
        stage,
      ),
    ).toBeNull();
  });

  it("binds an existing target to its actual staged host and sandbox", () => {
    expect(read(pending, { ...stage, createdHostId: "other-host" })).toBeNull();
    expect(
      read(pending, { ...stage, createdSandboxId: "other-sandbox" }),
    ).toBeNull();
    expect(read(pending, { ...stage, createdHostId: null })).toBeNull();
    expect(
      read(pending, {
        ...stage,
        phase: "staged",
        createdHostId: null,
        createdSandboxId: null,
      })?.state,
    ).toBe("unclaimed");
  });

  it("binds inline bytes and by-hash flags to the original image", () => {
    const bytes = Buffer.from("known image bytes");
    const hash = createHash("sha256").update(bytes).digest("hex");
    const attrs = {
      id: "image-1",
      hash,
      byHashEligible: true,
      mimeType: "image/png",
    };
    const sourceContent = {
      ...MESSAGE_CONTENT,
      content: [
        ...(MESSAGE_CONTENT.content ?? []),
        { type: "imageAttachment", attrs },
      ],
    };
    const marked = { ...pending, content: sourceContent };
    const hashDispatch = {
      ...dispatch,
      input: {
        ...dispatch.input,
        initialMessage: {
          ...dispatch.input.initialMessage,
          content: sourceContent,
          attachmentsByHash: true,
        },
      },
    };
    expect(read({ ...marked, dispatch: hashDispatch }, stage)?.state).toBe(
      "claimed",
    );
    expect(
      read(
        {
          ...marked,
          dispatch: {
            ...hashDispatch,
            input: {
              ...hashDispatch.input,
              initialMessage: {
                ...hashDispatch.input.initialMessage,
                attachmentsByHash: false,
              },
            },
          },
        },
        stage,
      ),
    ).toBeNull();
    const { hash: _hash, ...inlineAttrs } = attrs;
    const inlineContent = {
      ...sourceContent,
      content: [
        ...(MESSAGE_CONTENT.content ?? []),
        {
          type: "imageAttachment",
          attrs: { ...inlineAttrs, b64content: bytes.toString("base64") },
        },
      ],
    };
    const inlineDispatch = {
      ...dispatch,
      input: {
        ...dispatch.input,
        initialMessage: {
          ...dispatch.input.initialMessage,
          content: inlineContent,
        },
      },
    };
    expect(read({ ...marked, dispatch: inlineDispatch }, stage)?.state).toBe(
      "claimed",
    );
    const altered = {
      ...inlineContent,
      content: [
        ...(MESSAGE_CONTENT.content ?? []),
        {
          type: "imageAttachment",
          attrs: {
            ...inlineAttrs,
            b64content: Buffer.from("wrong").toString("base64"),
          },
        },
      ],
    };
    expect(
      read(
        {
          ...marked,
          dispatch: {
            ...inlineDispatch,
            input: {
              ...inlineDispatch.input,
              initialMessage: {
                ...inlineDispatch.input.initialMessage,
                content: altered,
              },
            },
          },
        },
        stage,
      ),
    ).toBeNull();
  });

  it("holds a model substitution and unexpected browser annotations without evidence", () => {
    expect(
      read(
        {
          ...pending,
          dispatch: {
            ...dispatch,
            input: {
              ...dispatch.input,
              settings: { ...PICKED_SETTINGS, model: "different" },
              initialMessage: {
                ...dispatch.input.initialMessage,
                settings: { ...PICKED_SETTINGS, model: "different" },
              },
            },
          },
        },
        stage,
      ),
    ).toBeNull();
    expect(
      read(
        {
          ...pending,
          dispatch: {
            ...dispatch,
            input: {
              ...dispatch.input,
              initialMessage: {
                ...dispatch.input.initialMessage,
                browserAnnotations: [],
              },
            },
          },
        },
        stage,
      ),
    ).toBeNull();
  });

  it("holds return, Stop, retry mailbox and unsupported claim shapes", () => {
    expect(
      read({ ...pending, returnRequested: { saveInDrafts: true } }, stage),
    ).toBeNull();
    expect(read({ ...pending, stopRequested: true }, stage)).toBeNull();
    expect(
      read(pending, { ...stage, retryRequest: { id: "retry" } }),
    ).toBeNull();
    expect(
      read({ ...pending, dispatch: { ...dispatch, blocker: "host" } }, stage),
    ).toBeNull();
  });

  it("lets a create's presence run ahead of a creating stage only while unclaimed", () => {
    const creating = {
      ...stage,
      phase: "creating",
      createdHostId: null,
      createdSandboxId: null,
      target: { ...stage.target, kind: "existing" },
    };
    const ahead = {
      ...pending,
      createdSandbox: { sandboxId: "sandbox-1", rowSeen: false },
    };
    expect(read(ahead, creating)?.state).toBe("unclaimed");
    expect(read(ahead, { ...stage, createdSandboxId: "sandbox-2" })).toBeNull();
    expect(
      read({ ...ahead, dispatch }, { ...stage, createdSandboxId: "sandbox-2" }),
    ).toBeNull();
  });

  it("accepts exactly the claim a refused wake leaves, and nothing wider", () => {
    expect(
      read({ ...pending, dispatch: { ...dispatch, blocker: "wake" } }, stage)
        ?.state,
    ).toBe("claimed");
    expect(
      read(
        {
          ...pending,
          dispatch: {
            ...dispatch,
            blocker: "wake",
            wakeFailureCode: "credits",
          },
        },
        stage,
      )?.state,
    ).toBe("claimed");
    expect(
      read(
        {
          ...pending,
          dispatch: { ...dispatch, status: "uncertain", blocker: "wake" },
        },
        stage,
      ),
    ).toBeNull();
    expect(
      read(
        {
          ...pending,
          dispatch: { ...dispatch, blocker: "wake", wakeFailureCode: "" },
        },
        stage,
      ),
    ).toBeNull();
    expect(
      read(
        { ...pending, dispatch: { ...dispatch, wakeFailureCode: "credits" } },
        stage,
      ),
    ).toBeNull();
    expect(
      read(
        {
          ...pending,
          dispatch: {
            ...dispatch,
            blocker: "wake",
            wakeFailureCode: "credits",
            extra: 1,
          },
        },
        stage,
      ),
    ).toBeNull();
  });

  it("proves an unclaimed record on a failed stage only for its return, never a claim", () => {
    const refused = { ...stage, failure: { kind: "not-sent" } };
    expect(read(pending, refused)).toBeNull();
    expect(
      pendingLandingDriverRecord(
        JSON.stringify(pending),
        JSON.stringify(refused),
        id,
        accountId,
        4,
        true,
      )?.state,
    ).toBe("unclaimed");
    expect(
      pendingLandingDriverRecord(
        JSON.stringify({ ...pending, dispatch }),
        JSON.stringify(refused),
        id,
        accountId,
        4,
        true,
      ),
    ).toBeNull();
    expect(
      pendingLandingDriverRecord(
        JSON.stringify(pending),
        JSON.stringify({ ...stage, failure: "not-sent" }),
        id,
        accountId,
        4,
        true,
      ),
    ).toBeNull();
  });

  it("keeps a claim provable after main consumed a Retry, and holds a malformed one", () => {
    const retried = {
      ...pending,
      dispatch,
      observationRequestedAt: 2,
      retryHandledId: "retry-1",
    };
    expect(read(retried, stage)?.state).toBe("claimed");
    expect(
      read(
        { ...retried, dispatch: { ...dispatch, status: "uncertain" } },
        stage,
      )?.state,
    ).toBe("claimed");
    expect(read({ ...retried, retryHandledId: "" }, stage)).toBeNull();
    expect(read({ ...retried, retryHandledId: 7 }, stage)).toBeNull();
  });
});
