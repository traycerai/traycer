import type { JsonContent } from "@traycer/protocol/common/registry";
import { collectImageAtoms } from "./image-atoms";

/** Bracket just the synchronous document change belonging to this picture. */
export type ApplyImage = (insert: () => boolean) => boolean;
export type ImageJob = (
  signal: AbortSignal,
  apply: ApplyImage,
) => Promise<void>;

type Current = () => boolean;
const REMOVED = Symbol("picture removed");

/**
 * A send waiting for pictures still belongs to the draft at the press.
 * Advance its revision only across our own insertion or hash rewrite. An
 * intervening edit (even edit + undo), a new paste, or any missing picture
 * invalidates it. The composer alone owns the press and decides when to send.
 */
export class ComposerImageJobs {
  private readonly nodes = new Map<string, AbortController>();
  private count = 0;
  private revision = 0;
  private failed = false;
  private guard: { current: Current; capture: () => Current } | null = null;

  get pending(): boolean {
    return this.count > 0;
  }

  trackNode(id: string, controller: AbortController): () => void {
    this.nodes.set(id, controller);
    return () => {
      if (this.nodes.get(id) === controller) this.nodes.delete(id);
    };
  }

  cancelRemoved(content: JsonContent): void {
    if (this.nodes.size === 0) return;
    const present = new Set(collectImageAtoms(content).map((atom) => atom.id));
    for (const [id, controller] of this.nodes) {
      if (present.has(id)) continue;
      // Cancel the old press now. A new press after removal belongs to the
      // remaining document, even if another picture is still preparing.
      this.revision++;
      this.nodes.delete(id);
      controller.abort(REMOVED);
    }
  }

  captureDraft(capture: () => Current): Current {
    const revision = this.revision;
    const guard = { current: capture(), capture };
    if (this.pending) this.guard = guard;
    return () => revision === this.revision && !this.pending && guard.current();
  }

  async run(signal: AbortSignal, job: ImageJob): Promise<void> {
    this.revision++;
    this.guard = null;
    if (!this.pending) this.failed = false;
    this.count++;
    const result = { placed: false };
    const apply: ApplyImage = (insert) => {
      const guard = this.guard;
      const current = guard?.current();
      result.placed = insert();
      if (guard && current && result.placed) guard.current = guard.capture();
      return result.placed;
    };
    try {
      await job(signal, apply);
    } finally {
      if ((!result.placed || signal.aborted) && signal.reason !== REMOVED)
        this.failed = true;
      this.count--;
      if (!this.pending) {
        if (this.failed) this.revision++;
        this.guard = null;
      }
    }
  }
}
