import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import { PaneSurfaceActivityContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  openingRowLanded,
  resolveOpeningJump,
  selectPane,
  selectRoute,
} from "@/lib/perf/task-open";
import {
  chatTranscriptJumpKey,
  openWithTranscriptJump,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";

localStorage.setItem("traycer:perf:telemetry", "1");

export function Fixture() {
  const [mode, setMode] = useState("empty");
  const [focused, setFocused] = useState(true);
  const [held, setHeld] = useState(true);
  const [slot, setSlot] = useState("second");
  const [overlayVisible, setOverlayVisible] = useState(false);
  const [occluded, setOccluded] = useState(false);
  const longRow = useRef<HTMLDivElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const receiptRequestId = useRef<number | null>(null);
  const start = () =>
    selectRoute(
      {
        epicId: "synthetic-epic",
        tabId: "synthetic-tab",
        resource: "synthetic-content",
        instance: "second",
      },
      "link",
    );
  return (
    <main>
      <button onClick={start}>Select</button>
      <button onClick={() => setMode("empty")}>Empty</button>
      <button onClick={() => setMode("chrome")}>Chrome</button>
      <button onClick={() => setMode("simulator")}>Reconnect</button>
      <button onClick={() => setOverlayVisible(true)}>Show reconnect</button>
      <button onClick={() => setOccluded(true)}>Occlude surface</button>
      <button onClick={() => setOccluded(false)}>Remove occluder</button>
      <button onClick={() => setMode("wrong")}>Wrong row</button>
      <button onClick={() => setMode("text")}>Show text</button>
      <button
        onClick={() => {
          openWithTranscriptJump(
            { hostId: "owner", chatId: "synthetic-content", tileId: undefined },
            { kind: "receipt", messageId: "delivered-message" },
            () =>
              selectPane(
                {
                  epicId: "synthetic-epic",
                  tabId: "synthetic-tab",
                  instance: "second",
                },
                performance.now(),
                "selection",
              ),
          );
          receiptRequestId.current =
            useChatTranscriptJumpStore.getState().requestsByChatId[
              chatTranscriptJumpKey("owner", "synthetic-content")
            ]?.requestId ?? null;
        }}
      >
        Hold receipt
      </button>
      <button
        onClick={() => {
          setMode("receipt");
          requestAnimationFrame(() => {
            const requestId = receiptRequestId.current;
            const container = transcript.current;
            if (requestId === null || container === null) return;
            resolveOpeningJump(
              "second",
              requestId,
              "projected-message",
              "sender-card",
            );
            requestAnimationFrame(() => {
              openingRowLanded(
                container,
                "projected-message",
                "sender-card",
                () => "receipt-row",
              );
            });
          });
        }}
      >
        Land receipt
      </button>
      <button
        onClick={() => {
          setMode("long");
          requestAnimationFrame(() => {
            if (longRow.current) longRow.current.scrollTop = 650;
          });
        }}
      >
        Long row
      </button>
      <button onClick={() => setHeld(false)}>Release paint</button>
      <button onClick={() => setFocused(false)}>Hide pane</button>
      <button onClick={() => setFocused(true)}>Focus pane</button>
      <button
        onClick={() => {
          setSlot("first");
        }}
      >
        Rotate to first
      </button>
      <button
        onClick={() => {
          selectPane(
            {
              epicId: "synthetic-epic",
              tabId: "synthetic-tab",
              instance: "second",
            },
            performance.now(),
            "touch",
          );
          setSlot("second");
        }}
      >
        Engage second
      </button>
      <div
        data-pane-focused={focused ? "true" : "false"}
        data-paint-held={held ? "" : undefined}
        style={{
          width: 500,
          height: 200,
          background: "white",
          color: "black",
          fontSize: 24,
        }}
      >
        <div style={{ opacity: held || !focused ? 0 : 1 }}>
          <PaneSurfaceActivityContext.Provider
            value={{ visible: true, focused }}
          >
            <TileFindScope
              node={{
                id: "synthetic-content",
                instanceId: slot,
                type: mode === "simulator" ? "simulator" : "chat",
              }}
              viewTabId="synthetic-tab"
              tileId={slot}
              epicId="synthetic-epic"
              boundHostId="owner"
              isActive
            >
              <div ref={transcript} data-open-row="wanted">
                {mode === "chrome" && <div>Phone header</div>}
                {mode === "simulator" && (
                  <div
                    data-testid="simulator-surface"
                    data-lifecycle="reconnecting"
                    style={{
                      position: "relative",
                      width: 500,
                      height: 160,
                      background: "#111",
                    }}
                  >
                    <button
                      data-testid="simulator-frame"
                      style={{
                        position: "absolute",
                        inset: 0,
                        width: "100%",
                        height: "100%",
                      }}
                    >
                      Simulator frame
                    </button>
                    <div
                      data-testid="simulator-surface-overlay"
                      style={{
                        position: "absolute",
                        inset: 0,
                        zIndex: 1,
                        pointerEvents: "none",
                        visibility: overlayVisible ? "visible" : "hidden",
                        background: "rgb(0 0 0 / 75%)",
                        color: "white",
                      }}
                    >
                      Reconnecting
                    </div>
                    {occluded ? (
                      <div
                        data-testid="unrelated-occluder"
                        style={{
                          position: "absolute",
                          inset: 0,
                          zIndex: 2,
                          background: "white",
                        }}
                      />
                    ) : null}
                  </div>
                )}
                {mode === "wrong" && (
                  <div data-row-key="other">
                    <span data-chat-find-unit>Wrong synthetic row</span>
                  </div>
                )}
                {mode === "text" && (
                  <div data-row-key="wanted">
                    <span data-chat-find-unit>Synthetic readable text</span>
                  </div>
                )}
                {mode === "receipt" && (
                  <div data-row-key="receipt-row">
                    <span data-block-id="sender-card">
                      <span data-chat-find-unit>Projected sender card</span>
                    </span>
                  </div>
                )}
                {mode === "long" && (
                  <div ref={longRow} style={{ height: 200, overflow: "auto" }}>
                    <div
                      data-row-key="wanted"
                      style={{ height: 1400, position: "relative" }}
                    >
                      <span
                        data-chat-find-unit
                        style={{ position: "absolute", top: 0 }}
                      >
                        Overscanned prefix
                      </span>
                      <span
                        data-chat-find-unit
                        style={{ position: "absolute", top: 750 }}
                      >
                        Visible long target text
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </TileFindScope>
          </PaneSurfaceActivityContext.Provider>
        </div>
      </div>
    </main>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
createRoot(root).render(<Fixture />);
