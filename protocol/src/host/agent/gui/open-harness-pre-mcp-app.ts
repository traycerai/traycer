/** The released 1.22 record bodies: open harness ids, before MCP App stamps. */
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  approvalBlockSchemaPreRequest,
  artifactOperationBlockSchemaPreHtml,
  autonomousResumeBlockSchemaPreConversationMessage,
  commandBlockSchema,
  compactionBlockSchemaPreNotApplied,
  errorBlockSchema,
  fileChangeBlockSchemaPreRequest,
  interviewBlockSchemaPreOutsideConversations,
  reasoningBlockSchema,
  subAgentBlockSchema,
  todoBlockSchema,
  toolCallBlockSchemaPreMcpApp,
} from "@traycer/protocol/persistence/epic/content-blocks";
import { assistantMessageSchemaPreMcpApp } from "@traycer/protocol/persistence/epic/messages";
import {
  openAgentSenderSchema,
  openPlanBlockSchema,
  openSteerBlockSchema,
  openTextBlockSchemaPreExternalReply,
  openUserMessageSchemaPreConversation,
} from "@traycer/protocol/persistence/epic/open-harness-records";

const openContentBlockSchemaPreMcpApp = lazySchema(() =>
  z.discriminatedUnion("type", [
    openTextBlockSchemaPreExternalReply,
    reasoningBlockSchema,
    toolCallBlockSchemaPreMcpApp,
    fileChangeBlockSchemaPreRequest,
    commandBlockSchema,
    subAgentBlockSchema,
    approvalBlockSchemaPreRequest,
    todoBlockSchema,
    openPlanBlockSchema,
    errorBlockSchema,
    compactionBlockSchemaPreNotApplied,
    autonomousResumeBlockSchemaPreConversationMessage,
    openSteerBlockSchema,
    interviewBlockSchemaPreOutsideConversations,
    artifactOperationBlockSchemaPreHtml,
  ]),
);
const openAssistantMessageSchemaPreMcpApp = lazySchema(() =>
  assistantMessageSchemaPreMcpApp.extend({
    sender: openAgentSenderSchema,
    blocks: z.array(openContentBlockSchemaPreMcpApp),
  }),
);
// The user arm is the pre-conversation freeze: `1.22` predates `1.25`'s
// `conversationRequest` key as it predates the MCP App stamps.
export const openMessageSchemaPreMcpApp = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchemaPreConversation,
    openAssistantMessageSchemaPreMcpApp,
  ]),
);
