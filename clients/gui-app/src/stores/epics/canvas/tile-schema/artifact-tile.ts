import type { z } from "zod";
import { htmlArtifactVersionSelectionSchema } from "@traycer/protocol/host/epic/html-artifact-versions";
import { fileArtifactVersionSchema } from "@traycer/protocol/host/epic/file-artifact-versions";
/**
 * Schema for artifact-backed (`EpicArtifactRef`) and renderer-local
 * terminal (`EpicTerminalRef`) / file-preview (`WorkspaceFileRef`) tiles -
 * together `EpicNodeRef`. The schema objects differ only in
 * `isRecordBacked`: chat / agents / collab docs are Y.Doc-backed;
 * terminal / workspace-file are not.
 */
import type { DesktopJsonValue } from "@/lib/windows/types";
import { providerIdSchema } from "@traycer/protocol/host/provider-schemas";
import { DEFAULT_TERMINAL_TITLE } from "@/lib/terminals/terminal-title";
import {
  WORKSPACE_FILE_TAB_KIND,
  isRecordBackedEpicNodeKind,
  type EpicArtifactRef,
  type LegacyEpicTerminalEvidence,
  type EpicNodeRef,
  type EpicTerminalRef,
  type WorkspaceFileRef,
  type TerminalTitleSource,
} from "../types";
import type { TileSchema } from "./index";
import { parseChatModelLook } from "./chat-model-look";
import { parseChatMarkField, serializeChatMarkField } from "./chat-tile-mark";
import { readTileInstanceId } from "./instance-id";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isDesktopJsonValue(value: unknown): value is DesktopJsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return true;
  }
  if (Array.isArray(value)) return value.every(isDesktopJsonValue);
  return isRecord(value) && Object.values(value).every(isDesktopJsonValue);
}

// `undefined` for every ref written before this field existed, and for every
// ordinary shell tile - both read as "the tile owns this session". Only the
// exact `"provider-login"` marker suppresses the tile's own `terminal.create`.
// `"setup"` skips durable import but may still recreate as an ordinary shell.
// An unrecognized future value degrades to the safe, existing behaviour.
function parseTerminalLifecycleOwner(
  value: unknown,
): EpicTerminalRef["lifecycleOwner"] {
  if (value === "registry" || value === "manager") return value;
  return undefined;
}

function terminalProvenanceFields(
  value: Record<string, unknown>,
): Pick<EpicTerminalRef, "origin" | "originProviderId" | "lifecycleOwner"> {
  const lifecycleOwner = parseTerminalLifecycleOwner(value.lifecycleOwner);
  return {
    origin: parseTerminalOrigin(value.origin),
    originProviderId: parseTerminalOriginProviderId(value.originProviderId),
    ...(lifecycleOwner === undefined ? {} : { lifecycleOwner }),
  };
}

function serializeTerminalProvenance(node: EpicTerminalRef): {
  readonly origin: string | null;
  readonly originProviderId: string | null;
  readonly lifecycleOwner: string | null;
} {
  return {
    origin: node.origin ?? null,
    originProviderId: node.originProviderId ?? null,
    lifecycleOwner: node.lifecycleOwner ?? null,
  };
}

function parseTerminalOrigin(value: unknown): EpicTerminalRef["origin"] {
  if (value === "shell" || value === "provider-login" || value === "setup") {
    return value;
  }
  return undefined;
}

// Only meaningful alongside `origin: "provider-login"`; an id the current
// build does not recognize reads as absent, which degrades to "cannot offer a
// retry" rather than calling the RPC with a provider that does not exist.
function parseTerminalOriginProviderId(
  value: unknown,
): EpicTerminalRef["originProviderId"] {
  const parsed = providerIdSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function parseTerminalTitleSource(
  value: unknown,
  name: string,
): TerminalTitleSource {
  if (value === "manual" || value === "default") return value;
  return name === DEFAULT_TERMINAL_TITLE ? "default" : "manual";
}

function parseLegacyTerminalEvidence(
  value: unknown,
): LegacyEpicTerminalEvidence | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.name !== "string" ||
    typeof value.cwd !== "string" ||
    value.cwd.length === 0
  ) {
    return null;
  }
  const shellCommand =
    typeof value.shellCommand === "string" && value.shellCommand.length > 0
      ? value.shellCommand
      : undefined;
  const shellArgs =
    Array.isArray(value.shellArgs) &&
    value.shellArgs.every((arg) => typeof arg === "string")
      ? value.shellArgs
      : undefined;
  return {
    name: value.name,
    titleSource: parseTerminalTitleSource(value.titleSource, value.name),
    cwd: value.cwd,
    ...(shellCommand === undefined ? {} : { shellCommand }),
    ...(shellArgs === undefined ? {} : { shellArgs }),
  };
}

interface EpicTerminalIdentity {
  readonly id: string;
  readonly instanceId: string;
  readonly name: string;
  readonly hostId: string;
}

