// A transcript mounts rows beyond the viewport. Each tiny gallery button can
// otherwise put a full photo ahead of the ones the reader can already see.
const queues = new WeakMap<Element, ThumbnailQueue>();

class ThumbnailQueue {
  private readonly pending = new Map<Element, () => void>();
  private active = 0;
  private frame: number | null = null;
  private readonly observer = new IntersectionObserver(() => this.pump());

  constructor(private readonly transcript: Element) {}

  add(button: Element, acquire: () => void): () => void {
    this.pending.set(button, acquire);
    this.observer.observe(button);
    // A mounted button needs an initial layout pass even if the observer
    // never reports a crossing. Measure the whole batch on one frame.
    this.schedulePump();
    let finished = false;
    return () => {
      if (finished) return;
      finished = true;
      if (this.pending.delete(button)) this.observer.unobserve(button);
      else this.active -= 1;
      // Let a batch of unmounts finish before starting another read.
      if (this.active === 0 && this.pending.size > 0) this.schedulePump();
    };
  }

  private schedulePump(): void {
    if (this.frame !== null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.pump();
    });
  }

  private start(button: Element, acquire: () => void): void {
    this.pending.delete(button);
    this.observer.unobserve(button);
    this.active += 1;
    acquire();
  }

  private pump(): void {
    if (this.pending.size === 0) return;
    // Read current distances together. The observer reports crossings, but
    // neighbours can swap order without crossing the viewport (e.g. Find).
    const view = this.transcript.getBoundingClientRect();
    let nearest: { button: Element; acquire: () => void } | null = null;
    let distance = view.height;
    for (const [button, acquire] of this.pending) {
      const rect = button.getBoundingClientRect();
      const gap = Math.max(rect.top - view.bottom, view.top - rect.bottom);
      if (rect.width === 0 || gap <= 0) this.start(button, acquire);
      else if (gap < distance) {
        nearest = { button, acquire };
        distance = gap;
      }
    }
    if (this.active === 0 && nearest !== null)
      this.start(nearest.button, nearest.acquire);
  }
}

/** Defer only the first lease. Expansion and retries must never wait behind a thumbnail. */
export function queueChatThumbnail(
  button: Element,
  acquire: () => void,
): (() => void) | undefined {
  const transcript = button.closest("[data-chat-transcript]");
  if (
    !transcript ||
    typeof IntersectionObserver === "undefined" ||
    button.getBoundingClientRect().width === 0
  ) {
    acquire();
    return undefined;
  }
  let queue = queues.get(transcript);
  if (!queue) {
    queue = new ThumbnailQueue(transcript);
    queues.set(transcript, queue);
  }
  return queue.add(button, acquire);
}
