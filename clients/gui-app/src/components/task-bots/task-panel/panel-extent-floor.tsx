import { Component, type ReactNode } from "react";
import type { PanelExtentLabel } from "./use-panel-inline-extent";
import { count, elapsed, startMeasure } from "./panel-scroll-probe";

interface PanelExtentFloorProps {
  readonly pending: boolean;
  readonly typographyPending: boolean;
  readonly typographyVersion: number;
  readonly labels: readonly PanelExtentLabel[];
  readonly reportAvailable: boolean;
  readonly range: string;
  readonly mountedKeys: ReadonlySet<string>;
  readonly localKeys: ReadonlySet<string> | null;
  readonly measuredKeys: ReadonlySet<string>;
  readonly children: ReactNode;
}

/** Hold the last actual overflow before React replaces an extent witness. */
export class PanelExtentFloor extends Component<PanelExtentFloorProps> {
  private floor: HTMLDivElement | null = null;
  private observer: ResizeObserver | null = null;
  private lastWidth = 0;
  private lastClientWidth = 0;
  private awaitingWitnesses = true;

  private readonly bindFloor = (element: HTMLDivElement | null): void => {
    this.floor = element;
  };

  private capture(): void {
    const started = startMeasure();
    count(20, 1);
    try {
      const scroller = this.floor?.parentElement?.parentElement;
      if (
        scroller === null ||
        scroller === undefined ||
        scroller.clientWidth === 0
      )
        return;
      this.lastWidth = scroller.scrollWidth;
      this.lastClientWidth = scroller.clientWidth;
    } finally {
      elapsed(21, started);
    }
  }

  private arm(width: number): void {
    if (this.floor === null) return;
    this.floor.style.height = "1px";
    // ScrollContent uses px-2; the token keeps the floor at its padding edge.
    this.floor.style.insetInlineStart = "calc(var(--spacing) * -2)";
    this.floor.style.width = `${width}px`;
  }

  private retainGrowth(): void {
    const started = startMeasure();
    count(20, 1);
    try {
      const scroller = this.floor?.parentElement?.parentElement;
      if (
        scroller === null ||
        scroller === undefined ||
        scroller.clientWidth === 0
      )
        return;
      const width = scroller.scrollWidth;
      if (width > scroller.clientWidth && width > this.lastWidth) {
        this.lastWidth = width;
        this.lastClientWidth = scroller.clientWidth;
        this.arm(width);
      }
    } finally {
      elapsed(21, started);
    }
  }

  private witnessesMounted(): boolean {
    for (const key of this.props.localKeys ?? [])
      if (!this.props.mountedKeys.has(key)) return false;
    for (const key of this.props.measuredKeys)
      if (!this.props.mountedKeys.has(key)) return false;
    return true;
  }

  private settle(): void {
    if (!this.witnessesMounted()) {
      this.awaitingWitnesses = true;
      return;
    }
    if (this.floor !== null) {
      this.floor.style.width = "0";
      this.floor.style.height = "0";
    }
    this.capture();
    this.awaitingWitnesses = false;
  }

  componentDidMount(): void {
    const scroller = this.floor?.parentElement?.parentElement;
    if (scroller === null || scroller === undefined) return;
    if (this.props.pending) this.retainGrowth();
    else this.settle();
    if (typeof ResizeObserver === "undefined") return;
    this.observer = new ResizeObserver(() => {
      if (
        !this.props.pending &&
        !this.awaitingWitnesses &&
        this.witnessesMounted()
      )
        this.capture();
    });
    this.observer.observe(scroller, { box: "border-box" });
  }

  getSnapshotBeforeUpdate(previous: PanelExtentFloorProps): null {
    if (!this.props.pending || previous.pending) return null;
    if (!this.props.typographyPending && !this.awaitingWitnesses)
      this.capture();
    if (this.lastWidth > this.lastClientWidth) this.arm(this.lastWidth);
    else {
      this.lastWidth = 0;
      this.lastClientWidth = 0;
    }
    return null;
  }

  componentDidUpdate(previous: PanelExtentFloorProps): void {
    if (this.props.pending) {
      this.awaitingWitnesses = true;
      if (
        !previous.pending ||
        previous.localKeys !== this.props.localKeys ||
        previous.measuredKeys !== this.props.measuredKeys ||
        previous.labels !== this.props.labels ||
        previous.typographyVersion !== this.props.typographyVersion ||
        previous.reportAvailable !== this.props.reportAvailable ||
        previous.range !== this.props.range
      )
        this.retainGrowth();
      return;
    }
    if (!this.witnessesMounted()) {
      this.awaitingWitnesses = true;
      return;
    }
    if (
      this.awaitingWitnesses ||
      previous.pending ||
      previous.localKeys !== this.props.localKeys ||
      previous.measuredKeys !== this.props.measuredKeys ||
      previous.reportAvailable !== this.props.reportAvailable
    )
      this.settle();
  }

  componentWillUnmount(): void {
    this.observer?.disconnect();
  }

  render(): ReactNode {
    return (
      <>
        <div
          ref={this.bindFloor}
          aria-hidden
          className="pointer-events-none invisible absolute start-0 top-0 h-0 w-0"
        />
        {this.props.children}
      </>
    );
  }
}
