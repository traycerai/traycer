// Import chat find through "@/components/chat/chat-find".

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