function parseEpicTerminalNodeRef(
  value: Record<string, unknown>,
  identity: EpicTerminalIdentity,
): EpicTerminalRef | null {
  if (value.authority === "host") {
    const legacyFallback =
      parseLegacyTerminalEvidence(value.legacyFallback) ??
      parseLegacyTerminalEvidence(value);
    if (legacyFallback === null) return null;
    return {
      id: identity.id,
      instanceId: identity.instanceId,
      type: "terminal",
      name: identity.name,
      hostId: identity.hostId,
      authority: "host",
      legacyFallback,
      ...terminalProvenanceFields(value),
    };
  }
  // Only a genuinely absent discriminator is legacy import evidence. A future
  // authority remains presentation-only and round-trips its raw marker so the
  // current client cannot accidentally claim or rewrite its terminal.
  const compatibleFallback =
    parseLegacyTerminalEvidence(value) ??
    parseLegacyTerminalEvidence(value.legacyFallback);
  if (compatibleFallback === null) return null;
  if (value.authority !== undefined) {
    if (!isDesktopJsonValue(value.authority)) return null;
    return {
      id: identity.id,
      instanceId: identity.instanceId,
      type: "terminal",
      name: identity.name,
      hostId: identity.hostId,
      authority: "unsupported",
      rawAuthority: value.authority,
      legacyFallback: compatibleFallback,
      ...terminalProvenanceFields(value),
    };
  }
  return {
    id: identity.id,
    instanceId: identity.instanceId,
    type: "terminal",
    name: identity.name,
    titleSource: compatibleFallback.titleSource,
    hostId: identity.hostId,
    cwd: compatibleFallback.cwd,
    ...terminalProvenanceFields(value),
  };
}

/** `undefined` for no pin, `null` for a pin that no longer parses. */
function parsePinnedVersion<Version>(
  schema: z.ZodType<Version>,
  value: unknown,
): Version | null | undefined {
  if (value === undefined) return undefined;
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * The version a tile of this kind keeps, or `null` when a pin is there but
 * damaged: a damaged pin must never reopen as a live Latest view.
 */
function parsePinnedVersions(
  value: Record<string, unknown>,
): Pick<EpicArtifactRef, "htmlVersion" | "fileVersion"> | null {
  if (value.type === "html") {
    const htmlVersion = parsePinnedVersion(
      htmlArtifactVersionSelectionSchema,
      value.htmlVersion,
    );
    if (htmlVersion === null) return null;
    return htmlVersion === undefined ? {} : { htmlVersion };
  }
  if (value.type === "file") {
    const fileVersion = parsePinnedVersion(
      fileArtifactVersionSchema,
      value.fileVersion,
    );
    if (fileVersion === null) return null;
    return fileVersion === undefined ? {} : { fileVersion };
  }
  return {};
}

function parseModelLabel(value: unknown): Pick<EpicArtifactRef, "modelLabel"> {
  const modelLabel = parseChatModelLook(value);
  return modelLabel === null ? {} : { modelLabel };
}

function parseChatTileFields(
  value: Record<string, unknown>,
): Pick<
  EpicArtifactRef,
  | "ownerUserId"
  | "localDraftOwnerUserId"
  | "chatMark"
  | "modelLabel"
  | "publicId"
> {
  if (value.type !== "chat") return {};
  return {
    ...(typeof value.publicId === "string" && value.publicId.length > 0
      ? { publicId: value.publicId }
      : {}),
    ...(typeof value.ownerUserId === "string"
      ? { ownerUserId: value.ownerUserId }
      : {}),
    ...(typeof value.localDraftOwnerUserId === "string"
      ? { localDraftOwnerUserId: value.localDraftOwnerUserId }
      : {}),
    ...parseModelLabel(value.modelLabel),
    ...parseChatMarkField(value.chatMark),
  };
}

function serializeModelLabel(
  modelLabel: unknown,
): Readonly<Record<string, DesktopJsonValue>> {
  return isDesktopJsonValue(modelLabel) ? { modelLabel } : {};
}

function serializeChatTileFields(
  node: EpicArtifactRef,
): Readonly<Record<string, DesktopJsonValue>> {
  if (node.type !== "chat") return {};
  return {
    ...(typeof node.publicId === "string" ? { publicId: node.publicId } : {}),
    ...(node.ownerUserId === undefined
      ? {}
      : { ownerUserId: node.ownerUserId }),
    ...(node.localDraftOwnerUserId === undefined
      ? {}
      : { localDraftOwnerUserId: node.localDraftOwnerUserId }),
    ...serializeModelLabel(node.modelLabel),
    ...serializeChatMarkField(node),
  };
}

export function parseEpicNodeRef(value: unknown): EpicNodeRef | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || typeof value.name !== "string") {
    return null;
  }
  if (typeof value.hostId !== "string") {
    return null;
  }
  const instanceId = readTileInstanceId(value.instanceId);
  if (value.type === WORKSPACE_FILE_TAB_KIND) {
    if (
      typeof value.workspacePath !== "string" ||
      value.workspacePath.length === 0 ||
      typeof value.filePath !== "string" ||
      value.filePath.length === 0
    ) {
      return null;
    }
    return {
      id: value.id,
      instanceId,
      type: WORKSPACE_FILE_TAB_KIND,
      name: value.name,
      hostId: value.hostId,
      workspacePath: value.workspacePath,
      filePath: value.filePath,
    };
  }
  if (value.type === "terminal") {
    return parseEpicTerminalNodeRef(value, {
      id: value.id,
      instanceId,
      name: value.name,
      hostId: value.hostId,
    });
  }
  if (!isRecordBackedEpicNodeKind(value.type)) {
    return null;
  }
  const pinned = parsePinnedVersions(value);
  if (pinned === null) return null;
  return {
    id: value.id,
    instanceId,
    type: value.type,
    name: value.name,
    hostId: value.hostId,
    ...pinned,
    ...parseChatTileFields(value),
  };
}

