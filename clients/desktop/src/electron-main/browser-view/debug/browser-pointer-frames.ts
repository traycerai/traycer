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
 * A fresh press resolves at its point and keeps subsequent moves, chorded
 * button presses, and releases on that press's frame until the last held
 * button releases. If a chorded second-button press or a drag move cannot read
 * a still-live owner's bounds, only that input is refused while keeping the
 * existing held button's owner intact. Off-page release sentinels (`x < 0 && y < 0`,
 * e.g. `(-1, -1)`) pass unchanged to the live owning session so they are never
 * remapped inside a scrolled frame, and a failed box read on a still-live
 * owner releases at `(-1, -1)` on that owner rather than dropping to the root.
 * If the owning frame's session ends mid-press (removal, navigation, or
 * process swap), the release goes once to the root instead of into a
 * replacement frame, and the next press resolves fresh.
 */

/** The `Input.dispatchMouseEvent` types aimed at a point. */
export type PointerFrameInputType =
  | "mousePressed"
  | "mouseReleased"
  | "mouseMoved"
  | "mouseWheel";

export interface PointerFrameInput {
  readonly type: PointerFrameInputType;
  /** CSS pixels of the view, a pinch zoom taken out, as the root session reads them. */
  readonly x: number;
  readonly y: number;
  /** Button named by the command (`"left"`, `"right"`, `"none"`, etc.), or null. */
  readonly button: string | null;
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
  /** The size of an embedded page's pixel in those of the tab's own page. */
  embedZoom(): number;
}

/** Where one input, or one hover move before it, is sent. */
export interface PointerFrameSend {
  readonly sessionId: string | undefined;
  readonly session: PointerFrameSession | null;
  /** CSS pixels of the page it goes to: `sessionPoint` is what to send. */
  readonly x: number;
  readonly y: number;
  /** The tab's pinch zoom, which a session of an embedded page puts on again. */
  readonly pageScale: number;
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

interface ViewportMetrics {
  readonly pageX: number;
  readonly pageY: number;
  readonly scale: number;
}

/** Deeper than any page nests frames; a cycle cannot hold the input. */
const MAX_FRAME_DEPTH = 16;

/** Off-page release point guaranteed to land outside any frame's content. */
const OFF_PAGE_RELEASE: Point = { x: -1, y: -1 };

export class BrowserPointerFrames {
  private readonly port: PointerFramesPort;
  /** The hops down to the frame the pointer was last over; `[]` is the root. */
  private hover: readonly FrameHop[] = [];
  /**
   * The hops down to the frame holding the current press (`[]` for the root),
   * or null when no press is active.
   */
  private pressed: readonly FrameHop[] | null = null;
  /** Buttons currently held under `pressed` (e.g. `"left"`, `"right"`). */
  private readonly heldButtons = new Set<string>();

  constructor(port: PointerFramesPort) {
    this.port = port;
  }

  /** Where `input` goes, resolved from the page as it is now. */
  async plan(input: PointerFrameInput): Promise<PointerFramePlan> {
    const point = { x: input.x, y: input.y };
    if (input.type === "mousePressed") {
      return this.planPress(point, pressButtonKey(input.button));
    }
    if (input.type === "mouseReleased") {
      return this.planRelease(point, pressButtonKey(input.button));
    }
    if (input.type === "mouseMoved") {
      return this.planMove(point);
    }
    const resolved = await this.resolve(point);
    return planFor(resolved.hops, resolved.points, [], () => undefined);
  }

  isPressed(): boolean {
    return this.pressed !== null;
  }

  /** Rolls back a button press whose CDP dispatch failed after commit. */
  rollbackPress(button: string | null): void {
    const key = pressButtonKey(button);
    if (key === null) {
      if (this.heldButtons.size === 0) {
        this.pressed = null;
      }
      return;
    }
    this.heldButtons.delete(key);
    if (this.heldButtons.size === 0) {
      this.pressed = null;
    }
  }

