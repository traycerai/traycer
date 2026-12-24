import type { HtmlArtifactVersion } from "@traycer/protocol/host/epic/html-artifact-versions";
import type { ToolCallArtifactStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  EpicReadArtifactObjectRequest,
  EpicReadArtifactObjectResponse,
} from "@traycer/protocol/host/epic/artifact-objects";
import type {
  ReadChatAttachmentRequest,
  ReadChatAttachmentResponse,
} from "@traycer/protocol/host/epic/chat-attachment";
import type {
  ChatAttachmentReadClient,
  ChatAttachmentScopeValue,
} from "@/components/chat/chat-attachment-scope-context";

/** What the artifact row's suites share: the stamped turn, its chat scope and its saved versions. */
export const STAMP_SHA = "a".repeat(64);
export const HEAD_SHA = "b".repeat(64);
export const OTHER_SHA = "c".repeat(64);
export const UNKNOWN_SHA = "d".repeat(64);
export const ARTIFACT_ID = "art-1";

export const STAMP: ToolCallArtifactStamp = {
  artifactId: ARTIFACT_ID,
  title: "My Artifact",
  manifest: {
    files: {
      "index.html": {
        sha256: STAMP_SHA,
        byteLength: 100,
        mediaType: "text/html",
      },
    },
    capturedAt: 1_000,
  },
  originChatId: "chat-1",
};

function isArtifactObjectRequest(
  params: EpicReadArtifactObjectRequest | ReadChatAttachmentRequest,
): params is EpicReadArtifactObjectRequest {
  return "sha256" in params;
}

type ArtifactObjectResponder = (
  params: EpicReadArtifactObjectRequest,
  signal: AbortSignal | undefined,
) => Promise<EpicReadArtifactObjectResponse>;

export function makeArtifactReadClient(
  respond: ArtifactObjectResponder,
): ChatAttachmentReadClient {
  function requestWithSignal(
    method: "epic.readArtifactObject",
    params: EpicReadArtifactObjectRequest,
    signal: AbortSignal | undefined,
  ): Promise<EpicReadArtifactObjectResponse>;
  function requestWithSignal(
    method: "epic.readChatAttachment",
    params: ReadChatAttachmentRequest,
    signal: AbortSignal | undefined,
  ): Promise<ReadChatAttachmentResponse>;
  function requestWithSignal(
    method: "epic.readArtifactObject" | "epic.readChatAttachment",
    params: EpicReadArtifactObjectRequest | ReadChatAttachmentRequest,
    signal: AbortSignal | undefined,
  ): Promise<EpicReadArtifactObjectResponse | ReadChatAttachmentResponse> {
    if (
      method === "epic.readArtifactObject" &&
      isArtifactObjectRequest(params)
    ) {
      return respond(params, signal);
    }
    return Promise.reject(
      new Error(`Unexpected request in this test: ${method}`),
    );
  }
  return {
    requestWithSignal,
    requestWithSignalRequiringHostMethodVersion() {
      return Promise.reject(
        new Error("Unexpected attachment read in artifact row test"),
      );
    },
  };
}

export const SCOPE_BASE = {
  epicId: "epic-1",
  chatId: "chat-1",
  hostId: "host-1",
  servingHostId: "host-1",
  computerOutOfReach: false,
  hostVersion: "1.30.0",
};

export function scopeWithClient(
  client: ChatAttachmentReadClient | null,
): ChatAttachmentScopeValue {
  return { ...SCOPE_BASE, client };
}

export function savedVersion(
  versionNumber: number,
  sha256: string,
  byteLength: number,
  capturedAt: number,
): HtmlArtifactVersion {
  return {
    id: sha256,
    versionNumber,
    entryPath: "index.html",
    manifest: {
      files: {
        "index.html": { sha256, byteLength, mediaType: "text/html" },
      },
      capturedAt,
    },
  };
}
