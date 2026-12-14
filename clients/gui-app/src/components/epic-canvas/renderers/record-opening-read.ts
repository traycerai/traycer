import type {
  OpenViewCut,
  OpenViewMaterial,
} from "@traycer/protocol/host/open-view";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import type { SelectedPaneProps } from "../opening/selected-pane";
import { recordOpeningResource } from "./record-opening-resource";

type Material = Extract<
  OpenViewMaterial,
  { kind: "artifact" | "blank" | "deleted" }
>;
export class InstalledRecord {
  constructor(readonly material: Material) {}
}

// Check the complete entry point again against the installed task snapshot.
// A read receipt for a previous head is never evidence for a newer head.
export async function stageRecordRead(
  pane: SelectedPaneProps,
  handle: OpenEpicStoreHandle | null,
) {
  const { pendingRead, readId, epicId } = pane;
  if (!pendingRead || (handle && handle.epicId !== epicId)) return null;
  const { material, read } = pendingRead;
  if (
    read.manifestId !== null ||
    readId !== read.readId ||
    read.cut.window !== 0 ||
    !/^[a-f0-9]{64}$/u.test(read.cut.revision)
  )
    return null;
  if (material.kind === "deleted")
    return stageDeleted(pane, material, read.cut);
  if (!handle) return null;
  if (material.kind === "blank") return stageBlank(pane, material, read.cut);
  if (material.kind === "artifact")
    return stageObject(pane, handle, material, read.cut);
  return null;
}

function stageBlank(
  pane: SelectedPaneProps,
  material: Extract<Material, { kind: "blank" }>,
  cut: OpenViewCut,
) {
  return pane.node.type === "blank" &&
    pane.request.resource.kind === "blank" &&
    pane.request.paneId === pane.node.instanceId &&
    cut.anchor === "blank" &&
    cut.empty
    ? new InstalledRecord(material)
    : null;
}

function stageDeleted(
  pane: SelectedPaneProps,
  material: Extract<Material, { kind: "deleted" }>,
  cut: OpenViewCut,
) {
  const {
    node,
    request: { resource },
    epicId,
  } = pane;
  if (
    node.type !== "deleted-artifacts" ||
    node.epicId !== epicId ||
    resource.kind !== "deleted" ||
    cut.anchor !== "deleted" ||
    cut.empty !== !material.text ||
    (!material.text && material.truncated) ||
    new TextEncoder().encode(material.text).byteLength > 49152
  )
    return null;
  return new InstalledRecord(material);
}

type Entry = Extract<Material, { kind: "artifact" }>;
async function verifiedBytes(material: Entry) {
  if (material.text === null) return true;
  if (material.byteLength > 2 * 1024 * 1024) return false;
  const image = /^image\/(png|jpeg|webp)$/u.test(material.mediaType);
  if (
    !image &&
    !material.mediaType.startsWith("text/") &&
    !/^application\/(json|xml)$/u.test(material.mediaType)
  )
    return false;
  const bytes = image
    ? Uint8Array.from(atob(material.text), (c) => c.charCodeAt(0))
    : new TextEncoder().encode(material.text);
  if (bytes.length !== material.byteLength) return false;
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  if (
    Array.from(new Uint8Array(hash), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("") !== material.sha256
  )
    return false;
  return true;
}

async function stageObject(
  pane: SelectedPaneProps,
  handle: OpenEpicStoreHandle,
  material: Entry,
  cut: OpenViewCut,
) {
  const {
    node,
    request: { resource },
  } = pane;
  const selection = recordOpeningResource(node);
  if (
    resource.kind !== "artifact" ||
    !resource.read ||
    (node.type !== "file" && node.type !== "html") ||
    resource.artifactId !== node.id ||
    cut.anchor !== node.id ||
    selection?.kind !== "artifact" ||
    resource.target !== selection.target ||
    cut.empty !== (material.text !== null && material.byteLength === 0)
  )
    return null;
  if (!(await verifiedBytes(material))) return null;
  return selectedEntry(handle, node, resource.target, material);
}

function selectedEntry(
  handle: OpenEpicStoreHandle,
  node: EpicArtifactRef,
  target: string | null,
  material: Entry,
) {
  const pin =
    node.type === "file"
      ? node.fileVersion?.object
      : node.htmlVersion?.manifest.files[node.htmlVersion.entryPath];
  if (target !== null && !pin) return null;
  return matchesSnapshot(handle, node, pin, material);
}

function matchesSnapshot(
  handle: OpenEpicStoreHandle,
  node: { id: string; type: string },
  pin: Pick<Entry, "sha256" | "byteLength" | "mediaType"> | undefined,
  material: Entry,
) {
  const { id, type: kind } = node;
  const { byId } = handle.store.getState().artifacts;
  if (!Object.hasOwn(byId, id)) return null;
  const entry = byId[id];
  if (kind !== entry.kind) return null;
  const path =
    entry.layout === "file"
      ? (entry.relativePath ?? entry.folderName)
      : "index.html";
  const ref =
    pin ?? (entry.kind === "file" ? entry.object : entry.head?.files[path]);
  return ref?.sha256 === material.sha256 &&
    ref.mediaType === material.mediaType &&
    ref.byteLength === material.byteLength
    ? new InstalledRecord(material)
    : null;
}
