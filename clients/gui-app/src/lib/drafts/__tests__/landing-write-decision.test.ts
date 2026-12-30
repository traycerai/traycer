import { expect, it } from "vitest";
import {
  emptyLandingDraftWorkspaceSnapshot,
  freshLandingMirrorState,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import { landingAuthoredDigest } from "../landing-authored-digest";
import { landingSaveDigest } from "../landing-save-evidence";
import {
  decideLandingWrite,
  type LandingWriteFacts,
} from "../landing-write-decision";
import { landingDocument, OWNER_HOST_ID } from "./draft-listing-test-support";

const base = landingDocument("draft", 1, "base");
const other = landingDocument("draft", 2, "peer");
const same = landingDocument("draft", 2, "base");
const proof = {
  scope: "verified",
  revision: 1,
  digest: landingAuthoredDigest(base),
  storeId: "original",
};
const local: LandingDraftTab = {
  ...freshLandingMirrorState(),
  id: base.draftId,
  content: base.portable.content,
  selection: null,
  settings: null,
  workspace: emptyLandingDraftWorkspaceSnapshot(),
  lastTouchedAt: 1,
  closed: true,
  hostRevision: 1,
  generation: 2,
  mirrorBase: proof,
  adoption: base.adoption,
  ownerHostId: OWNER_HOST_ID,
};
const facts: LandingWriteFacts = {
  phase: "prepare",
  local,
  proof,
  write: base,
  hostId: OWNER_HOST_ID,
  storeId: "original",
  held: "row",
  checked: true,
  incoming: other,
};
const attempt = {
  ...proof,
  revision: 2,
  outstandingDigest: landingSaveDigest(same),
};

const flags = [true, false];
it.each(
  flags.flatMap((authored) =>
    flags.flatMap((outstanding) =>
      flags.flatMap((protectedSend) =>
        flags.map((equal) => ({ authored, outstanding, protectedSend, equal })),
      ),
    ),
  ),
)(
  "rechecks authored=$authored unanswered=$outstanding refused=$protectedSend equal=$equal after reads",
  ({ authored, outstanding, protectedSend, equal }) => {
    const current = {
      ...local,
      localContentGeneration: authored ? 2 : undefined,
      mirrorOutstanding: outstanding ? attempt : undefined,
      keepSubmittedContent: protectedSend ? (true as const) : undefined,
    };
    const incoming = equal ? same : other;
    const expected =
      protectedSend || (!equal && (authored || outstanding))
        ? { kind: "separate" }
        : { kind: "take", publishView: true };
    expect(
      decideLandingWrite({
        ...facts,
        phase: "refused",
        local: current,
        incoming,
      }),
    ).toEqual(expected);
    expect(
      decideLandingWrite({ phase: "install", local: current, incoming }),
    ).toEqual(expected);
  },
);

it.each([true, false])(
  "prepares work after a newer deletion (authored=%s)",
  (authored) => {
    const decision = decideLandingWrite({
      ...facts,
      held: "tombstone",
      incoming: undefined,
      local: { ...local, localContentGeneration: authored ? 2 : 0 },
    });
    expect(decision.kind).toBe(authored ? "separate" : "take");
  },
);

const bindings = [
  ["original", "original", true, other, "save"],
  ["original", "replacement", true, other, "separate"],
  ["original", null, true, other, "hold"],
  ["", null, false, other, "hold"],
  ["", "replacement", true, base, "save"],
  ["", "replacement", true, same, "take"],
  ["", "replacement", true, other, "separate"],
  ["", "replacement", true, { ...other, revision: 1 }, "separate"],
  ["original", "original", false, other, "separate"],
] as const;
it.each(
  bindings.map(([from, storeId, checked, incoming, expected]) => ({
    from,
    storeId,
    checked,
    incoming,
    expected,
  })),
)(
  "binds an edit from store $from to $storeId (checked=$checked, incoming=$incoming.revision, result=$expected)",
  ({ from, storeId, checked, incoming, expected }) => {
    const installed = { ...proof, storeId: from };
    const result = decideLandingWrite({
      ...facts,
      proof: installed,
      local: { ...local, mirrorBase: installed, localContentGeneration: 2 },
      storeId,
      checked,
      incoming,
    });
    expect(result.kind).toBe(expected);
    if (result.kind === "save") expect(result.revision).toBe(1);
  },
);

it.each([
  [same, "confirmed"],
  [{ ...same, revision: 3 }, "take"],
  [other, "separate"],
  [base, "save"],
  [undefined, "separate"],
] as const)(
  "uses the complete write and immediate successor for an unanswered save (%j)",
  (incoming, expected) => {
    const waiting = {
      ...facts,
      local: { ...local, mirrorOutstanding: attempt },
      proof: attempt,
      incoming,
    };
    expect(decideLandingWrite(waiting)).toEqual({ kind: "read" });
    expect(decideLandingWrite({ ...waiting, phase: "reply" }).kind).toBe(
      expected,
    );
  },
);

it("leaves a clean row alone and holds a submitting editor through deletion", () => {
  const clean = { ...local, syncedGeneration: 2 };
  expect(decideLandingWrite({ ...facts, local: clean })).toEqual({
    kind: "none",
  });
  expect(
    decideLandingWrite({ phase: "delete", local: clean, submitting: true }),
  ).toEqual({ kind: "hold" });
  expect(
    decideLandingWrite({
      phase: "delete",
      local: { ...clean, keepSubmittedContent: true },
      submitting: false,
    }),
  ).toEqual({ kind: "separate" });
});

it.each([
  "old proof",
  "different store",
  "unchecked",
  "replacement",
  "unknown workspace",
  "changed attachments",
  "different mode",
  "outstanding",
  "protected",
  "only close",
])("advances an edit only over a proven change of view (%s)", (mode) => {
  const installed = mode === "old proof" ? proof : { ...proof, closed: false };
  const incoming = { ...same, portable: { ...same.portable, closed: true } };
  if (mode === "replacement") incoming.supersedes = "ancestor";
  if (mode === "unknown workspace")
    Reflect.deleteProperty(incoming, "workspace");
  if (mode === "changed attachments")
    incoming.portable.blobHashes = ["b".repeat(64)];
  if (mode === "different mode") incoming.portable.composerMode = "terminal";
  const result = decideLandingWrite({
    ...facts,
    phase: "refused",
    checked: mode !== "unchecked",
    storeId: mode === "different store" ? "another" : proof.storeId,
    proof: installed,
    local: {
      ...local,
      closed: false,
      content: other.portable.content,
      mirrorBase: installed,
      localContentGeneration: 2,
      mirrorOutstanding: mode === "outstanding" ? attempt : undefined,
      keepSubmittedContent: mode === "protected" ? true : undefined,
    },
    incoming,
  });
  expect(result.kind).toBe(mode === "only close" ? "rebase" : "separate");
});
