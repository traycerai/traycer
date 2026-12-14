import {
  AssetStreamClient,
  type AssetStreamFailure,
  type AssetStreamHeader,
} from "@traycer-clients/shared/host-transport/asset-stream-client";
import { WORKSPACE_ASSET_TARGET } from "@traycer/protocol/host/open-view-machine";
import type { PanePreparation } from "@/components/epic-canvas/opening/selected-pane";
import type { WorkspaceFileRef } from "@/stores/epics/canvas/types";

type AssetResult =
  | { readonly header: AssetStreamHeader; readonly bytes: Uint8Array }
  | { readonly failure: AssetStreamFailure };

export class WorkspaceOpeningAsset {
  constructor(
    readonly data:
      | { readonly header: AssetStreamHeader; readonly url: string }
      | { readonly failure: AssetStreamFailure },
  ) {}
}

async function assetDigest(bytes: ArrayBuffer) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

export function prepareWorkspaceAsset(
  props: PanePreparation<WorkspaceFileRef>,
): void {
  const { node, client, binding, opening, signal, fail } = props;
  let result: AssetResult | null = null;
  let confirming = false;
  const stream = new AssetStreamClient({
    wsStreamClient: client,
    method: "workspace.streamAsset",
    params: {
      workspacePath: node.workspacePath,
      filePath: node.filePath,
      opening: binding,
    },
    callbacks: {
      onHeader: () => {},
      onReady: (header, bytes) => {
        result = { header, bytes };
      },
      onFailure: (failure) => {
        if (
          failure.reason === "interrupted" ||
          failure.reason === "fatal" ||
          failure.reason === "unsupported-method" ||
          failure.reason === "length-mismatch"
        ) {
          fail();
          return;
        }
        result = { failure };
      },
    },
    onOpeningConfirmed: (frame) => {
      if (confirming || signal.aborted || !opening.permits()) return;
      if (
        !result ||
        frame.cut.anchor !== WORKSPACE_ASSET_TARGET ||
        frame.cut.window !== 0 ||
        frame.binding.attemptId !== binding.attemptId ||
        frame.binding.viewId !== binding.viewId ||
        frame.subscriberId !== props.subscriberId ||
        frame.readId !== null
      ) {
        fail();
        return;
      }
      confirming = true;
      const material = result;
      void verifyAsset(material, frame.cut).then(
        (payload) => {
          if (!payload) {
            if (!signal.aborted) fail();
            return;
          }
          if (signal.aborted || !opening.permits()) {
            if ("url" in payload.data) URL.revokeObjectURL(payload.data.url);
            return;
          }
          const { data } = payload;
          if ("url" in data)
            signal.addEventListener(
              "abort",
              () => URL.revokeObjectURL(data.url),
              { once: true },
            );
          result = null;
          opening.confirmApplied(frame, (confirmed) =>
            props.apply(props.subscriberId, confirmed.cut, payload),
          );
        },
        () => {
          if (!signal.aborted) fail();
        },
      );
    },
  });
  if (signal.aborted) stream.close();
  else signal.addEventListener("abort", () => stream.close(), { once: true });
}

async function verifyAsset(
  material: AssetResult,
  cut: { readonly revision: string; readonly empty: boolean },
) {
  if ("failure" in material) {
    if (cut.empty || cut.revision !== `asset-error:${material.failure.reason}`)
      return null;
    return new WorkspaceOpeningAsset({ failure: material.failure });
  }
  const { header, bytes } = material;
  const buffer = new Uint8Array(bytes).buffer;
  if (
    cut.empty !== (bytes.byteLength === 0) ||
    cut.revision !== header.contentIdentity ||
    (await assetDigest(buffer)) !== cut.revision
  )
    return null;
  return new WorkspaceOpeningAsset({
    header,
    url: URL.createObjectURL(new Blob([buffer], { type: header.mediaType })),
  });
}
