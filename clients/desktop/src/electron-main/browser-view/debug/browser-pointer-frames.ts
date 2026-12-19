import { recordValue, stringValue } from "../guards";

/**
 * Aims a pointer input sent to a guest's root at the out-of-process frame
 * under its point, the frame the computer's own mouse would reach there.
 *
 * Chromium picks the widget for a debugger session's
 * `Input.dispatchMouseEvent` from the compositor's hit-test data, starting at
 * that session's surface. A guest no tile shows is kept out of hit testing
 * (its parked and draw-held postures are `pointer-events: none` and `inert`),
 * so from the root that lookup finds nothing and Chromium delivers to the
 * guest's main-frame widget, where Blink hits the `<iframe>` element: a frame
 * from another process never sees the input. Each frame's own document says
 * instead what is under the point (`DOM.getNodeForLocation`), and the input
 * goes on the deepest out-of-process frame's own session, in that frame's
 * coordinates. Frames in the same process need nothing: Blink's own hit test
 * crosses them.
 *
 * Every press resolves fresh at its point and keeps subsequent moves and the
 * matching release on that press's frame until release, so dragging past an
 * iframe edge never leaves the press held. If that frame's session ends
 * between press and release (removal, navigation, or process swap), the
 * release goes once to the root instead of into a replacement frame, and the
 * next press resolves fresh. Unpressed moves tell any left frame so with a
 * move outside it.
 */

/** The `Input.dispatchMouseEvent` types aimed at a point. */
export type PointerFrameInputType =
  | "mousePressed"
  | "mouseReleased"
  | "mouseMoved"
  | "mouseWheel";

export interface PointerFrameInput {
  readonly type: PointerFrameInputType;
  /** CSS pixels in the guest's top-level viewport, as the root session reads them. */
  readonly x: number;
  readonly y: number;
}

/** A live debugger session of one out-of-process frame. */
export interface PointerFrameSession {
  readonly sessionId: string;
  /** False once the session is not that frame's current one. */
  isLive(): boolean;
}

export interface PointerFramesPort {
  /** One debugger command on `sessionId`; `undefined` is the guest's root. */
  send(
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<unknown>;
  /**
   * The session of `frameId`, a child of `parentFrameId` whose element is in
   * `withinSessionId`'s document, when that frame is out of process; null
   * when it shares its parent's process or has none.
   */
  frameSession(
    frameId: string,
    parentFrameId: string,
    withinSessionId: string | undefined,
  ): Promise<PointerFrameSession | null>;
}

/** Where one input, or one hover move before it, is sent. */
export interface PointerFrameSend {
  readonly sessionId: string | undefined;
  readonly x: number;
  readonly y: number;
}

export interface PointerFramePlan {
  /**
   * `mouseMoved`s to send first, in order, when a move changes the frame
   * under the pointer: one outside each frame it left, then one in the
   * deepest frame both share, so each frame's hover follows the pointer.
   */
  readonly hoverMoves: readonly PointerFrameSend[];
  readonly input: PointerFrameSend;
  /** The frame session `input` goes on; null for the root. */
  readonly inputSession: PointerFrameSession | null;
  /** Records the hover and press transitions once the input is cleared to send. */
  readonly commit: () => void;
}

/** One step from a document into an out-of-process frame its element owns. */
interface FrameHop {
  readonly parentSessionId: string | undefined;
  /** The frame element's `backendNodeId` in the parent's document. */
  readonly ownerNodeId: number;
  readonly session: PointerFrameSession;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

/** Deeper than any page nests frames; a cycle cannot hold the input. */
const MAX_FRAME_DEPTH = 16;

export class BrowserPointerFrames {
  private readonly port: PointerFramesPort;
  /** The hops down to the frame the pointer was last over; `[]` is the root. */
  private hover: readonly FrameHop[] = [];
  /**
   * The hops down to the frame holding the current press (`[]` for the root),
   * or null when no press is active.
   */
  private pressed: readonly FrameHop[] | null = null;

  constructor(port: PointerFramesPort) {
    this.port = port;
  }

