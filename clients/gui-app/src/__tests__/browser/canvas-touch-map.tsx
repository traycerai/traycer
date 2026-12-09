import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import { CanvasMovingLayer } from "@/components/canvas-artifact/canvas-moving-layer";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Toaster } from "@/components/ui/sonner";
import { setCanvasPageOpener, type CanvasPage } from "@/lib/canvas-page";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * A CANVAS BESIDE A CHAT, WITH ITS TOUCH MAP RECORDED.
 *
 * The real `CanvasMovingLayer`, with a canvas page of the fixture's own: a
 * second document in a same-origin frame, outside `body` so the page's walk
 * never meets it. What the layer tells that page is left on
 * `window.__canvasTouchMap` for `browser-tests/canvas-touch-map.spec.ts`.
 *
 * The chat pane clips what it holds: a table and a code line in it are wider
 * than the pane and run on under the canvas, unseen.
 */
function openRecordingPage(): CanvasPage | null {
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;visibility:hidden";
  document.documentElement.append(frame);
  const page = frame.contentDocument;
  if (page === null) return null;
  return {
    document: page,
    postToFrame: () => undefined,
    setTouchAreas: (areas, exclusions) => {
      Object.assign(window, { __canvasTouchMap: { areas, exclusions } });
    },
    setSharpness: () => undefined,
    close: () => frame.remove(),
  };
}

const PANE_WIDTH = 400;

function ChatPane(): ReactElement {
  return (
    <div
      style={{ position: "relative", overflow: "hidden", width: PANE_WIDTH }}
    >
      <div style={{ overflow: "auto", height: "100%" }}>
        <Button onClick={() => toast("Saved", { duration: Infinity })}>
          Show toast
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button>Open menu</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>Rename</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <div style={{ overflowX: "auto" }}>
          <table data-testid="wide-table" style={{ minWidth: 480 }}>
            <tbody>
              <tr>
                <td>One</td>
                <td>Two</td>
              </tr>
            </tbody>
          </table>
        </div>
        <pre style={{ overflowX: "auto" }}>
          <code data-testid="long-line">{"const line = 1; ".repeat(20)}</code>
        </pre>
        <div
          style={{
            position: "relative",
            overflow: "hidden",
            width: 100,
            height: 40,
          }}
        >
          {/* An MCP App's full screen: a popover in a row that clips. */}
          <div
            data-testid="popover"
            popover="manual"
            style={{
              position: "relative",
              inset: "auto",
              left: 500,
              top: 300,
              margin: 0,
              width: 200,
              height: 100,
            }}
          >
            Full screen
          </div>
        </div>
      </div>
    </div>
  );
}

export function Fixture(): ReactElement {
  return (
    <div style={{ display: "flex", width: "100vw", height: "100vh" }}>
      <ChatPane />
      <div data-testid="stage" style={{ position: "relative", flex: 1 }}>
        <CanvasMovingLayer
          className=""
          style={{ height: "100%" }}
          zoom={1}
          onDrawnInCanvasPage={() => undefined}
        >
          <p>Board</p>
        </CanvasMovingLayer>
        <div
          data-testid="control"
          style={{
            position: "absolute",
            left: 200,
            top: 100,
            width: 100,
            height: 40,
          }}
        >
          Control
        </div>
      </div>
      <Toaster />
    </div>
  );
}

setCanvasPageOpener(openRecordingPage);
const root = document.getElementById("root");
if (root === null) throw new Error("no root");
createRoot(root).render(<Fixture />);
