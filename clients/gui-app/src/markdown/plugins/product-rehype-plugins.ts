import type { PluggableList } from "unified";
import { rehypeBotMentions } from "./rehype-bot-mentions";
import { rehypeBracketedHostLinks } from "./rehype-bracketed-host-links";
import { rehypeCustomMermaid } from "./rehype-custom-mermaid";
import { rehypeCustomWireframe } from "./rehype-custom-wireframe";
import { rehypeTraycerAgentReferences } from "./rehype-traycer-agent-references";
import { rehypeTraycerArtifactReferences } from "./rehype-traycer-artifact-references";
import { rehypeTraycerChat } from "./rehype-traycer-chat";
import { rehypeTraycerEpic } from "./rehype-traycer-epic";
import { rehypeTraycerSpec } from "./rehype-traycer-spec";
import { rehypeTraycerTicket } from "./rehype-traycer-ticket";

// Product rehype plugins only. Tailmark already runs rehype-raw, sanitize, and
// its marker policy; do not re-register GFM / disable-indented-code (built-in).
// Intentionally no Tailmark `repairs` for next-steps - custom repairs force the
// full-document repair path, and TextSegment peels next-steps before render.
export const PRODUCT_REHYPE_PLUGINS: PluggableList = [
  rehypeBracketedHostLinks,
  rehypeCustomMermaid,
  rehypeCustomWireframe,
  rehypeTraycerChat,
  rehypeTraycerEpic,
  rehypeTraycerSpec,
  rehypeTraycerTicket,
];

// Mentions and artifact paths first: both carry UUIDs that the agent-reference
// pass would otherwise chip as standalone ids. Shared by `AgentReferenceMarkdown`
// and boundary-row speech projection so both recognize the same tokens.
export const AGENT_REFERENCE_REHYPE_PLUGINS: PluggableList = [
  rehypeBotMentions,
  rehypeTraycerArtifactReferences,
  rehypeTraycerAgentReferences,
];