  /** Where `input` goes, resolved from the page as it is now. */
  async plan(input: PointerFrameInput): Promise<PointerFramePlan> {
    const point = { x: input.x, y: input.y };
    if (input.type === "mousePressed") {
      const resolved = await this.resolve(point);
      return planFor(resolved.hops, resolved.points, [], () => {
        this.pressed = resolved.hops;
        this.hover = resolved.hops;
      });
    }
    if (input.type === "mouseReleased") {
      return this.planRelease(point);
    }
    if (input.type === "mouseMoved") {
      return this.planMove(point);
    }
    const resolved = await this.resolve(point);
    return planFor(resolved.hops, resolved.points, [], () => undefined);
  }

  /** Drops an active press whose dispatch did not succeed. */
  clearPress(): void {
    this.pressed = null;
  }

  /** Forgets hover and press state: the next input starts fresh. */
  reset(): void {
    this.hover = [];
    this.pressed = null;
  }

  private async planMove(point: Point): Promise<PointerFramePlan> {
    if (this.pressed !== null) {
      const owner = this.pressed;
      const followed = await this.follow(owner, point);
      if (followed !== null) {
        return planFor(owner, followed, [], () => {
          this.hover = owner;
        });
      }
    }
    const resolved = await this.resolve(point);
    const hoverMoves = await this.hoverMovesTo(
      resolved.hops,
      resolved.points,
      point,
    );
    return planFor(resolved.hops, resolved.points, hoverMoves, () => {
      this.pressed = null;
      this.hover = resolved.hops;
    });
  }

  private async planRelease(point: Point): Promise<PointerFramePlan> {
    const owner = this.pressed;
    if (owner !== null) {
      const followed = await this.follow(owner, point);
      if (followed !== null) {
        return planFor(owner, followed, [], () => {
          this.pressed = null;
          this.hover = owner;
        });
      }
    }
    // No press owner, or its frame session ended mid-press: release once on
    // the root rather than into a replacement frame that never saw the press.
    return {
      hoverMoves: [],
      input: { sessionId: undefined, ...point },
      inputSession: null,
      commit: () => {
        this.pressed = null;
        this.hover = [];
      },
    };
  }

  private async resolve(point: Point): Promise<{
    readonly hops: readonly FrameHop[];
    readonly points: readonly PointerFrameSend[];
  }> {
    const hops: FrameHop[] = [];
    const points: PointerFrameSend[] = [{ sessionId: undefined, ...point }];
    let sessionId: string | undefined;
    let at = point;
    for (let depth = 0; depth < MAX_FRAME_DEPTH; depth += 1) {
      const step = await this.frameAt(sessionId, at);
      if (step === null) break;
      hops.push(step.hop);
      sessionId = step.hop.session.sessionId;
      at = step.local;
      points.push({ sessionId, ...at });
    }
    return { hops, points };
  }

  /**
   * The out-of-process frame whose content box is under `point` in
   * `sessionId`'s document, and the point in that frame; null when the point
   * is on that document's own content, its frame elements' borders included.
   */
  private async frameAt(
    sessionId: string | undefined,
    point: Point,
  ): Promise<{ readonly hop: FrameHop; readonly local: Point } | null> {
    let metrics: Record<string, unknown> | null;
    try {
      metrics = recordValue(
        await this.port.send("Page.getLayoutMetrics", {}, sessionId),
      );
    } catch {
      return null;
    }
    const viewport = recordValue(metrics?.["cssVisualViewport"]);
    const pageX = finiteOr(viewport?.["pageX"], 0);
    const pageY = finiteOr(viewport?.["pageY"], 0);
    // The pinch scale. Page zoom is already in both readings' CSS pixels.
    const scale = finiteOr(viewport?.["scale"], 1) || 1;
    let hit: Record<string, unknown> | null;
    try {
      // The hit test reads document coordinates; the input reads the viewport's.
      hit = recordValue(
        await this.port.send(
          "DOM.getNodeForLocation",
          {
            x: Math.round(pageX + point.x / scale),
            y: Math.round(pageY + point.y / scale),
            includeUserAgentShadowDOM: true,
            ignorePointerEventsNone: false,
          },
          sessionId,
        ),
      );
    } catch {
      // Nothing of the document is at the point: the input stays with it.
      return null;
    }
    const ownerNodeId = hit?.["backendNodeId"];
    const parentFrameId = stringValue(hit?.["frameId"]);
    if (typeof ownerNodeId !== "number" || parentFrameId === null) return null;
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
      return null;
    }
    // Only a frame element names the frame it holds.
    const frameId = stringValue(node?.["frameId"]);
    if (frameId === null) return null;
    const local = await this.contentPoint(sessionId, ownerNodeId, point, true);
    if (local === null) return null;
    const session = await this.port.frameSession(
      frameId,
      parentFrameId,
      sessionId,
    );
    if (session === null) return null;
    return { hop: { parentSessionId: sessionId, ownerNodeId, session }, local };
  }

