import type {
  BrowserViewGuestBounds,
  BrowserViewGuestDispatchLayout,
} from "@traycer-clients/shared/platform/browser-view";
import { recordValue, stringValue } from "../guards";
import type {
  PointerFrameSession,
  PointerFramesPort,
} from "./browser-pointer-frames";

export type DesktopTouchEventType =
  | "touchStart"
  | "touchMove"
  | "touchEnd"
  | "touchCancel";

export interface DesktopTouchPoint {
  readonly x: number;
  readonly y: number;
  readonly id: number;
}

export interface DesktopTouchInput {
  readonly type: DesktopTouchEventType;
  /**
   * Points in the guest's visual-viewport CSS space (`px = (normX * W) / scale`),
   * matching `BrowserInputDispatcher.toDispatch`.
   */
  readonly touchPoints: readonly DesktopTouchPoint[];
}

export type DesktopTouchRecipient =
  | { readonly kind: "top" }
  | { readonly kind: "oopif"; readonly session: PointerFrameSession };

export interface DesktopTouchViewportMetrics {
  readonly pageX: number;
  readonly pageY: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly scale: number;
  readonly clientWidth: number;
  readonly clientHeight: number;
  readonly contentWidth: number;
  readonly contentHeight: number;
}

export interface DesktopTouchPlan {
  readonly recipient: DesktopTouchRecipient;
  readonly sessionId: string | undefined;
  readonly pageScale: number;
  readonly viewport: DesktopTouchViewportMetrics | null;
  readonly previousContactCount: number;
  readonly nextContactCount: number;
  readonly commit: () => void;
  readonly rollback: () => void;
}

const MAX_FRAME_DEPTH = 16;

/**
 * Pins a desktop `<webview>` touch gesture's frame recipient (top document or
 * out-of-process iframe) from first finger-down (`0 -> 1` active contact)
 * through final release or cancel (`-> 0`), without ever falling back to root
 * if an OOPIF detaches mid-gesture or moving an active gesture to a sibling
 * frame when a second finger lands.
 *
 * `Input.dispatchTouchEvent` into an Electron `<webview>` (and into any child
 * OOPIF session inside it) reads coordinates in the outer `BrowserWindow`'s
 * space multiplied by `pageScaleFactor`. {@link mapTouchPointsToWindow}
 * transforms guest visual-viewport points into exact window coordinates for
 * both presented affine tiles (including `k > 1` phone-density surfaces) and
 * draw-held `matrix3d` guests.
 */
export class DesktopTouchFrames {
  private readonly port: PointerFramesPort;
  private pinned: DesktopTouchRecipient | null = null;
  private activeIds = new Set<number>();
  private readonly touchEnabledSessions = new Set<string>();

  constructor(port: PointerFramesPort) {
    this.port = port;
  }

  hasActiveContacts(): boolean {
    return this.activeIds.size > 0;
  }

  pinnedRecipient(): DesktopTouchRecipient | null {
    return this.pinned;
  }

  invalidateSession(sessionId: string): void {
    this.touchEnabledSessions.delete(sessionId);
  }

  reset(): void {
    this.pinned = null;
    this.activeIds.clear();
    this.touchEnabledSessions.clear();
  }

  /**
   * Sends a best-effort `touchCancel` to the pinned recipient when contacts
   * are still down (on swap, viewport hand-back, or attachment renewal), then
   * clears local state. Never falls back to root for a dead OOPIF.
   */
  async cancelActiveTouch(): Promise<void> {
    const recipient = this.pinned;
    const hadContacts = this.activeIds.size > 0;
    this.pinned = null;
    this.activeIds.clear();
    if (!hadContacts || recipient === null) return;
    if (recipient.kind === "oopif") {
      if (!recipient.session.isLive()) return;
      await this.port
        .send(
          "Input.dispatchTouchEvent",
          { type: "touchCancel", touchPoints: [] },
          recipient.session.sessionId,
        )
        .catch(() => undefined);
      return;
    }
    await this.port
      .send(
        "Input.dispatchTouchEvent",
        { type: "touchCancel", touchPoints: [] },
        undefined,
      )
      .catch(() => undefined);
  }

