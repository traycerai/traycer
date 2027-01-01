import { createHash } from "node:crypto";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { pendingLandingReturnRecord } from "@/lib/sandboxes/pending-landing-return-record";
import { describe, expect, it } from "vitest";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { pendingLandingDriverRecord } from "../pending-landing-driver-record";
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
  it.each([{}, { keepProgramsMinutes: 720 }, { keepProgramsMinutes: 4320 }])(
    "preserves a Linux period %j through issue and return",
    (programs) => {
      const target = {
        ...STAGED_NEW_TARGET,
        shape: { ...STAGED_NEW_TARGET.shape, ...programs },
      };
      const staged = {
        ...stage,
        target,
        phase: "staged",
        createdHostId: null,
        createdSandboxId: null,
      };
      expect(read(pending, staged)?.state).toBe("unclaimed");
      const destination = { target, clientRequestId: stage.clientRequestId };
      const returned = pendingLandingReturnRecord(
        JSON.stringify({
          ...pending,
          returnRequested: { saveInDrafts: true, destination },
        }),
        id,
        accountId,
      );
      expect(returned?.target).toStrictEqual(target);
    },
  );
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

  it("accepts a claim carrying the start it confirmed, plain or after a refused wake, and holds a malformed one", () => {
    const confirmedStart = { lastTransitionAt: 1_000, stamp: 3, page: 1.5 };
    const confirmed = { ...dispatch, confirmedStart };
    expect(read({ ...pending, dispatch: confirmed }, stage)?.state).toBe(
      "claimed",
    );
    for (const wake of [
      { blocker: "wake" },
      { blocker: "wake", wakeFailureCode: "credits" },
    ])
      expect(
        read({ ...pending, dispatch: { ...confirmed, ...wake } }, stage)?.state,
      ).toBe("claimed");
    const { page: _page, ...missing } = confirmedStart;
    for (const malformed of [
      missing,
      { ...confirmedStart, extra: 1 },
      { ...confirmedStart, stamp: "3" },
      { ...confirmedStart, page: null },
      [1_000, 3, 1.5],
      null,
    ])
      expect(
        read(
          {
            ...pending,
            dispatch: { ...dispatch, confirmedStart: malformed },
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

describe("a claim for a message sent with no account chosen", () => {
  const marked = { ...pending, accountFollowsDefault: true };
  const claim = (settings: typeof dispatch.input.settings) => ({
    ...dispatch,
    input: {
      ...dispatch.input,
      settings,
      initialMessage: { ...dispatch.input.initialMessage, settings },
    },
  });
  const filled = { ...PICKED_SETTINGS, profileId: "work" };

  const sentWithAccount = {
    ...PICKED_SETTINGS,
    profileId: "personal",
  };

  it.each([
    { change: "fill in the account", sent: marked, settings: filled },
    {
      change: "replace a filled-in account",
      sent: { ...marked, settings: sentWithAccount },
      settings: filled,
    },
    {
      change: "drop a filled-in account",
      sent: { ...marked, settings: sentWithAccount },
      settings: PICKED_SETTINGS,
    },
  ])("may $change", ({ sent, settings }) => {
    expect(read({ ...sent, dispatch: claim(settings) }, stage)?.state).toBe(
      "claimed",
    );
  });

  it.each([
    {
      claimed: "an account without the mark",
      record: pending,
      settings: filled,
    },
    {
      claimed: "another account than the one sent, without the mark",
      record: { ...pending, settings: sentWithAccount },
      settings: filled,
    },
    {
      claimed: "no account where one was sent, without the mark",
      record: { ...pending, settings: sentWithAccount },
      settings: PICKED_SETTINGS,
    },
    {
      claimed: "a different model too",
      record: marked,
      settings: { ...filled, model: "different" },
    },
    {
      claimed: "a blank account",
      record: marked,
      settings: { ...PICKED_SETTINGS, profileId: "  " },
    },
  ])("is held for $claimed", ({ record, settings }) => {
    expect(read({ ...record, dispatch: claim(settings) }, stage)).toBeNull();
  });
});
