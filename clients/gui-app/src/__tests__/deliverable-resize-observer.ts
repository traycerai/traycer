interface DeliveredSize {
  readonly width: number;
  readonly height: number;
}

function sizeOf(target: Element): DeliveredSize {
  const { width, height } = target.getBoundingClientRect();
  return { width, height };
}

function resizeEntry(
  target: Element,
  { width, height }: DeliveredSize,
): ResizeObserverEntry {
  const size: ResizeObserverSize = { inlineSize: width, blockSize: height };
  return {
    target,
    contentRect: {
      x: 0,
      y: 0,
      width,
      height,
      top: 0,
      left: 0,
      right: width,
      bottom: height,
      toJSON: () => ({}),
    },
    borderBoxSize: [size],
    contentBoxSize: [size],
    devicePixelContentBoxSize: [size],
  };
}

/**
 * A ResizeObserver the test delivers entries through, as the browser does: an
 * element is delivered when it is newly observed, or when its size (its
 * stubbed `getBoundingClientRect`) differs from what this observer last
 * delivered for it.
 */
export class DeliverableResizeObserver implements ResizeObserver {
  static readonly instances = new Set<DeliverableResizeObserver>();
  /** Each observed element with the size last delivered for it; `null` until
   *  the first delivery. */
  private readonly delivered = new Map<Element, DeliveredSize | null>();

  constructor(readonly callback: ResizeObserverCallback) {
    DeliverableResizeObserver.instances.add(this);
  }

  observe(target: Element): void {
    if (!this.delivered.has(target)) this.delivered.set(target, null);
  }

  unobserve(target: Element): void {
    this.delivered.delete(target);
  }

  disconnect(): void {
    this.delivered.clear();
    DeliverableResizeObserver.instances.delete(this);
  }

  /** The browser's delivery: each observed element that is new or resized. */
  static deliver(): void {
    for (const observer of [...DeliverableResizeObserver.instances]) {
      const entries: ResizeObserverEntry[] = [];
      for (const [target, last] of [...observer.delivered]) {
        const size = sizeOf(target);
        if (
          last !== null &&
          last.width === size.width &&
          last.height === size.height
        ) {
          continue;
        }
        observer.delivered.set(target, size);
        entries.push(resizeEntry(target, size));
      }
      if (entries.length > 0) observer.callback(entries, observer);
    }
  }
}