  async plan(input: DesktopTouchInput): Promise<DesktopTouchPlan> {
    const rootMetrics = await this.readViewportMetrics(undefined);
    const pageScale = rootMetrics?.scale ?? 1;
    const previousPinned = this.pinned;
    const previousIds = new Set(this.activeIds);

    const isFreshFirstFinger =
      input.type === "touchStart" &&
      this.activeIds.size === 0 &&
      input.touchPoints.length === 1;

    let recipient: DesktopTouchRecipient;
    if (isFreshFirstFinger) {
      const first = input.touchPoints[0];
      recipient =
        first === undefined || rootMetrics === null
          ? { kind: "top" }
          : await this.resolveRecipient(first, rootMetrics);
    } else if (this.pinned !== null) {
      recipient = this.pinned;
    } else if (input.type === "touchStart" && input.touchPoints.length > 0) {
      const first = input.touchPoints[0];
      recipient =
        first === undefined || rootMetrics === null
          ? { kind: "top" }
          : await this.resolveRecipient(first, rootMetrics);
    } else {
      recipient = { kind: "top" };
    }

    if (recipient.kind === "oopif") {
      if (!recipient.session.isLive()) {
        if (
          input.type === "touchCancel" ||
          (input.type === "touchEnd" && input.touchPoints.length === 0)
        ) {
          this.pinned = null;
          this.activeIds.clear();
        }
        throw new Error("Touch target frame detached during gesture.");
      }
      await this.ensureFrameTouchEmulation(recipient.session);
    }

    const nextIds = computeNextIds(previousIds, input);
    const nextPinned = nextIds.size === 0 ? null : recipient;
    const sessionId =
      recipient.kind === "oopif" ? recipient.session.sessionId : undefined;

    return {
      recipient,
      sessionId,
      pageScale,
      viewport: rootMetrics,
      previousContactCount: previousIds.size,
      nextContactCount: nextIds.size,
      commit: () => {
        this.activeIds = nextIds;
        this.pinned = nextPinned;
      },
      rollback: () => {
        this.activeIds = previousIds;
        this.pinned = previousPinned;
      },
    };
  }

  private async ensureFrameTouchEmulation(
    session: PointerFrameSession,
  ): Promise<void> {
    if (this.touchEnabledSessions.has(session.sessionId)) return;
    await this.port.send(
      "Emulation.setTouchEmulationEnabled",
      { enabled: true, maxTouchPoints: 5 },
      session.sessionId,
    );
    this.touchEnabledSessions.add(session.sessionId);
  }

  private async resolveRecipient(
    point: { readonly x: number; readonly y: number },
    rootViewport: DesktopTouchViewportMetrics,
  ): Promise<DesktopTouchRecipient> {
    let sessionId: string | undefined;
    let deepest: PointerFrameSession | null = null;
    let at = point;
    let viewport: DesktopTouchViewportMetrics | null = rootViewport;

    for (let depth = 0; depth < MAX_FRAME_DEPTH; depth += 1) {
      if (viewport === null) break;
      const unscaledX = depth === 0 ? at.x : at.x / (viewport.scale || 1);
      const unscaledY = depth === 0 ? at.y : at.y / (viewport.scale || 1);
      let hit: Record<string, unknown> | null;
      try {
        hit = recordValue(
          await this.port.send(
            "DOM.getNodeForLocation",
            {
              x: Math.round(viewport.pageX + unscaledX),
              y: Math.round(viewport.pageY + unscaledY),
              includeUserAgentShadowDOM: true,
              ignorePointerEventsNone: false,
            },
            sessionId,
          ),
        );
      } catch {
        break;
      }
      const ownerNodeId = hit?.["backendNodeId"];
      const parentFrameId = stringValue(hit?.["frameId"]);
      if (typeof ownerNodeId !== "number" || parentFrameId === null) break;
      let node: Record<string, unknown> | null;
      try {
        node = recordValue(
          recordValue(
            await this.port.send(
              "DOM.describeNode",
              { backendNodeId: ownerNodeId },
              sessionId,
            ),
          )?.["node"],
        );
      } catch {
        break;
      }
      const frameId = stringValue(node?.["frameId"]);
      if (frameId === null) break;
      const layoutPoint = {
        x: viewport.offsetX + unscaledX,
        y: viewport.offsetY + unscaledY,
      };
      const local = await this.contentPoint(
        sessionId,
        ownerNodeId,
        layoutPoint,
      );
      if (local === null) break;
      const childSession = await this.port.frameSession(
        frameId,
        parentFrameId,
        sessionId,
      );
      if (childSession === null) break;
      deepest = childSession;
      sessionId = childSession.sessionId;
      at = local;
      viewport = await this.readViewportMetrics(sessionId);
    }

    return deepest === null
      ? { kind: "top" }
      : { kind: "oopif", session: deepest };
  }

  async readViewportMetrics(
    sessionId: string | undefined,
  ): Promise<DesktopTouchViewportMetrics | null> {
    let metrics: Record<string, unknown> | null;
    try {
      metrics = recordValue(
        await this.port.send("Page.getLayoutMetrics", {}, sessionId),
      );
    } catch {
      return null;
    }
    const viewport = recordValue(metrics?.["cssVisualViewport"]);
    const content = recordValue(metrics?.["cssContentSize"]);
    const clientWidth = finiteOr(viewport?.["clientWidth"], 0);
    const clientHeight = finiteOr(viewport?.["clientHeight"], 0);
    return {
      pageX: finiteOr(viewport?.["pageX"], 0),
      pageY: finiteOr(viewport?.["pageY"], 0),
      offsetX: finiteOr(viewport?.["offsetX"], 0),
      offsetY: finiteOr(viewport?.["offsetY"], 0),
      scale: finiteOr(viewport?.["scale"], 1) || 1,
      clientWidth,
      clientHeight,
      contentWidth: finiteOr(content?.["width"], clientWidth),
      contentHeight: finiteOr(content?.["height"], clientHeight),
    };
  }

