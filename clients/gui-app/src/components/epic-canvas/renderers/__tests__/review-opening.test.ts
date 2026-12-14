import { describe, expect, it, vi } from "vitest";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  OpenViewClient,
  type OpenViewEvent,
} from "@traycer-clients/shared/host-transport/open-view-client";
import { prSubscribeDetailServerFrameSchemaV11 } from "@traycer/protocol/host/pr-schemas";
import type { GitSubscribeStatusEventV13 } from "@traycer/protocol/host/git-schemas";
import type {
  OpenViewConfirmation,
  OpenViewRequest,
} from "@traycer/protocol/host/open-view";
import {
  gitOpeningCut,
  prOpeningCut,
} from "@traycer/protocol/host/open-view-review";
import { makeGitFileDiffTile } from "@/lib/git/git-diff-tile";
import { makePrDetailTile } from "@/lib/pr/pr-detail-tile";
import { prepareReviewOpening, ReviewOpening } from "../review-opening-prepare";
import {
  reviewOpeningResource,
  type ReviewTile,
} from "../review-opening-resource";

const binding = { attemptId: "attempt-a", viewId: "view-a" };
const subscriberId = "review-a";
const prNode = makePrDetailTile({
  hostId: "host-a",
  githubHost: "github.com",
  owner: "acme",
  repo: "widgets",
  prNumber: 7,
  name: "Review",
});

function rig(node: ReviewTile) {
  const resource = reviewOpeningResource(node);
  if (!resource) throw new Error("Missing fixture resource");
  const request: OpenViewRequest = {
    epicId: "epic-a",
    hostId: "host-a",
    environmentId: null,
    home: { kind: "local", hostId: "host-a", generation: 1 },
    windowId: "window-a",
    paneId: node.instanceId,
    generation: 1,
    resource,
    preview: null,
  };
  const client = new FakeStreamClient(true);
  const onEvent = vi.fn<(event: OpenViewEvent) => void>();
  const opening = new OpenViewClient({
    client,
    request,
    onEvent,
    onClose: vi.fn(),
  });
  const control = client.sessions[0];
  control.negotiatedSchemaVersion = { major: 1, minor: 0 };
  control.emit(
    {
      kind: "reserved",
      hasBinaryPayload: false,
      binding,
      subscriberId,
      readId: null,
      preview: null,
    },
    null,
  );
  control.emit(
    {
      kind: "granted",
      hasBinaryPayload: false,
      binding,
      sequence: 0,
      remainingMs: 10_000,
      home: request.home,
      environmentId: null,
      canDraft: false,
    },
    null,
  );

  const abort = new AbortController();
  const apply = vi.fn();
  const fail = vi.fn();
  prepareReviewOpening({
    node,
    request,
    binding,
    opening,
    client,
    subscriberId,
    readId: null,
    signal: abort.signal,
    epicId: request.epicId,
    viewTabId: "tab-a",
    tileId: node.id,
    isActive: true,
    apply,
    fail,
    stage: vi.fn(),
  });
  const session = client.sessions[1];
  session.negotiatedSchemaVersion = {
    major: 1,
    minor: node.type === "git-diff" ? 4 : 1,
  };
  return { abort, apply, client, control, fail, onEvent, opening, session };
}

const gitNode = makeGitFileDiffTile({
  hostId: "host-a",
  runningDir: "/repo",
  filePath: "a.ts",
  stage: "unstaged",
  repositoryContext: null,
});

const snapshot = {
  type: "snapshot",
  runningDir: "/repo",
  headSha: "a".repeat(40),
  branch: "main",
  files: [],
  fingerprint: "fingerprint-a",
  nestedFingerprint: "nested-a",
  repoMode: "normal",
  repoState: { kind: "clean" },
  pollStartedAtMs: 1,
  freshNonce: subscriberId,
  submodules: [],
  watcher: { state: "watching", detail: null },
} satisfies GitSubscribeStatusEventV13;

