import { describe, expect, it, vi } from "vitest";
import type { BrowserDebugSession } from "../browser-debug-session";
import {
  createHarness,
  type FakeDebugger,
  type RecordedCommand,
} from "./browser-debug-session-test-support";

vi.mock("../../app/logger", () => ({
  log: {
    info: vi.fn(),
    warn: vi.fn(),
  },
  describeLogError: (err: unknown) => String(err),
}));

const EMBED_BOX = [40, 200, 380, 200, 380, 400, 40, 400];

interface EmbedTab {
  readonly session: BrowserDebugSession;
  readonly browserDebugger: FakeDebugger;
  /** Moves the mouse to a point the embed covers while it is there. */
  readonly move: () => Promise<void>;
  /** The sessions the mouse moves went to, the page's own as undefined. */
  readonly movesTo: () => readonly (string | undefined)[];
  /** Leaves the next such command unanswered; resolves once it is sent. */
  readonly leaveUnanswered: (
    method: string,
    sessionId: string,
  ) => Promise<void>;
  /** The embed leaves the page, and then its session ends. */
  readonly removeEmbed: (sessionId: string) => void;
  /** A new embed takes the place, under the same frame id. */
  readonly addEmbed: () => void;
}

/** A ready session on a page that embeds one page of another process. */
async function embedTab(): Promise<EmbedTab> {
  const harness = createHarness();
  const browserDebugger = harness.webContents.debugger;
  let embedded = true;
  let sessions = 0;
  let unanswered: {
    readonly method: string;
    readonly sessionId: string;
    readonly reached: () => void;
  } | null = null;

  const answer = (command: RecordedCommand): unknown => {
    const ofPage = command.sessionId === undefined;
    switch (command.method) {
      case "Page.getFrameTree":
        return {
          frameTree: {
            frame: { id: "root", url: "https://page.test/", loaderId: "one" },
            childFrames: [],
          },
        };
      case "Target.getTargets":
        return {
          targetInfos: embedded
            ? [
                {
                  targetId: "embed",
                  type: "iframe",
                  url: "https://embed.test/",
                },
              ]
            : [],
        };
      case "Target.attachToTarget":
        sessions += 1;
        return { sessionId: `embed-session-${sessions}` };
      case "Page.getLayoutMetrics":
        return { cssVisualViewport: { pageX: 0, pageY: 0, scale: 1 } };
      case "DOM.getNodeForLocation":
        if (!ofPage) return { backendNodeId: 101, frameId: "embed" };
        return { backendNodeId: embedded ? 20 : 10, frameId: "root" };
      case "DOM.describeNode":
        return command.params["backendNodeId"] === 20
          ? { node: { nodeName: "IFRAME", frameId: "embed" } }
          : { node: { nodeName: "DIV" } };
      case "DOM.getBoxModel":
        return {
          model: {
            content: EMBED_BOX,
            border: EMBED_BOX,
            width: 340,
            height: 200,
          },
        };
      default:
        return {};
    }
  };

  browserDebugger.sendCommand = (method, params, sessionId) => {
    const command = { method, params, sessionId };
    browserDebugger.commands.push(command);
    if (unanswered?.method === method && unanswered.sessionId === sessionId) {
      unanswered.reached();
      unanswered = null;
      return new Promise(() => undefined);
    }
    return Promise.resolve(answer(command));
  };

  await harness.session.acquire().ready();

  return {
    session: harness.session,
    browserDebugger,
    move: async () => {
      await expect(
        harness.session.dispatch(
          { kind: "root" },
          {
            kind: "cdpDispatchMouseEvent",
            type: "mouseMoved",
            x: 210,
            y: 250,
            button: "none",
            clickCount: null,
            deltaX: null,
            deltaY: null,
          },
        ),
      ).resolves.toEqual({ kind: "cdpDispatchMouseEvent", ok: true });
    },
    movesTo: () =>
      browserDebugger.commands
        .filter((command) => command.method === "Input.dispatchMouseEvent")
        .map((command) => command.sessionId),
    leaveUnanswered: (method, sessionId) =>
      new Promise((reached) => {
        unanswered = { method, sessionId, reached };
      }),
    removeEmbed: (sessionId) => {
      embedded = false;
      browserDebugger.emitMessage(
        "Target.detachedFromTarget",
        { sessionId, targetId: "embed" },
        undefined,
      );
    },
    addEmbed: () => {
      embedded = true;
    },
  };
}

// A move into an embed is told to the page around it first.
describe("BrowserDebugSession an embed whose session ends", () => {
  it("sends a move to the page around the embed when the session ends under its pointer lookup", async () => {
    const tab = await embedTab();
    await tab.move();
    expect(tab.movesTo()).toEqual([undefined, "embed-session-1"]);
    const asked = tab.leaveUnanswered(
      "Page.getLayoutMetrics",
      "embed-session-1",
    );
    const moved = tab.move();
    await asked;

    tab.removeEmbed("embed-session-1");
    await moved;

    expect(tab.movesTo()).toEqual([undefined, "embed-session-1", undefined]);
  });

  it("sends a move to the page around the embed when the session ends while it is set up", async () => {
    const tab = await embedTab();
    const enabling = tab.leaveUnanswered("Page.enable", "embed-session-1");
    const moved = tab.move();
    await enabling;

    tab.removeEmbed("embed-session-1");
    await moved;

    expect(tab.movesTo()).toEqual([undefined]);
  });

  it("sets up a new embed with the same frame id after one whose setup never finished", async () => {
    const tab = await embedTab();
    const enabling = tab.leaveUnanswered("Page.enable", "embed-session-1");
    const moved = tab.move();
    await enabling;
    tab.removeEmbed("embed-session-1");
    await moved;
    tab.browserDebugger.emitMessage(
      "Page.frameDetached",
      { frameId: "embed" },
      undefined,
    );

    tab.addEmbed();
    await tab.move();

    expect(tab.movesTo()).toEqual([undefined, undefined, "embed-session-2"]);
  });
});
