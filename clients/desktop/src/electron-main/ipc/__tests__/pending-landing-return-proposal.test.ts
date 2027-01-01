import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  composerDisplayPlainText,
  pendingLandingDisplayMatches,
} from "@/lib/composer/composer-display-plain-text";
import { stripBase64ImageNodes } from "@/lib/composer/strip-base64-image-nodes";
import {
  parseJsonValue,
  parseLandingDraft,
} from "../../../ipc-contracts/window-state-parsers";
import { pendingSandboxRecoveryDraftId } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import { pendingLandingReturnRecord } from "@/lib/sandboxes/pending-landing-return-record";
import {
  pendingLandingIssueRecord,
  pendingLandingConfirmedUnclaimedRecord,
} from "@/lib/sandboxes/pending-landing-issue-record";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { pendingLandingReturnProposal } from "../pending-landing-return-proposal";
import { pendingLandingRowMatch } from "../pending-landing-row-match";
import { pendingLandingRunExpectation } from "../pending-landing-run-match";
import { pendingLandingSourceMatch } from "../pending-landing-source-match";

const hash = "a".repeat(64);
const marker = {
  kind: "task",
  badgeColor: null,
  openedAt: 1,
  accountId: "alice",
  hostId: null,
};
const settings = {
  harnessId: "claude",
  model: "sonnet",
  permissionMode: "auto_accept_edits",
  reasoningEffort: "medium",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
  ultracode: true,
};
const target = {
  kind: "existing",
  hostId: "host",
  sandboxId: "sandbox",
  name: "build-box",
  configuration: { kind: "personal" },
  verb: "resume",
};
const image = {
  type: "imageAttachment",
  attrs: {
    id: "image-1",
    hash,
    fileName: "image.png",
    mimeType: "image/png",
    size: "32",
    b64content: null,
  },
};
const file = {
  type: "fileAttachment",
  attrs: {
    id: "file-1",
    hash: "b".repeat(64),
    fileName: "notes.txt",
    mediaType: "text/plain",
    size: "5",
    uploadState: null,
  },
};

function source(content: unknown, intro: unknown, text: string): string {
  return JSON.stringify({
    id: "send-1",
    userId: "alice",
    epicId: "task-1",
    request: { kind: "chat", parentId: null, placement: null },
    content,
    text,
    settings,
    createdAt: 10,
    epicConfirmed: false,
    delivery: null,
    dispatch: null,
    returnRequested: {
      saveInDrafts: true,
      destination: { target, clientRequestId: null },
    },
    intro,
  });
}

function proposal(raw: string) {
  const record = pendingLandingReturnRecord(raw, "send-1", "alice");
  if (record === null) throw new Error("invalid pending fixture");
  return pendingLandingReturnProposal(
    record,
    pendingSandboxRecoveryDraftId("send-1"),
    20,
  );
}

