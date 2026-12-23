export type {
  HostPlatformAsset,
  HostPlatformKey,
  HostVersionEntry,
  HostVersionsManifest,
  RegistryClient,
} from "./types";
export type { CreateRegistryClientOptions, RegistryTransport } from "./client";
export { createDefaultRegistryClient, createRegistryClient } from "./client";
export { currentHostPlatformKey } from "./platform-key";
export {
  acquireDownloadSlot,
  releaseDownloadSlot,
  releaseDownloadSlotOwnership,
  refreshDownloadSlotClaim,
} from "./download-cache";
export type {
  AcquireDownloadSlotOptions,
  DownloadSlot,
} from "./download-cache";
export { resolveManifestUrl } from "./manifest-url";
export {
  parseHostVersionsManifest,
  parseHostVersionsManifestWithWarnings,
} from "./manifest-schema";
export type {
  HostVersionsManifestParseResult,
  ManifestParseWarning,
} from "./manifest-schema";
export { parseMinisignSignatureFile, verifyMinisignArchive } from "./minisign";
export { loadTrustedKeys, parseMinisignPublicKey } from "./trusted-keys";
export type { ParsedMinisignPublicKey, TrustedKeySet } from "./trusted-keys";
export type { ParsedMinisignSignature } from "@traycer-clients/shared/release-verify/minisign";
export type {
  VerifyMinisignArchiveOptions,
  VerifyMinisignArchiveResult,
} from "./minisign";
