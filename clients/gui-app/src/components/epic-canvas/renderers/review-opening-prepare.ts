import { createStore } from "zustand";
import { shallow } from "zustand/shallow";
import type {
  IStreamSession,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  openViewConfirmationSchema,
  type OpenViewCut,
} from "@traycer/protocol/host/open-view";
import {
  gitOpeningCut,
  gitOpeningTarget,
  isReviewOid,
  prOpeningCut,
  prOpeningTarget,
} from "@traycer/protocol/host/open-view-review";
import { gitSubscribeStatusEventSchemaV13 } from "@traycer/protocol/host/git-schemas";
import { prSubscribeDetailServerFrameSchemaV11 } from "@traycer/protocol/host/pr-schemas";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { GitListChangedFilesSubscriptionResult } from "@/hooks/git/use-git-list-changed-files-subscription";
import type { PrDetailSubscriptionResult } from "@/hooks/pr/use-pr-detail-subscription";
import type { PanePreparation } from "@/components/epic-canvas/opening/selected-pane";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  reviewOpeningResource,
  type ReviewTile,
} from "./review-opening-resource";

type ReviewData =
  | {
      readonly kind: "git";
      readonly pathVersions: ReadonlyMap<string, number>;
      readonly subscription: GitListChangedFilesSubscriptionResult;
    }
  | {
      readonly kind: "pr";
      readonly subscription: PrDetailSubscriptionResult;
      readonly baseOid: string;
    };

export class ReviewOpening {
  readonly store = createStore<{ data: ReviewData | null }>(() => ({
    data: null,
  }));
}

export function prepareReviewOpening(props: PanePreparation<ReviewTile>): void {
  const {
    binding,
    client,
    opening,
    signal,
    subscriberId,
    request,
    node,
    fail,
  } = props;
  if (signal.aborted) return;
  if (
    !client.subscribeAtVersion ||
    props.readId !== null ||
    request.preview !== null ||
    request.hostId !== node.hostId ||
    request.epicId !== props.epicId ||
    !shallow(reviewOpeningResource(node), request.resource)
  )
    return fail();

  const git = gitOpeningTarget(request.resource);
  const pr = prOpeningTarget(request.resource);
  const minor = git ? 4 : 1;
  let session: IStreamSession;
  if (git) {
    session = client.subscribeAtVersion(
      "git.subscribeStatus",
      { major: 1, minor },
      {
        hostId: node.hostId,
        runningDir: git.runningDir,
        ignoreWhitespace:
          useSettingsStore.getState().diffViewerPreferences.ignoreWhitespace,
        freshNonce: subscriberId,
        opening: binding,
      },
    );
  } else if (pr) {
    session = client.subscribeAtVersion(
      "pr.subscribeDetail",
      { major: 1, minor },
      {
        ...pr,
        epicId: props.epicId,
        opening: binding,
      },
    );
  } else {
    return fail();
  }

  const installed = new ReviewOpening();
  let cut: OpenViewCut | null = null;
  let confirmed = false;
  let statusSequence = 0;
  const permits = () => !signal.aborted && opening.permits();
  const canRefresh = () => confirmed && !signal.aborted && opening.hasPainted();
  const refresh = () => {
    if (canRefresh())
      session.sendClientFrame(
        guardHostDispatch(
          { kind: "refresh", hasBinaryPayload: false },
          canRefresh,
        ),
        null,
      );
  };
  let settleRefresh: (() => void) | null = null;
  let refreshTimeout: number | undefined;
  const finishRefresh = () => {
    clearTimeout(refreshTimeout);
    settleRefresh?.();
    settleRefresh = null;
  };
  const refreshGit = (ignoreWhitespace: boolean) => {
    if (!canRefresh()) return Promise.resolve();
    finishRefresh();
    return new Promise<void>((resolve) => {
      settleRefresh = resolve;
      refreshTimeout = window.setTimeout(finishRefresh, 10_000);
      session.sendClientFrame(
        guardHostDispatch(
          {
            kind: "refresh",
            type: "refresh",
            hasBinaryPayload: false,
            ignoreWhitespace,
          },
          canRefresh,
        ),
        null,
      );
    });
  };
  signal.addEventListener(
    "abort",
    () => {
      finishRefresh();
      session.close();
    },
    { once: true },
  );
  session.onStatusChange((status, reason) => {
    if (signal.aborted) return;
    if (status === "closed") {
      opening.disconnected(
        reason,
        git ? "git.subscribeStatus" : "pr.subscribeDetail",
      );
    } else if (status === "reconnecting") {
      fail();
    }
  });
  const confirm = (envelope: StreamFrameEnvelope) => {
    const parsed = openViewConfirmationSchema.strip().safeParse(envelope);
    if (
      !parsed.success ||
      confirmed ||
      !cut ||
      !shallow(parsed.data.cut, cut) ||
      parsed.data.binding.attemptId !== binding.attemptId ||
      parsed.data.binding.viewId !== binding.viewId ||
      parsed.data.subscriberId !== subscriberId ||
      parsed.data.readId !== null
    )
      return fail();
    const installedCut = cut;
    opening.confirmApplied(parsed.data, () => {
      confirmed = true;
      props.apply(subscriberId, installedCut, installed);
    });
  };
  session.onServerFrame((envelope, bytes) => {
    if (!permits()) return;
    const version = session.getNegotiatedSchemaVersion();
    if (bytes !== null || version?.major !== 1 || version.minor !== minor)
      return fail();
    if (envelope.kind === "openViewConfirmed") return confirm(envelope);
    const next = git
      ? decodeGitOpening(envelope, {
          runningDir: git.runningDir,
          subscriberId,
          first: cut === null,
          previous: installed.store.getState().data,
          sequence: ++statusSequence,
          refresh: refreshGit,
        })
      : pr && decodePrOpening(envelope, pr, refresh);
    if (!next) return fail();
    if (next === "awaiting-fresh") return;
    if (next.kind === "snapshot") finishRefresh();
    cut = next.cut;
    installed.store.setState({ data: next.data });
  });
}

