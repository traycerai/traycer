// Barrel for the chat find surface. The implementation is split into focused
// modules so each has a single reason to change:
//   - chat-find-projection: transcript -> searchable rows/units + unit ids.
//   - chat-find-adapter: search state, match reconciliation, snapshot lifecycle.
//   - chat-find-highlighter: DOM/CSS Custom Highlight range painting + anchors.
// Consumers keep importing from "@/components/chat/chat-find".

export {
  buildChatFindRows,
  buildSubagentChatFindRows,
  threadOpeningFindRow,
  subagentChatFindRowId,
  chatFindSubagentChatTaskUnitId,
  chatFindSubagentChatResultUnitId,
  chatFindMessageContentUnitId,
  chatFindReplyQuoteUnitId,
  chatFindMessageSenderUnitId,
  chatFindOmittedFilesUnitId,
  chatFindAnnotationsUnitId,
  chatFindPrQuotesUnitId,
  chatFindNextStepsUnitId,
  chatFindSegmentUnitId,
  chatFindConnectorLineUnitId,
  chatFindBackgroundCommandUnitId,
  chatFindGoalUnitId,
  chatFindToolImageGalleryUnitId,
  chatFindActivityGroupChildHeaderUnitId,
  chatFindSubagentHeaderUnitId,
  chatFindSubagentBodyUnitId,
  chatFindSubagentResultUnitId,
  chatFindA2ASendBodyUnitId,
  chatFindA2AReceivedBodyUnitId,
  type ChatFindRow,
  type ChatFindUnit,
  type ChatFindUnitReading,
} from "@/components/chat/chat-find-projection";

export {
  chatFindCoverageMessage,
  createChatFindAdapter,
  type ChatFindAdapter,
  type ChatFindLandingOutcome,
  type ChatFindReconcileTarget,
  type ChatFindRevealTarget,
} from "@/components/chat/chat-find-adapter";

export {
  queryMountedChatFindUnit,
  queryMountedChatMessageRoot,
  queryMountedChatMessageRoots,
  queryMountedChatBlock,
} from "@/components/chat/chat-find-highlighter";
