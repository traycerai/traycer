import {
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import {
  commentsListThreadsRequestSchema,
  commentsListThreadsResponseSchema,
  commentsListThreadsResponseSchemaPreAnchor,
  commentsListThreadsResponseSchemaPreCanvasPoint,
  commentsListThreadsResponseSchemaPreHtml,
  commentsListThreadsResponseSchemaPreNoteId,
  commentsListThreadsResponseSchemaPreBesideQuote,
  commentsListThreadsResponseSchemaPreBoardSpot,
  commentsSetThreadStatusRequestSchema,
  commentsSetThreadStatusResponseSchema,
} from "./schemas";

export const commentsListThreadsV10 = defineRpcContract({
  method: "comments.listThreads",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: commentsListThreadsRequestSchema,
  responseSchema: commentsListThreadsResponseSchemaPreHtml,
});

export const commentsSetThreadStatusV10 = defineRpcContract({
  method: "comments.setThreadStatus",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: commentsSetThreadStatusRequestSchema,
  responseSchema: commentsSetThreadStatusResponseSchema,
});

/** 1.1 lists HTML, canvas and file artifacts; 1.0 keeps the four-kind response. */
export const commentsListThreadsV11 = defineRpcContract({
  method: "comments.listThreads",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: commentsListThreadsRequestSchema,
  responseSchema: commentsListThreadsResponseSchemaPreAnchor,
});
export const commentsListThreadsUpgradeV10ToV11 = defineUpgradePath<
  typeof commentsListThreadsV10,
  typeof commentsListThreadsV11
>({
  from: commentsListThreadsV10.schemaVersion,
  to: commentsListThreadsV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** 1.2 adds the anchor data fields; 1.1 keeps its frozen schemas. */
export const commentsListThreadsV12 = defineRpcContract({
  method: "comments.listThreads",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: commentsListThreadsRequestSchema,
  responseSchema: commentsListThreadsResponseSchemaPreCanvasPoint,
});
export const commentsListThreadsUpgradeV11ToV12 = defineUpgradePath<
  typeof commentsListThreadsV11,
  typeof commentsListThreadsV12
>({
  from: commentsListThreadsV11.schemaVersion,
  to: commentsListThreadsV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * 1.3 adds the canvas-point anchor kind, which is response VALUE growth
 * over 1.2's frozen enum: the host projects a point thread to a
 * whole-artifact anchor for pre-1.3 callers.
 */
export const commentsListThreadsV13 = defineRpcContract({
  method: "comments.listThreads",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: commentsListThreadsRequestSchema,
  responseSchema: commentsListThreadsResponseSchemaPreNoteId,
});
export const commentsListThreadsUpgradeV12ToV13 = defineUpgradePath<
  typeof commentsListThreadsV12,
  typeof commentsListThreadsV13
>({
  from: commentsListThreadsV12.schemaVersion,
  to: commentsListThreadsV13.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** 1.4 adds the drawn item a canvas-point anchor is on; 1.3 stays frozen. */
export const commentsListThreadsV14 = defineRpcContract({
  method: "comments.listThreads",
  schemaVersion: { major: 1, minor: 4 } as const,
  requestSchema: commentsListThreadsRequestSchema,
  responseSchema: commentsListThreadsResponseSchemaPreBesideQuote,
});
export const commentsListThreadsUpgradeV13ToV14 = defineUpgradePath<
  typeof commentsListThreadsV13,
  typeof commentsListThreadsV14
>({
  from: commentsListThreadsV13.schemaVersion,
  to: commentsListThreadsV14.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** 1.5 adds the words beside the quote of an artifact anchor; 1.4 stays frozen. */
export const commentsListThreadsV15 = defineRpcContract({
  method: "comments.listThreads",
  schemaVersion: { major: 1, minor: 5 } as const,
  requestSchema: commentsListThreadsRequestSchema,
  responseSchema: commentsListThreadsResponseSchemaPreBoardSpot,
});
export const commentsListThreadsUpgradeV14ToV15 = defineUpgradePath<
  typeof commentsListThreadsV14,
  typeof commentsListThreadsV15
>({
  from: commentsListThreadsV14.schemaVersion,
  to: commentsListThreadsV15.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** 1.6 adds the board a canvas-point anchor is on; 1.5 stays frozen. */
export const commentsListThreadsV16 = defineRpcContract({
  method: "comments.listThreads",
  schemaVersion: { major: 1, minor: 6 } as const,
  requestSchema: commentsListThreadsRequestSchema,
  responseSchema: commentsListThreadsResponseSchema,
});
export const commentsListThreadsUpgradeV15ToV16 = defineUpgradePath<
  typeof commentsListThreadsV15,
  typeof commentsListThreadsV16
>({
  from: commentsListThreadsV15.schemaVersion,
  to: commentsListThreadsV16.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});