  private async contentPoint(
    sessionId: string | undefined,
    ownerNodeId: number,
    layoutPoint: { readonly x: number; readonly y: number },
  ): Promise<{ readonly x: number; readonly y: number } | null> {
    let model: Record<string, unknown> | null;
    try {
      model = recordValue(
        recordValue(
          await this.port.send(
            "DOM.getBoxModel",
            { backendNodeId: ownerNodeId },
            sessionId,
          ),
        )?.["model"],
      );
    } catch {
      return null;
    }
    const content = quad(model?.["content"]);
    const border = quad(model?.["border"]);
    const width = model?.["width"];
    const height = model?.["height"];
    if (
      content === null ||
      border === null ||
      typeof width !== "number" ||
      typeof height !== "number" ||
      width <= 0 ||
      height <= 0
    )
      return null;
    const across = { x: content[2] - content[0], y: content[3] - content[1] };
    const down = { x: content[6] - content[0], y: content[7] - content[1] };
    const determinant = across.x * down.y - across.y * down.x;
    if (determinant === 0) return null;
    const offset = {
      x: layoutPoint.x - content[0],
      y: layoutPoint.y - content[1],
    };
    const u = (offset.x * down.y - offset.y * down.x) / determinant;
    const v = (across.x * offset.y - across.y * offset.x) / determinant;
    if (u < 0 || u >= 1 || v < 0 || v >= 1) return null;
    const scaleX =
      Math.hypot(border[2] - border[0], border[3] - border[1]) / width;
    const scaleY =
      Math.hypot(border[6] - border[0], border[7] - border[1]) / height;
    if (scaleX <= 0 || scaleY <= 0) return null;
    return {
      x: (u * Math.hypot(across.x, across.y)) / scaleX,
      y: (v * Math.hypot(down.x, down.y)) / scaleY,
    };
  }
}

export function resolveGuestDispatchLayout(
  layout: BrowserViewGuestDispatchLayout,
): {
  readonly scale: number;
  readonly bounds: BrowserViewGuestBounds | null;
} {
  return typeof layout === "number" ? { scale: layout, bounds: null } : layout;
}

export function mapTouchPointsToWindow(
  points: readonly DesktopTouchPoint[],
  layout: BrowserViewGuestDispatchLayout,
  pageScaleFactor: number,
  densityScale: number,
): readonly DesktopTouchPoint[] {
  const { scale, bounds } = resolveGuestDispatchLayout(layout);
  const k =
    densityScale > 0 && Number.isFinite(densityScale) ? densityScale : 1;
  // `browserGuestScale` divides `displayScale` by `k` for wheel travel; inside
  // the guest, `Emulation.setDeviceMetricsOverride({ scale: k })` scales back
  // up by `k`, so touch points in guest CSS space map to the window at `scale * k`.
  const displayScale = scale * k;
  const s =
    pageScaleFactor > 0 && Number.isFinite(pageScaleFactor)
      ? pageScaleFactor
      : 1;
  const left = bounds?.left ?? 0;
  const top = bounds?.top ?? 0;
  const h = bounds?.perspectiveX ?? 0;
  const v = bounds?.perspectiveY ?? 0;
  return points.map((pt) => {
    const denom = 1 + h * (pt.x * s) + v * (pt.y * s);
    const safeDenom = denom > 1e-6 ? denom : 1;
    return {
      id: pt.id,
      x: left / s + (pt.x * displayScale) / safeDenom,
      y: top / s + (pt.y * displayScale) / safeDenom,
    };
  });
}

function computeNextIds(
  previous: ReadonlySet<number>,
  input: DesktopTouchInput,
): Set<number> {
  if (input.type === "touchCancel") return new Set();
  if (input.type === "touchEnd") {
    if (input.touchPoints.length === 0) return new Set();
    return new Set(input.touchPoints.map((pt) => pt.id));
  }
  const next = new Set(previous);
  for (const pt of input.touchPoints) next.add(pt.id);
  return next;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function quad(
  value: unknown,
):
  | readonly [number, number, number, number, number, number, number, number]
  | null {
  if (
    !Array.isArray(value) ||
    value.length !== 8 ||
    !value.every((entry) => typeof entry === "number" && Number.isFinite(entry))
  ) {
    return null;
  }
  return [
    value[0],
    value[1],
    value[2],
    value[3],
    value[4],
    value[5],
    value[6],
    value[7],
  ];
}