describe("bound review preparation", () => {
  it("waits for this Git subscriber's fresh snapshot and applies the ordered confirmation once", () => {
    const { abort, apply, client, fail, onEvent, opening, session } =
      rig(gitNode);
    const emit = (value: GitSubscribeStatusEventV13) =>
      session.emit(
        { kind: "git.subscribeStatus", hasBinaryPayload: false, value },
        null,
      );
    emit({ ...snapshot, freshNonce: "different-attempt" });
    expect(apply).not.toHaveBeenCalled();
    emit(snapshot);
    expect(apply).not.toHaveBeenCalled();
    const confirmed = {
      kind: "openViewConfirmed",
      hasBinaryPayload: false,
      binding,
      subscriberId,
      readId: null,
      confirmationId: "confirmation-a",
      cut: gitOpeningCut(snapshot),
    } satisfies OpenViewConfirmation;
    session.emit({ ...confirmed, type: "openViewConfirmed" }, null);
    expect(apply).toHaveBeenCalledExactlyOnceWith(
      subscriberId,
      confirmed.cut,
      expect.anything(),
    );
    expect(onEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "confirmed", confirmation: confirmed }),
    );
    expect(opening.canAct()).toBe(false);
    expect(fail).not.toHaveBeenCalled();
    expect(client.subscribesAtVersion).toHaveLength(2);
    abort.abort();
    expect(session.closed).toBe(true);
    session.emit({ ...confirmed, type: "openViewConfirmed" }, null);
    expect(apply).toHaveBeenCalledTimes(1);
    opening.close();
  });

  it("rotates only the changed private patch keys even without status OIDs", () => {
    const { abort, apply, opening, session } = rig(gitNode);
    const files = ["a.ts", "b.ts"].map((path) => ({
      path,
      previousPath: null,
      status: "untracked" as const,
      stage: "untracked" as const,
      isBinary: false,
      insertions: 1,
      deletions: 0,
      sizeBytes: 9,
      stagedOid: null,
      worktreeOid: null,
      gitlink: null,
    }));
    const initial = { ...snapshot, files };
    const emit = (value: GitSubscribeStatusEventV13) =>
      session.emit(
        { kind: "git.subscribeStatus", hasBinaryPayload: false, value },
        null,
      );
    emit(initial);
    session.emit(
      {
        kind: "openViewConfirmed",
        hasBinaryPayload: false,
        binding,
        subscriberId,
        readId: null,
        confirmationId: "confirmation-a",
        cut: gitOpeningCut(initial),
      },
      null,
    );
    const review: unknown = apply.mock.calls[0]?.[2];
    if (!(review instanceof ReviewOpening))
      throw new Error("Missing Git confirmation");
    function versions(data: ReviewOpening) {
      const current = data.store.getState().data;
      if (current?.kind !== "git") throw new Error("Missing Git result");
      return current.pathVersions;
    }
    const previous = versions(review);
    emit({
      ...initial,
      type: "updated",
      freshNonce: null,
      changedPaths: ["a.ts"],
    });
    const next = versions(review);
    expect(next.get("a.ts")).not.toBe(previous.get("a.ts"));
    expect(next.get("b.ts")).toBe(previous.get("b.ts"));
    emit({ ...initial, type: "updated", freshNonce: null, changedPaths: [] });
    expect(versions(review)).toEqual(next);
    abort.abort();
    opening.close();
  });

  it("rejects status from a different checkout", () => {
    const { abort, apply, fail, opening, session } = rig(gitNode);
    session.emit(
      {
        kind: "git.subscribeStatus",
        hasBinaryPayload: false,
        value: { ...snapshot, runningDir: "/another-repo" },
      },
      null,
    );
    expect(fail).toHaveBeenCalledOnce();
    expect(apply).not.toHaveBeenCalled();
    abort.abort();
    opening.close();
  });

  it("opens one pinned PR subscriber and refuses an unverified result", () => {
    const { abort, apply, client, fail, opening, session } = rig(prNode);
    expect(client.subscribesAtVersion[1]).toEqual({
      method: "pr.subscribeDetail",
      schemaVersion: { major: 1, minor: 1 },
      params: {
        epicId: "epic-a",
        githubHost: "github.com",
        owner: "acme",
        repo: "widgets",
        prNumber: 7,
        opening: binding,
      },
    });
    session.emit(
      { kind: "snapshot", hasBinaryPayload: false, title: "cached" },
      null,
    );
    expect(fail).toHaveBeenCalledOnce();
    expect(apply).not.toHaveBeenCalled();
    abort.abort();
    opening.close();
  });
  it("applies the current PR confirmation and allows a read-only refresh after paint", () => {
    const { abort, apply, control, fail, onEvent, opening, session } =
      rig(prNode);
    const empty = { observedAt: 100, isTruncated: false };
    const baseOid = "a".repeat(40);
    const frame = prSubscribeDetailServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      baseOid,
      sourceStatus: "ok",
      notice: null,
      liveness: "live",
      core: {
        observedAt: 100,
        githubHost: "github.com",
        base: { owner: "acme", repo: "widgets", prNumber: 7 },
        prUrl: null,
        state: "open",
        isDraft: false,
        title: "Fresh",
        body: "Current review",
        author: null,
        baseRefName: "main",
        headRefName: "feature",
        headRefOid: "b".repeat(40),
        additions: 1,
        deletions: 0,
        checksRollup: null,
        reviewDecision: null,
        reviewRequests: [],
        commentCount: 0,
        updatedAt: 100,
        mergedAt: null,
        repoIdentifier: { owner: "acme", repo: "widgets" },
        repoRole: "superproject",
        linkGroupKey: null,
        owners: [],
      },
      checks: { ...empty, contexts: [] },
      activity: { ...empty, items: [] },
      reviewThreads: { ...empty, threads: [] },
      files: { ...empty, files: [], totalCount: 0 },
      commits: { ...empty, commits: [], totalCount: 0 },
    });
    if (frame.kind === "error") throw new Error("Expected a PR snapshot");
    session.emit(frame, null);
    expect(apply).not.toHaveBeenCalled();
    const confirmation: OpenViewConfirmation = {
      kind: "openViewConfirmed",
      hasBinaryPayload: false,
      binding,
      subscriberId,
      readId: null,
      confirmationId: "confirmation-pr",
      cut: prOpeningCut(frame, baseOid),
    };
    session.emit(confirmation, null);
    expect(onEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "confirmed", confirmation }),
    );
    const installed: unknown = apply.mock.calls[0]?.[2];
    if (!(installed instanceof ReviewOpening))
      throw new Error("PR confirmation was not applied");
    const result = installed.store.getState().data;
    if (result?.kind !== "pr") throw new Error("PR detail was not installed");
    expect(result.subscription.data?.core.body).toBe("Current review");
    result.subscription.sendRefresh();
    expect(session.framesOfKind("refresh")).toHaveLength(0);

    const accepted = onEvent.mock.lastCall?.[0];
    if (accepted?.kind !== "confirmed")
      throw new Error("Missing shared confirmation");
    opening.painted(accepted.confirmation);
    control.emit(
      {
        kind: "ready",
        hasBinaryPayload: false,
        binding,
        confirmationId: confirmation.confirmationId,
        canWrite: false,
      },
      null,
    );
    expect(opening.canAct()).toBe(false);
    result.subscription.sendRefresh();
    expect(session.framesOfKind("refresh")).toHaveLength(1);
    expect(fail).not.toHaveBeenCalled();
    abort.abort();
    opening.close();
  });
});
