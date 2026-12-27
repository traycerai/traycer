import type { IStreamSession } from "@traycer/protocol/host-transport/stream-session";
import { CANVAS_SUBSCRIBE_NUMBERED_EDITS_MINOR } from "@traycer/protocol/host/epic/canvas-subscribe";
import type { CanvasLayoutSnapshot } from "@traycer/protocol/persistence/epic/canvas-layout";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import type { CanvasArtifactFixture } from "./canvas-surface-context";
import { RecordsCanvasLayoutStore } from "./records-canvas-layout-store";

/**
 * The canvas on a server that sends it once and answers no edit. The store
 * shows unanswered edits on top, so every change stays until the page closes.
 */
export function proofCanvasSession(
  artifactId: string,
  layout: CanvasLayoutSnapshot,
): IStreamSession {
  return {
    sendClientFrame: () => undefined,
    onServerFrame: (handler) =>
      handler(
        {
          kind: "snapshot",
          hasBinaryPayload: false,
          artifactId,
          snapshot: layout,
          canUndo: false,
          canRedo: false,
          revision: 1,
          byteLength: 0,
          tooLarge: false,
          readOnly: false,
          position: 1,
          answeredEditSeq: 0,
          savedEditSeq: 0,
          restoreEpoch: "canvas-proof",
        },
        null,
      ),
    onStatusChange: () => undefined,
    requestReconnect: () => undefined,
    hasSentOpenRequest: () => true,
    getNegotiatedSchemaVersion: () => ({
      major: 1,
      minor: CANVAS_SUBSCRIBE_NUMBERED_EDITS_MINOR,
    }),
    close: () => undefined,
  };
}

export function openProofCanvas(
  artifactId: string,
  layout: CanvasLayoutSnapshot,
): RecordsCanvasLayoutStore {
  const session = proofCanvasSession(artifactId, layout);
  const store = new RecordsCanvasLayoutStore("canvas-proof", artifactId);
  store.setPeer({
    hostId: "canvas-proof",
    client: { subscribeWithParamsProvider: () => session },
  });
  return store;
}

export interface CanvasProofFixture {
  readonly artifact: ArtifactProjection;
  readonly layout: CanvasLayoutSnapshot;
  readonly binding: Omit<CanvasArtifactFixture, "store">;
}
export function createCanvasProofFixture(): CanvasProofFixture {
  const artifactId = "canvas-surface-proof";
  const files: Record<string, ArtifactObjectRef> = {};
  const blobs = new Map<string, Uint8Array>();
  const boards: Record<string, CanvasLayoutSnapshot["boards"][string]> = {};
  const encoder = new TextEncoder();
  for (let index = 0; index < 12; index++) {
    const path = `boards/screen-${index + 1}.html`;
    const title =
      ["Welcome", "Choose a project"].at(index) ?? `Screen ${index + 1}`;
    const html = `<!doctype html><html><head><style>body{margin:0;padding:32px;font-family:var(--font-sans);color:var(--color-text-primary);background:var(--color-background-primary)}h1{font-size:32px}button{font:inherit;padding:12px 18px;border-radius:8px;border:1px solid currentColor;background:transparent;color:inherit}p{line-height:1.6;color:var(--color-text-secondary)}section{padding-top:24px}</style></head><body><p>Project flow</p><h1>${title}</h1><p>A place to gather ideas and turn them into something useful.</p><section><button id="next">Continue</button><p id="result">Ready when you are.</p></section><script>let count=0;document.getElementById('next').onclick=()=>document.getElementById('result').textContent='Clicked '+(++count)+' times';</script></body></html>`;
    const bytes = encoder.encode(html);
    const sha256 = String(index + 1).padStart(64, "0");
    blobs.set(sha256, bytes);
    files[path] = {
      sha256,
      byteLength: bytes.length,
      mediaType: "text/html",
      status: "local-only",
    };
    boards[path] = {
      x: (index % 4) * 560,
      y: Math.floor(index / 4) * 520,
      w: 480,
      h: 380,
      title,
      page: index < 10 ? "flow" : "details",
      is_interactive: index === 1,
      pos: String(index).padStart(2, "0"),
    };
  }
  const svg = encoder.encode(
    '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120"><rect width="200" height="120" rx="12" fill="#546e7a"/><circle cx="100" cy="60" r="30" fill="#fff"/></svg>',
  );
  const sha256 = "f".repeat(64);
  blobs.set(sha256, svg);
  files["assets/image.svg"] = {
    sha256,
    byteLength: svg.length,
    mediaType: "image/svg+xml",
    status: "local-only",
  };
  const layout: CanvasLayoutSnapshot = {
    v: 1,
    title: "Project flow",
    pages: [
      { id: "flow", name: "Flow", pos: "0" },
      { id: "details", name: "Details", pos: "1" },
    ],
    boards,
    notes: {
      title: {
        type: "title",
        x: 0,
        y: -150,
        w: 500,
        h: 70,
        text: "From idea to project",
      },
      sticky: {
        type: "sticky",
        x: -260,
        y: 30,
        w: 200,
        h: 160,
        text: "Keep the first step simple.",
      },
      arrow: {
        type: "arrow",
        x: 480,
        y: 180,
        x2: 560,
        y2: 180,
        w: 80,
        h: 12,
      },
      image: {
        type: "image",
        x: -260,
        y: 250,
        w: 200,
        h: 120,
        src: "assets/image.svg",
        text: "Reference",
      },
    },
    order: Object.keys(boards),
    extra: {},
  };
  const artifact: ArtifactProjection = {
    id: artifactId,
    kind: "canvas",
    title: "Project flow",
    layout: "folder",
    folderName: "canvas-proof",
    parentId: null,
    artifactRoomId: "proof-room",
    createdAt: 0,
    updatedAt: 0,
    status: null,
    createdManually: false,
    head: { files, capturedAt: 0 },
  };
  return {
    artifact,
    layout,
    binding: {
      treePath: "canvas-proof",
      user: { name: "You", color: "#14b8a6" },
      resolveOutsideReference: () => null,
      readSpan: (hash, offset, length, signal) => {
        signal.throwIfAborted();
        const bytes = blobs.get(hash);
        if (bytes === undefined)
          return Promise.resolve({ unavailable: "missing" });
        return Promise.resolve({
          bytes: bytes.slice(offset, offset + length),
          totalBytes: bytes.length,
          mediaType: hash === sha256 ? "image/svg+xml" : "text/html",
        });
      },
    },
  };
}