  /**
   * Drops cached hover or press state only for `sessionId` (and any dead hops),
   * preserving an unrelated live frame's active press ownership.
   */
  invalidateSession(sessionId: string): void {
    const hoverCut = this.hover.findIndex(
      (hop) => hop.session.sessionId === sessionId || !hop.session.isLive(),
    );
    if (hoverCut >= 0) {
      this.hover = this.hover.slice(0, hoverCut);
    }
    if (
      this.pressed !== null &&
      this.pressed.some(
        (hop) => hop.session.sessionId === sessionId || !hop.session.isLive(),
      )
    ) {
      this.pressed = null;
      this.heldButtons.clear();
    }
  }

  /** Forgets hover and press state when the guest attachment itself resets. */
  reset(): void {
    this.hover = [];
    this.pressed = null;
    this.heldButtons.clear();
  }

  private async planPress(
    point: Point,
    buttonKey: string | null,
  ): Promise<PointerFramePlan> {
    // Chorded or buttonless press while another button already owns a live
    // press keeps that owner so releasing or failing the second press never
    // drops the first.
    const hasOtherHeldButton =
      this.pressed !== null &&
      this.heldButtons.size > 0 &&
      (buttonKey === null ||
        !this.heldButtons.has(buttonKey) ||
        this.heldButtons.size > 1);
    if (hasOtherHeldButton && this.pressed !== null) {
      const owner = this.pressed;
      const followed = await this.follow(owner, point);
      if (followed !== null) {
        return planFor(owner, followed, [], () => {
          if (buttonKey !== null) this.heldButtons.add(buttonKey);
          this.hover = owner;
        });
      }
      if (isChainLive(owner)) {
        throw new Error(
          "Could not read the owning frame's bounds for chorded press.",
        );
      }
    }
    const resolved = await this.resolve(point);
    return planFor(resolved.hops, resolved.points, [], () => {
      this.pressed = resolved.hops;
      this.heldButtons.clear();
      if (buttonKey !== null) this.heldButtons.add(buttonKey);
      this.hover = resolved.hops;
    });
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
      if (isChainLive(owner)) {
        throw new Error(
          "Could not read the owning frame's bounds for drag move.",
        );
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
      this.heldButtons.clear();
      this.hover = resolved.hops;
    });
  }

  private async planRelease(
    point: Point,
    buttonKey: string | null,
  ): Promise<PointerFramePlan> {
    const owner = this.pressed;
    const commitOwnerRelease = (): void => {
      if (buttonKey === null) {
        this.heldButtons.clear();
      } else {
        this.heldButtons.delete(buttonKey);
      }
      if (this.heldButtons.size === 0) {
        this.pressed = null;
      }
      if (owner !== null) {
        this.hover = owner;
      }
    };

    if (owner !== null && owner.length === 0) {
      return {
        hoverMoves: [],
        input: rootSend(point),
        inputSession: null,
        commit: commitOwnerRelease,
      };
    }

    if (owner !== null && owner.length > 0 && isChainLive(owner)) {
      const ownerSession = owner[owner.length - 1].session;
      // Preserve off-page release sentinels (e.g. (-1, -1)) verbatim so a
      // scrolled frame starting at negative coordinates never remaps them into
      // clickable content.
      if (isOffPageSentinel(point)) {
        return {
          hoverMoves: [],
          input: sessionSend(ownerSession, point, 1),
          inputSession: ownerSession,
          commit: commitOwnerRelease,
        };
      }
      const followed = await this.follow(owner, point);
      if (followed !== null) {
        return planFor(owner, followed, [], commitOwnerRelease);
      }
      // If the owner is still live and only the box read failed, release
      // off-page on the live owner rather than dropping the release to root.
      if (isChainLive(owner)) {
        return {
          hoverMoves: [],
          input: sessionSend(ownerSession, OFF_PAGE_RELEASE, 1),
          inputSession: ownerSession,
          commit: commitOwnerRelease,
        };
      }
    }

    // No press owner, or its frame session ended mid-press: release once on
    // the root rather than into a replacement frame that never saw the press.
    return {
      hoverMoves: [],
      input: rootSend(point),
      inputSession: null,
      commit: () => {
        this.pressed = null;
        this.heldButtons.clear();
        this.hover = [];
      },
    };
  }

