import type {
  EpicStateSnapshotFrame,
  EpicStateDeltaFrame,
} from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type { EpicCommentThreadRecord } from "@traycer/protocol/host/epic/state-subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";

export type Artifact = EpicStateSnapshotFrame["artifactRecords"][number];
export interface Records {
  epoch: string;
  artifacts: Artifact[];
  threads: EpicCommentThreadRecord[];
  synced: boolean;
}

function threadKey(row: { artifactId: string; threadId: string }) {
  return JSON.stringify([row.artifactId, row.threadId]);
}

// A tombstone wins even if a late upsert has a higher revision. A replacement
// snapshot creates a new index, including new tombstone sets.
export class RecordIndex {
  private artifacts = new Map<string, Artifact>();
  private threads = new Map<string, EpicCommentThreadRecord>();
  private deleted = new Set<string>();
  private removed = new Set<string>();
  readonly epoch: string;
  synced: boolean;

  constructor(
    frame: Pick<
      EpicStateSnapshotFrame,
      | "authorityEpoch"
      | "deletedArtifacts"
      | "commentThreads"
      | "reconciledWithCloud"
    > & { artifactRecords: readonly Artifact[] },
  ) {
    this.epoch = frame.authorityEpoch;
    this.synced = frame.reconciledWithCloud;
    for (const item of frame.deletedArtifacts) this.deleted.add(item.id);
    for (const item of frame.artifactRecords)
      if (!this.deleted.has(item.id)) this.artifacts.set(item.id, item);
    for (const thread of frame.commentThreads)
      this.threads.set(threadKey(thread), thread);
  }

  apply(
    frame: Pick<
      EpicStateDeltaFrame,
      | "authorityEpoch"
      | "artifactTombstones"
      | "commentThreadRemovals"
      | "commentThreadUpserts"
    > & { artifactUpserts: readonly Artifact[] },
  ) {
    if (frame.authorityEpoch !== this.epoch) return false;
    for (const { id } of frame.artifactTombstones) {
      this.deleted.add(id);
      this.artifacts.delete(id);
    }
    for (const item of frame.artifactUpserts) {
      if (
        !this.deleted.has(item.id) &&
        (this.artifacts.get(item.id)?.revision ?? -1) < item.revision
      )
        this.artifacts.set(item.id, item);
    }
    for (const thread of frame.commentThreadRemovals) {
      const id = threadKey(thread);
      this.removed.add(id);
      this.threads.delete(id);
    }
    for (const thread of frame.commentThreadUpserts) {
      const id = threadKey(thread);
      if (
        !this.removed.has(id) &&
        (this.threads.get(id)?.revision ?? -1) < thread.revision
      )
        this.threads.set(id, thread);
    }
    return true;
  }

  view(): Records {
    return {
      epoch: this.epoch,
      artifacts: [...this.artifacts.values()],
      threads: [...this.threads.values()].filter((t) =>
        this.artifacts.has(t.artifactId),
      ),
      synced: this.synced,
    };
  }
}

export function commentText(node: JsonContent): string {
  if (node.type === "hardBreak") return "\n";
  if (node.type === "mention" && typeof node.attrs?.label === "string")
    return "@" + node.attrs.label;
  if (node.type === "image")
    return typeof node.attrs?.alt === "string" ? node.attrs.alt : "Image";
  return (
    node.text ??
    node.content?.map(commentText).join(node.type === "doc" ? "\n" : "") ??
    ""
  );
}

export function sampleRecords(title: string): Records {
  const now = Date.now();
  const common = {
    createdAt: now,
    updatedAt: now,
    revision: 1,
    createdManually: false,
    layout: "folder",
  } as const;
  return {
    epoch: "sample",
    synced: true,
    artifacts: [
      {
        ...common,
        id: "plan",
        folderName: "plan",
        title,
        kind: "spec",
        parentId: null,
      },
      {
        ...common,
        id: "test",
        folderName: "test",
        title: "Small screen checks",
        kind: "ticket",
        status: 1,
        assignee: "",
        parentId: "plan",
      },
    ],
    threads: [
      {
        artifactId: "plan",
        threadId: "address",
        resolved: false,
        revision: 1,
        createdAt: now,
        data: { createdByUserId: "sam", quotedText: "Use a saved address" },
        comments: [
          {
            author: { userId: "sam", fallbackHandle: "Sam" },
            commentId: "first",
            createdAt: now,
            updatedAt: null,
            content: {
              type: "text",
              text: "Does the apartment number stay visible?",
            },
          },
          {
            author: { userId: "you", fallbackHandle: "You" },
            commentId: "second",
            createdAt: now,
            updatedAt: null,
            content: {
              type: "text",
              text: "Yes, it wraps onto the next line.",
            },
          },
        ],
      },
    ],
  };
}