type ReviewFrame = {
  readonly cut: OpenViewCut;
  readonly data: ReviewData;
  readonly kind: "snapshot" | "update";
};

// Rotate a path's private query and edit identity synchronously with the
// status frame. Invalidating a retained entry alone lets an older in-flight
// answer win, particularly for untracked rows where both OIDs stay null.
function gitPathVersions(
  files: readonly { readonly path: string }[],
  changedPaths: readonly string[] | null,
  args: { readonly previous: ReviewData | null; readonly sequence: number },
) {
  const prior =
    args.previous?.kind === "git" ? args.previous.pathVersions : null;
  const changed = changedPaths && new Set(changedPaths);
  const versions = new Map<string, number>();
  for (const { path } of files) {
    const previous =
      changed && !changed.has(path) ? prior?.get(path) : undefined;
    versions.set(path, previous ?? args.sequence);
  }
  return versions;
}

function decodeGitOpening(
  envelope: StreamFrameEnvelope,
  args: {
    readonly runningDir: string;
    readonly subscriberId: string;
    readonly first: boolean;
    readonly previous: ReviewData | null;
    readonly sequence: number;
    readonly refresh: (ignoreWhitespace: boolean) => Promise<void>;
  },
): ReviewFrame | "awaiting-fresh" | null {
  const { runningDir, subscriberId, first, refresh } = args;
  if (envelope.kind !== "git.subscribeStatus") return null;
  const parsed = gitSubscribeStatusEventSchemaV13.safeParse(envelope.value);
  if (
    !parsed.success ||
    parsed.data.type === "error" ||
    parsed.data.runningDir !== runningDir
  )
    return null;
  const event = parsed.data;
  const fresh = event.type === "snapshot" && event.freshNonce === subscriberId;
  if (first && !fresh) return "awaiting-fresh";
  const {
    headSha,
    branch,
    fingerprint,
    repoMode,
    repoState,
    pollStartedAtMs,
    watcher,
    files,
  } = event;
  return {
    cut: gitOpeningCut(event),
    kind: fresh ? "snapshot" : "update",
    data: {
      kind: "git",
      pathVersions: gitPathVersions(
        files,
        event.type === "updated" ? event.changedPaths : null,
        args,
      ),
      subscription: {
        data: {
          runningDir,
          headSha,
          branch,
          fingerprint,
          repoMode,
          repoState,
          files,
        },
        error: null,
        isPending: false,
        repoState,
        repoMode,
        pollStartedAtMs,
        watcherStatus: watcher,
        refresh,
      },
    },
  };
}

function decodePrOpening(
  envelope: StreamFrameEnvelope,
  pr: {
    readonly githubHost: string;
    readonly owner: string;
    readonly repo: string;
    readonly prNumber: number;
  },
  sendRefresh: () => void,
): ReviewFrame | null {
  const parsed = prSubscribeDetailServerFrameSchemaV11.safeParse(envelope);
  if (!parsed.success || parsed.data.kind === "error") return null;
  const {
    baseOid,
    core,
    sourceStatus,
    notice,
    liveness,
    checks,
    activity,
    reviewThreads,
    files,
    commits,
  } = parsed.data;
  if (
    !baseOid ||
    !isReviewOid(core.headRefOid) ||
    core.observedAt === null ||
    core.githubHost !== pr.githubHost ||
    core.base.prNumber !== pr.prNumber ||
    core.base.owner !== pr.owner ||
    core.base.repo !== pr.repo
  )
    return null;
  return {
    cut: prOpeningCut(parsed.data, baseOid),
    kind: "update",
    data: {
      kind: "pr",
      baseOid,
      subscription: {
        data: {
          core,
          sourceStatus,
          notice,
          liveness,
          checks,
          activity,
          reviewThreads,
          files,
          commits,
        },
        error: null,
        isPending: false,
        methodSupported: true,
        computerNeeded: false,
        sendRefresh,
      },
    },
  };
}