describe("pending landing return proposal", () => {
  it("keeps a pre-task key distinct from a legacy or task-bound key in the saved row", () => {
    const content = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "fix" }] },
      ],
    };
    const parsed: unknown = JSON.parse(source(content, marker, "fix"));
    if (!isFieldRecord(parsed)) throw new Error("invalid pending fixture");
    const key = {
      target: STAGED_NEW_TARGET,
      clientRequestId: "early",
      createAccount: { type: "TEAM", teamId: "acme" },
    };
    const raw = (createTaskId: unknown) =>
      JSON.stringify({
        ...parsed,
        returnRequested: {
          saveInDrafts: true,
          destination: { ...key, createTaskId },
        },
      });
    const record = pendingLandingReturnRecord(raw(null), "send-1", "alice");
    const result = proposal(raw(null));
    if (record === null || result === null) throw new Error("missing proposal");
    expect(result.draft.returnedSandbox).toEqual({
      ...key,
      userId: "alice",
      createTaskId: null,
    });
    expect(
      pendingLandingRowMatch(
        record,
        result.draft.id,
        result.draft,
        result.draft,
      ),
    ).not.toBeNull();
    const saved = result.draft.returnedSandbox;
    if (!isFieldRecord(saved)) throw new Error("missing returned sandbox");
    const { createAccount: _account, ...withoutPayer } = saved;
    for (const payer of [
      {},
      { createAccount: { type: "PERSONAL" } },
      { createAccount: { type: "TEAM", teamId: "other" } },
    ] as const) {
      const changed = {
        ...result.draft,
        returnedSandbox: parseJsonValue({ ...withoutPayer, ...payer }),
      };
      expect(
        pendingLandingRowMatch(record, result.draft.id, changed, changed),
      ).toBeNull();
    }
    for (const other of [undefined, "some-task"]) {
      const changed = proposal(raw(other));
      if (changed === null) throw new Error("missing alternate proposal");
      expect(
        pendingLandingRowMatch(
          record,
          result.draft.id,
          changed.draft,
          changed.draft,
        ),
      ).toBeNull();
    }
    for (const invalid of ["  ", 42])
      expect(
        pendingLandingReturnRecord(raw(invalid), "send-1", "alice"),
      ).toBeNull();
  });

  const content = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "please fix" }] },
    ],
  };
  const parsed: unknown = JSON.parse(source(content, marker, "please fix"));
  if (!isFieldRecord(parsed))
    throw new Error("expected the existing return fixture");
  const reference = {
    draftId: "original",
    windowId: "w1",
    ownershipEpoch: null,
    clearRevision: 0,
  };
  const storeId = "70e92a44-6a36-49cd-8253-7c612b8d72ad";
  const withEvidence = (
    accountId: string,
    evidence: { baseRevision?: number; outstandingDigest?: string },
  ) =>
    proposal(
      JSON.stringify({
        ...parsed,
        sourceMirrorHostId: "host",
        landingSource: {
          ...reference,
          sentLanding: {
            accountId,
            hostId: "host",
            landing: {
              storeId,
              operationId: "f2661777-1221-49d8-88f9-c99049663fb6",
              contentFingerprint: "submitted",
              expectedRevision: 8,
              ...evidence,
            },
          },
        },
      }),
    );

  for (const [reason, evidence, expected] of [
    ["a bare expected revision", {}, undefined],
    [
      "a missing digest for a predicted revision",
      { baseRevision: 7 },
      undefined,
    ],
    [
      "a gap before an attempted save",
      { baseRevision: 6, outstandingDigest: hash },
      undefined,
    ],
    ["an acknowledged save", { baseRevision: 8 }, { revision: 8 }],
    [
      "an attempt with an unknown base",
      { outstandingDigest: hash },
      { revision: 0, attempt: { revision: 8, digest: hash } },
    ],
  ] as const) {
    it("returns the draft and checks the marker for " + reason, () => {
      const result = withEvidence("alice", evidence);
      expect(result?.draft.id).toBe(pendingSandboxRecoveryDraftId("send-1"));
      if (expected === undefined)
        expect(result?.draft.returnedMirror).toBeUndefined();
      else expect(result?.draft.returnedMirror).toMatchObject(expected);
    });
  }

  it("keeps legacy records and rejects malformed marked source evidence", () => {
    const legacy = pendingLandingReturnRecord(
      JSON.stringify(parsed),
      "send-1",
      "alice",
    );
    if (legacy === null)
      throw new Error("the legacy return must remain readable");
    expect(legacy.landingSource).toBeUndefined();
    const withAttempt = (accountId: string) =>
      withEvidence(accountId, { baseRevision: 7, outstandingDigest: hash });
    expect(withAttempt("alice")?.draft.returnedMirror).toEqual({
      kind: "landing-return-v1",
      draftId: reference.draftId,
      hostId: "host",
      storeId,
      revision: 7,
      attempt: { revision: 8, digest: hash },
    });
    expect(withAttempt("bob")?.draft.returnedMirror).toBeUndefined();
    const marked = JSON.stringify({ ...parsed, landingSource: reference });
    expect(
      pendingLandingReturnRecord(marked, "send-1", "alice")?.landingSource,
    ).toEqual(reference);
    expect(pendingLandingReturnRecord(marked, "send-1", "bob")).toBeNull();
    for (const bad of [
      null,
      {},
      { ...reference, ownershipEpoch: 1 },
      { ...reference, clearRevision: -1 },
      { ...reference, extra: true },
    ]) {
      expect(
        pendingLandingReturnRecord(
          JSON.stringify({ ...parsed, landingSource: bad }),
          "send-1",
          "alice",
        ),
      ).toBeNull();
    }
  });

  it("admits a confirmed return only for a marked record with no claim", () => {
    const content = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "please fix" }] },
      ],
    };
    const parsed: unknown = JSON.parse(source(content, marker, "please fix"));
    if (!isFieldRecord(parsed))
      throw new Error("expected the existing return fixture");
    const reference = {
      draftId: "original",
      windowId: "w1",
      ownershipEpoch: null,
      clearRevision: 0,
    };
    const confirmed = {
      ...parsed,
      epicConfirmed: true,
      landingSource: reference,
      observationRequestedAt: 5,
      retryHandledId: "retry-1",
    };
    expect(
      pendingLandingReturnRecord(JSON.stringify(confirmed), "send-1", "alice")
        ?.landingSource,
    ).toEqual(reference);
    const { landingSource: _source, ...legacyConfirmed } = confirmed;
    expect(
      pendingLandingReturnRecord(
        JSON.stringify({ ...legacyConfirmed, retryHandledId: undefined }),
        "send-1",
        "alice",
      ),
    ).toBeNull();
    expect(
      pendingLandingReturnRecord(
        JSON.stringify({ ...confirmed, dispatch: { status: "uncertain" } }),
        "send-1",
        "alice",
      ),
    ).toBeNull();
    expect(
      pendingLandingReturnRecord(
        JSON.stringify({ ...confirmed, retryHandledId: "" }),
        "send-1",
        "alice",
      ),
    ).toBeNull();
    expect(
      pendingLandingReturnRecord(
        JSON.stringify({
          ...parsed,
          landingSource: reference,
          retryHandledId: "r",
        }),
        "send-1",
        "alice",
      ),
    ).toBeNull();
  });

  it("carries marked content, settled file and hash-only image without changing their attributes", () => {
    const content = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "please fix" }, image, file],
        },
      ],
    };
    const raw = source(content, marker, "please fix");
    const record = pendingLandingReturnRecord(raw, "send-1", "alice");
    if (record === null) throw new Error("invalid pending fixture");
    const result = proposal(raw);
    expect(result).toMatchObject({
      draft: {
        content: null,
        closed: true,
        deviceOnly: { content, intro: marker },
        returnedSandbox: { target, clientRequestId: null, userId: "alice" },
      },
      row: { images: [{ hash, mimeType: "image/png", size: 32 }] },
    });
    if (result === null) throw new Error("missing proposal");
    const changed = {
      ...result.draft,
      deviceOnly: { content: { type: "doc", content: [] }, intro: marker },
    };
    expect(
      pendingLandingRowMatch(record, result.draft.id, changed, changed),
    ).toBeNull();
  });

  it("proposes a return for a pending send whose marker is the old shape, and matches the row it proposed", () => {
    const content = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "please fix" }] },
      ],
    };
    // What a build that stored a new task's environment wrote into the send.
    const oldMarker = {
      ...marker,
      environment: {
        id: "personal",
        bucket: "personal",
        ownerId: null,
        hostId: null,
      },
      provisional: true,
    };
    const raw = source(content, oldMarker, "please fix");
    const record = pendingLandingReturnRecord(raw, "send-1", "alice");
    if (record === null) throw new Error("invalid pending fixture");

    const result = proposal(raw);

    if (result === null) throw new Error("the old-shape marker was refused");
    expect(result.draft.deviceOnly).toEqual({ content, intro: oldMarker });
    expect(
      pendingLandingRowMatch(
        record,
        result.draft.id,
        result.draft,
        result.draft,
      ),
    ).not.toBeNull();
  });

  it("matches a projected ordinary empty group and holds an unprojected source", () => {
    const content: JsonContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "please fix" }] },
        { type: "attachmentGroup", content: [] },
      ],
    };
    const projected = stripBase64ImageNodes(content);
    const row = (value: JsonContent) =>
      parseLandingDraft({
        id: "source",
        content: value,
        selection: null,
        lastTouchedAt: 1,
        settings: null,
        workspace: null,
        closed: false,
      });
    const projectedRow = row(projected);
    const unprojectedRow = row(content);
    if (projectedRow === null || unprojectedRow === null)
      throw new Error("expected source rows");
    expect(
      pendingLandingSourceMatch(
        { content: projected },
        "alice",
        projectedRow,
        null,
      ),
    ).toEqual([]);
    expect(
      pendingLandingSourceMatch(
        { content: projected },
        "alice",
        unprojectedRow,
        null,
      ),
    ).toBeNull();
  });

  it("admits only an exact marked unclaimed handoff for source checks", () => {
    const content = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "please fix" }] },
      ],
    };
    const parsed: unknown = JSON.parse(source(content, marker, "please fix"));
    if (!isFieldRecord(parsed))
      throw new Error("expected the existing return fixture");
    const initial = Object.fromEntries(
      Object.entries(parsed).filter(([key]) => key !== "returnRequested"),
    );
    const reference = {
      draftId: "original",
      windowId: "w1",
      ownershipEpoch: null,
      clearRevision: 0,
    };
    const unconfirmed = JSON.stringify({
      ...initial,
      landingSource: reference,
    });
    const confirmed = JSON.stringify({
      ...initial,
      landingSource: reference,
      epicConfirmed: true,
    });
    expect(
      pendingLandingIssueRecord(unconfirmed, "send-1", "alice", 0)
        ?.landingSource,
    ).toEqual(reference);
    expect(
      pendingLandingConfirmedUnclaimedRecord(unconfirmed, "send-1", "alice", 0),
    ).toBeNull();
    expect(
      pendingLandingConfirmedUnclaimedRecord(confirmed, "send-1", "alice", 0)
        ?.landingSource,
    ).toEqual(reference);
    expect(
      pendingLandingConfirmedUnclaimedRecord(confirmed, "send-1", "bob", 0),
    ).toBeNull();
    expect(
      pendingLandingConfirmedUnclaimedRecord(confirmed, "send-1", "alice", 1),
    ).toBeNull();
    expect(
      pendingLandingConfirmedUnclaimedRecord(
        JSON.stringify({
          ...initial,
          landingSource: reference,
          epicConfirmed: true,
          dispatch: {},
        }),
        "send-1",
        "alice",
        0,
      ),
    ).toBeNull();
    expect(
      pendingLandingConfirmedUnclaimedRecord(
        JSON.stringify({
          ...parsed,
          landingSource: reference,
          epicConfirmed: true,
        }),
        "send-1",
        "alice",
        0,
      ),
    ).toBeNull();
  });

  it("keeps a valid legacy image group but holds a group that would drop a file", () => {
    const paragraph = {
      type: "paragraph",
      content: [{ type: "text", text: "please fix" }],
    };
    const row = (child: unknown) =>
      parseLandingDraft({
        id: "source",
        content: {
          type: "doc",
          content: [{ type: "attachmentGroup", content: [child] }, paragraph],
        },
        selection: null,
        lastTouchedAt: 1,
        settings: null,
        workspace: null,
        closed: false,
      });
    const withImage = row(image);
    const withFile = row(file);
    if (withImage === null || withFile === null)
      throw new Error("expected source rows");
    const normalizedImage = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [image, { type: "text", text: "please fix" }],
        },
      ],
    };
    expect(
      pendingLandingSourceMatch(
        { content: normalizedImage },
        "alice",
        withImage,
        null,
      ),
    ).toEqual([{ hash, mimeType: "image/png", size: 32 }]);
    expect(
      pendingLandingSourceMatch(
        { content: { type: "doc", content: [paragraph] } },
        "alice",
        withFile,
        null,
      ),
    ).toBeNull();
  });

  it("holds a stripped quote whose display text changed but accepts a harmless empty group", () => {
    const group: JsonContent = { type: "attachmentGroup", content: [] };
    const paragraph = (text: string): JsonContent => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    });
    const quote: JsonContent = {
      type: "doc",
      content: [
        {
          type: "blockquote",
          content: [paragraph("A"), group, paragraph("B")],
        },
      ],
    };
    const original = composerDisplayPlainText(quote);
    const stripped = stripBase64ImageNodes(quote);
    expect(original).toBe("> A\n>\n> B");
    expect(
      pendingLandingReturnRecord(
        source(stripped, marker, original),
        "send-1",
        "alice",
      ),
    ).toBeNull();
    const ordinary: JsonContent = {
      type: "doc",
      content: [paragraph("A"), group, paragraph("B")],
    };
    const ordinaryText = composerDisplayPlainText(ordinary);
    expect(
      proposal(source(stripBase64ImageNodes(ordinary), marker, ordinaryText)),
    ).not.toBeNull();
  });

  it("matches the desktop JSON depth boundary for marked and unmarked rows", () => {
    for (const depth of [59, 60, 61, 62, 63, 64]) {
      let nested: unknown = "x";
      for (let i = 0; i < depth; i += 1) nested = { next: nested };
      const body: unknown = { type: "doc", attrs: { nested } };
      expect(pendingLandingDisplayMatches(body, "", false)).toBe(
        parseJsonValue(body) !== undefined,
      );
      expect(pendingLandingDisplayMatches(body, "", true)).toBe(
        parseJsonValue({ content: body, intro: marker }) !== undefined,
      );
    }
  });

  it("holds an in-flight file, inline image, or marker owned by another account", () => {
    const doc = (node: unknown) => ({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "please fix" }, node],
        },
      ],
    });
    expect(
      proposal(
        source(
          doc({ ...file, attrs: { ...file.attrs, uploadState: "pending" } }),
          marker,
          "please fix",
        ),
      ),
    ).toBeNull();
    expect(
      proposal(
        source(
          doc({ ...image, attrs: { ...image.attrs, b64content: "data" } }),
          marker,
          "please fix",
        ),
      ),
    ).toBeNull();
    expect(
      proposal(
        source(doc(file), { ...marker, accountId: "bob" }, "please fix"),
      ),
    ).toBeNull();
    const mismatched = source(
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "different" }] },
        ],
      },
      marker,
      "please fix",
    );
    expect(
      pendingLandingReturnRecord(mismatched, "send-1", "alice"),
    ).toBeNull();
    const attachmentOnly = source(
      { type: "doc", content: [{ type: "paragraph", content: [file] }] },
      marker,
      "",
    );
    expect(proposal(attachmentOnly)).not.toBeNull();
  });
});

describe("the run selection a returned send is matched against", () => {
  it.each([
    { send: { settings, accountFollowsDefault: true }, followsDefault: true },
    { send: { settings }, followsDefault: false },
  ])(
    "follows the default account: $followsDefault",
    ({ send, followsDefault }) => {
      const expected = pendingLandingRunExpectation(send);
      if (expected === null) throw new Error("the settings were refused");

      expect(expected.selection.followsDefault).toBe(followsDefault);
      expect(expected.matches(expected.selection)).toBe(true);
      expect(
        expected.matches({
          ...expected.selection,
          followsDefault: !followsDefault,
        }),
      ).toBe(false);
    },
  );
});
