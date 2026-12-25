import { randomUUID } from "node:crypto";
import {
  isOnFrameContent,
  pointInFrame,
} from "../../../ipc-contracts/guest-frames";
import { recordValue, stringValue } from "../guards";

type SendCdp = (
  method: string,
  params: Record<string, unknown>,
) => Promise<unknown>;

/** Names the world, and begins the name of each look's objects. */
const CLOSED_FRAMES = "traycer-closed-frames";

/**
 * Runs on an element that holds an embedded page. From then on the document
 * answers `question` for it when a closed shadow root hides it. The world, and
 * what it knows, stays with the document when the debugger goes.
 */
const REGISTER_FRAME = `function (question) {
  let isHidden = false;
  let root = this.getRootNode();
  while (root instanceof ShadowRoot) {
    if (root.mode === "closed") isHidden = true;
    root = root.host.getRootNode();
  }
  if (!isHidden) return;
  if (globalThis.closedFrames === undefined) {
    const pointInFrame = ${pointInFrame.toString()};
    const isOnFrameContent = ${isOnFrameContent.toString()};
    globalThis.closedFrames = new Set();
    globalThis.answerForClosedFrames = (event) => {
      const { x, y } = event.detail;
      for (const known of globalThis.closedFrames) {
        const frame = known.deref();
        if (frame === undefined) globalThis.closedFrames.delete(known);
        else if (
          frame.isConnected &&
          frame.getRootNode().elementFromPoint(x, y) === frame &&
          isOnFrameContent(frame, pointInFrame(frame, x, y))
        )
          event.preventDefault();
      }
    };
  }
  // The same listener is added once for each question. After a navigation the
  // first can be the page before's, and this page's own comes later.
  addEventListener(question, globalThis.answerForClosedFrames);
  for (const known of globalThis.closedFrames)
    if (known.deref() === this) return;
  globalThis.closedFrames.add(new WeakRef(this));
}`;

/**
 * Finds the pages embedded in the tab's own that run in a process of their own,
 * and has the ones in closed shadow roots answer `question`. Needs no CDP
 * domain enabled, so the page notices nothing.
 */
export async function registerClosedFrames(
  send: SendCdp,
  question: string,
): Promise<void> {
  const targets = recordValue(await send("Target.getTargets", {}))?.[
    "targetInfos"
  ];
  const frameIds = (Array.isArray(targets) ? targets : [])
    .map((target: unknown) => recordValue(target))
    .filter((target) => target?.["type"] === "iframe")
    .map((target) => stringValue(target?.["targetId"]))
    .filter((frameId) => frameId !== null);
  if (frameIds.length === 0) return;
  const executionContextId = await isolatedWorld(send);
  // A look given up on can end during a later one, and frees its own objects.
  const objectGroup = `${CLOSED_FRAMES}-${randomUUID()}`;
  try {
    // Those of other tabs are on the list too, and have no owner here.
    await Promise.allSettled(
      frameIds.map(async (frameId) => {
        const owner = recordValue(await send("DOM.getFrameOwner", { frameId }));
        const resolved = recordValue(
          await send("DOM.resolveNode", {
            backendNodeId: owner?.["backendNodeId"],
            executionContextId,
            objectGroup,
          }),
        );
        await send("Runtime.callFunctionOn", {
          objectId: recordValue(resolved?.["object"])?.["objectId"],
          functionDeclaration: REGISTER_FRAME,
          arguments: [{ value: question }],
        });
      }),
    );
  } finally {
    await send("Runtime.releaseObjectGroup", { objectGroup });
  }
}

async function isolatedWorld(send: SendCdp): Promise<unknown> {
  const tree = recordValue(
    recordValue(await send("Page.getFrameTree", {}))?.["frameTree"],
  );
  const world = recordValue(
    await send("Page.createIsolatedWorld", {
      frameId: recordValue(tree?.["frame"])?.["id"],
      worldName: CLOSED_FRAMES,
      grantUniversalAccess: false,
    }),
  );
  return world?.["executionContextId"];
}
