import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { FileArtifactVersion } from "@traycer/protocol/host/epic/file-artifact-versions";
import {
  htmlArtifactVersionIdentity,
  type HtmlArtifactVersionSelection,
} from "@traycer/protocol/host/epic/html-artifact-versions";

export function htmlVersionTarget(pin: HtmlArtifactVersionSelection): string {
  const digest = bytesToHex(
    sha256(utf8ToBytes(htmlArtifactVersionIdentity(pin))),
  );
  return "html:" + (pin.versionNumber ?? 0) + ":" + digest;
}

export function fileVersionTarget(pin: FileArtifactVersion): string {
  return "file:" + pin.versionNumber + ":" + pin.id;
}