  /**
   * `point` in the coordinates of the frame `ownerNodeId` holds, read from
   * that element's boxes as they are now; null when the element is gone or,
   * with `inside`, when the point is not on its content box.
   */
  private async contentPoint(
    sessionId: string | undefined,
    ownerNodeId: number,
    point: Point,
    inside: boolean,
  ): Promise<Point | null> {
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
    const offset = { x: point.x - content[0], y: point.y - content[1] };
    // The point as fractions along the content box's two edges: its place
    // on the box whatever transform draws it.
    const u = (offset.x * down.y - offset.y * down.x) / determinant;
    const v = (across.x * offset.y - across.y * offset.x) / determinant;
    if (inside && (u < 0 || u >= 1 || v < 0 || v >= 1)) return null;
    // The transform's scale: the border box as drawn over its layout size.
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

  /**
   * `point` mapped down `hops` as the page is now: the root's point first,
   * then each frame's. Null once any hop's session or element is gone.
   */
  private async follow(
    hops: readonly FrameHop[],
    point: Point,
  ): Promise<readonly PointerFrameSend[] | null> {
    const live = await this.followLivePrefix(hops, point);
    return live.length === hops.length + 1 ? live : null;
  }

  /**
   * `point` mapped down as many consecutive live hops as remain, starting
   * with the root point.
   */
  private async followLivePrefix(
    hops: readonly FrameHop[],
    point: Point,
  ): Promise<readonly PointerFrameSend[]> {
    const points: PointerFrameSend[] = [{ sessionId: undefined, ...point }];
    let at = point;
    for (const hop of hops) {
      if (!hop.session.isLive()) break;
      const local = await this.contentPoint(
        hop.parentSessionId,
        hop.ownerNodeId,
        at,
        false,
      );
      if (local === null) break;
      at = local;
      points.push({ sessionId: hop.session.sessionId, ...at });
    }
    return points;
  }

  /**
   * Chromium's enter and leave for a move that changes the frame under the
   * pointer: each still-live frame left gets a move at the point outside it,
   * deepest first, and the deepest frame both share, when the pointer went
   * into a frame below it, gets one at the point, so its hover moves onto
   * that frame's element. A frame's own session hit-tests from that frame
   * down, so a move for a frame between the two would reach the frame under it.
   */
  private async hoverMovesTo(
    hops: readonly FrameHop[],
    points: readonly PointerFrameSend[],
    point: Point,
  ): Promise<readonly PointerFrameSend[]> {
    const previous = this.hover;
    let shared = 0;
    while (
      shared < previous.length &&
      shared < hops.length &&
      previous[shared].session.sessionId === hops[shared].session.sessionId
    )
      shared += 1;
    if (shared === previous.length && shared === hops.length) return [];
    const moves: PointerFrameSend[] = [];
    const left = await this.followLivePrefix(previous, point);
    for (let index = left.length - 1; index > shared; index -= 1) {
      moves.push(left[index]);
    }
    if (shared < hops.length) moves.push(points[shared]);
    return moves;
  }
}

function planFor(
  hops: readonly FrameHop[],
  points: readonly PointerFrameSend[],
  hoverMoves: readonly PointerFrameSend[],
  commit: () => void,
): PointerFramePlan {
  return {
    hoverMoves,
    input: points[points.length - 1],
    inputSession: hops[hops.length - 1]?.session ?? null,
    commit,
  };
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** A CDP quad: four corners clockwise from the top-left, x then y. */
function quad(value: unknown): readonly number[] | null {
  if (!Array.isArray(value) || value.length !== 8) return null;
  const corners: number[] = [];
  for (const entry of value) {
    if (typeof entry !== "number" || !Number.isFinite(entry)) return null;
    corners.push(entry);
  }
  return corners;
}