function serializeEpicNodeRef(node: EpicNodeRef): DesktopJsonValue {
  if (node.type === WORKSPACE_FILE_TAB_KIND) {
    return {
      id: node.id,
      instanceId: node.instanceId,
      type: node.type,
      name: node.name,
      hostId: node.hostId,
      workspacePath: node.workspacePath,
      filePath: node.filePath,
    };
  }
  if (node.type === "terminal") {
    if (node.authority === "host") {
      return {
        id: node.id,
        instanceId: node.instanceId,
        type: node.type,
        name: node.name,
        hostId: node.hostId,
        authority: "host",
        // Rollback-only compatibility projection. Released clients require a
        // non-empty top-level cwd and read titleSource from this flat shape.
        // Capable clients never treat either field as semantic authority.
        titleSource: node.legacyFallback.titleSource,
        cwd: node.legacyFallback.cwd,
        legacyFallback: {
          name: node.legacyFallback.name,
          titleSource: node.legacyFallback.titleSource,
          cwd: node.legacyFallback.cwd,
          shellCommand: node.legacyFallback.shellCommand ?? null,
          shellArgs: node.legacyFallback.shellArgs ?? null,
        },
        ...serializeTerminalProvenance(node),
      };
    }
    if (node.authority === "unsupported") {
      return {
        id: node.id,
        instanceId: node.instanceId,
        type: node.type,
        name: node.name,
        hostId: node.hostId,
        authority: node.rawAuthority,
        // Released-reader compatibility only. Current code never promotes
        // these fields to semantic evidence for an unsupported authority.
        titleSource: node.legacyFallback.titleSource,
        cwd: node.legacyFallback.cwd,
        legacyFallback: {
          name: node.legacyFallback.name,
          titleSource: node.legacyFallback.titleSource,
          cwd: node.legacyFallback.cwd,
          shellCommand: node.legacyFallback.shellCommand ?? null,
          shellArgs: node.legacyFallback.shellArgs ?? null,
        },
        ...serializeTerminalProvenance(node),
      };
    }
    return {
      id: node.id,
      instanceId: node.instanceId,
      type: node.type,
      name: node.name,
      titleSource: node.titleSource,
      hostId: node.hostId,
      cwd: node.cwd,
      // Persistence reconstructs a ref field by field and drops anything the
      // serializer does not name, so omitting this here would silently turn
      // every sign-in tile back into a plain shell tile across a reload - the
      // exact failure the marker exists to prevent.
      ...serializeTerminalProvenance(node),
    };
  }
  return {
    id: node.id,
    instanceId: node.instanceId,
    type: node.type,
    name: node.name,
    hostId: node.hostId,
    ...(node.type === "html" && node.htmlVersion !== undefined
      ? { htmlVersion: node.htmlVersion }
      : {}),
    ...serializeChatTileFields(node),
    ...(node.type === "file" && node.fileVersion !== undefined
      ? { fileVersion: node.fileVersion }
      : {}),
  };
}

function parseEpicArtifactRef(value: unknown): EpicArtifactRef | null {
  const ref = parseEpicNodeRef(value);
  return ref !== null &&
    ref.type !== WORKSPACE_FILE_TAB_KIND &&
    ref.type !== "terminal"
    ? ref
    : null;
}

function parseEpicTerminalRef(value: unknown): EpicTerminalRef | null {
  const ref = parseEpicNodeRef(value);
  return ref !== null && ref.type === "terminal" ? ref : null;
}

function parseWorkspaceFileRef(value: unknown): WorkspaceFileRef | null {
  const ref = parseEpicNodeRef(value);
  return ref !== null && ref.type === WORKSPACE_FILE_TAB_KIND ? ref : null;
}

export const recordBackedArtifactTileSchema: TileSchema<EpicArtifactRef> = {
  parse: parseEpicArtifactRef,
  serialize: serializeEpicNodeRef,
  isRecordBacked: true,
};

export const terminalTileSchema: TileSchema<EpicTerminalRef> = {
  parse: parseEpicTerminalRef,
  serialize: serializeEpicNodeRef,
  isRecordBacked: false,
};

export const workspaceFileTileSchema: TileSchema<WorkspaceFileRef> = {
  parse: parseWorkspaceFileRef,
  serialize: serializeEpicNodeRef,
  isRecordBacked: false,
};
