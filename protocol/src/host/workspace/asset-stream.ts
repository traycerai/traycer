/**
 * workspace.streamAsset shares the frozen readFile paths. The client
 * checks extensions before opening. The host still checks containment,
 * extension, size and content (magic bytes or an SVG root). Apply pixel
 * limits when image dimensions are known. Send assetError on mismatch
 * without partial bytes. Streams lack a registry fallback, so the client
 * shows a binary placeholder for an unknown method.
 */
import { z } from "zod";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  assetStreamClientFrameSchema,
  assetStreamServerFrameSchema,
  assetStreamServerFrameSchemaV11,
  assetStreamServerFrameSchemaV12,
} from "@traycer/protocol/host/asset-stream-schemas";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

export const workspaceStreamAssetOpenRequestSchema = lazySchema(() =>
  z.object({
    workspacePath: z.string(),
    filePath: z.string(),
  }),
);
export type WorkspaceStreamAssetOpenRequest = z.infer<
  typeof workspaceStreamAssetOpenRequestSchema
>;

export const workspaceStreamAssetV10 = defineStreamRpcContract({
  method: "workspace.streamAsset",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: workspaceStreamAssetOpenRequestSchema,
  serverFrameSchema: assetStreamServerFrameSchema,
  clientFrameSchema: assetStreamClientFrameSchema,
});

/**
 * Keep separate frame schemas because released shapes are compared literally.
 * PDF requires 1.1. On 1.0 send assetError "not-image" instead of the new
 * media type. Document headers have both width and height null.
 */
export const workspaceStreamAssetV11 = defineStreamRpcContract({
  method: "workspace.streamAsset",
  schemaVersion: { major: 1, minor: 1 } as const,
  openRequestSchema: workspaceStreamAssetOpenRequestSchema,
  serverFrameSchema: assetStreamServerFrameSchemaV11,
  clientFrameSchema: assetStreamClientFrameSchema,
});

/**
 * DOCX requires 1.2. On earlier streams send assetError "not-image". As for
 * PDF, check magic bytes without parsing on the host and send null dimensions.
 */
export const workspaceStreamAssetV12 = defineStreamRpcContract({
  method: "workspace.streamAsset",
  schemaVersion: { major: 1, minor: 2 } as const,
  openRequestSchema: workspaceStreamAssetOpenRequestSchema,
  serverFrameSchema: assetStreamServerFrameSchemaV12,
  clientFrameSchema: assetStreamClientFrameSchema,
});