  private async resolve(point: Point): Promise<{
    readonly hops: readonly FrameHop[];
    readonly points: readonly PointerFrameSend[];
  }> {
    const hops: FrameHop[] = [];
    const points: PointerFrameSend[] = [rootSend(point)];
    let sessionId: string | undefined;
    let at = point;
    let pageScale: number | null = null;
    for (let depth = 0; depth < MAX_FRAME_DEPTH; depth += 1) {
      const step = await this.frameAt(sessionId, at);
      if (step === null) break;
      // The tab's own: an embedded page has none.
      pageScale ??= step.scale;
      hops.push(step.hop);
      sessionId = step.hop.session.sessionId;
      at = step.local;
      points.push(sessionSend(step.hop.session, at, pageScale));
    }
    return { hops, points };
  }

  private async readViewportMetrics(
    sessionId: string | undefined,
  ): Promise<ViewportMetrics | null> {
    let metrics: Record<string, unknown> | null;
    try {
      metrics = recordValue(
        await this.port.send("Page.getLayoutMetrics", {}, sessionId),
      );
    } catch {
      return null;
    }
    const viewport = recordValue(metrics?.["cssVisualViewport"]);
    return {
      pageX: finiteOr(viewport?.["pageX"], 0),
      pageY: finiteOr(viewport?.["pageY"], 0),
      // The pinch scale. Page zoom is already in both readings' CSS pixels.
      scale: finiteOr(viewport?.["scale"], 1) || 1,
    };
  }

  /**
   * The out-of-process frame whose content box is under `point` in
   * `sessionId`'s document, the point in that frame and the document's pinch
   * zoom; null when the point is on that document's own content, its frame
   * elements' borders included.
   */
  private async frameAt(
    sessionId: string | undefined,
    point: Point,
  ): Promise<{
    readonly hop: FrameHop;
    readonly local: Point;
    readonly scale: number;
  } | null> {
    const viewport = await this.readViewportMetrics(sessionId);
    if (viewport === null) return null;
    let hit: Record<string, unknown> | null;
    try {
      // The hit test reads document coordinates; the input reads the viewport's.
      hit = recordValue(
        await this.port.send(
          "DOM.getNodeForLocation",
          {
            x: Math.round(viewport.pageX + point.x),
            y: Math.round(viewport.pageY + point.y),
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
    return {
      hop: { parentSessionId: sessionId, ownerNodeId, session },
      local,
      scale: viewport.scale,
    };
  }

  /**
   * `point` in `sessionId`'s view mapped into the coordinates of the frame
   * `ownerNodeId` holds, read from that element's boxes as they are now; null
   * when the element is gone or, with `inside`, when the point is not on its
   * content box. The boxes are where the view shows them, moved by its offset.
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
    const offset = {
      x: point.x - content[0],
      y: point.y - content[1],
    };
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
    // A page embedded in another embedded one has pixels of the same size.
    const zoom = sessionId === undefined ? this.port.embedZoom() : 1;
    return {
      x: (u * Math.hypot(across.x, across.y)) / scaleX / zoom,
      y: (v * Math.hypot(down.x, down.y)) / scaleY / zoom,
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
    const points: PointerFrameSend[] = [rootSend(point)];
    if (hops.length === 0 || !hops[0].session.isLive()) return points;
    const viewport = await this.readViewportMetrics(undefined);
    if (viewport === null) return points;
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
      points.push(sessionSend(hop.session, at, viewport.scale));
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

/** The point as the session `send` goes to takes it. */
export function sessionPoint({ x, y, pageScale }: PointerFrameSend): Point {
  return { x: x / pageScale, y: y / pageScale };
}

function rootSend(point: Point): PointerFrameSend {
  return {
    sessionId: undefined,
    session: null,
    x: point.x,
    y: point.y,
    pageScale: 1,
  };
}

function sessionSend(
  session: PointerFrameSession,
  point: Point,
  pageScale: number,
): PointerFrameSend {
  return {
    sessionId: session.sessionId,
    session,
    x: point.x,
    y: point.y,
    pageScale,
  };
}

function isChainLive(hops: readonly FrameHop[]): boolean {
  for (const hop of hops) {
    if (!hop.session.isLive()) return false;
  }
  return true;
}

function isOffPageSentinel(point: Point): boolean {
  return point.x < 0 && point.y < 0;
}

function pressButtonKey(button: string | null): string | null {
  return button !== null && button !== "none" ? button : null;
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
