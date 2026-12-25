/**
 * `BroadcastChannel` for tests: delivers to every other open channel of the
 * name, as between windows, and at once, so no test waits for a delivery.
 */
export class FakeBroadcastChannel extends EventTarget {
  /** How much later a message arrives than it was posted. */
  static delayMs = 0;
  private static readonly open = new Set<FakeBroadcastChannel>();

  static reset(): void {
    FakeBroadcastChannel.open.clear();
    FakeBroadcastChannel.delayMs = 0;
  }

  constructor(readonly name: string) {
    super();
    FakeBroadcastChannel.open.add(this);
  }

  postMessage(data: unknown): void {
    for (const other of FakeBroadcastChannel.open) {
      if (other === this || other.name !== this.name) continue;
      const copy: unknown = structuredClone(data);
      const deliver = (): void => {
        other.dispatchEvent(new MessageEvent("message", { data: copy }));
      };
      if (FakeBroadcastChannel.delayMs === 0) deliver();
      else setTimeout(deliver, FakeBroadcastChannel.delayMs);
    }
  }

  close(): void {
    FakeBroadcastChannel.open.delete(this);
  }
}
