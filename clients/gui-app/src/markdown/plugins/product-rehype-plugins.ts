import type { Pluggable, PluggableList } from "unified";
import { rehypeBracketedHostLinks } from "./rehype-bracketed-host-links";
import { rehypeCustomMermaid } from "./rehype-custom-mermaid";
import { rehypeCustomWireframe } from "./rehype-custom-wireframe";
import { rehypeRootFileLinks } from "./rehype-root-file-links";
import { rehypeTraycerAgentReferences } from "./rehype-traycer-agent-references";
import {
  rehypeStreamingTailTraycerArtifactReferences,
  rehypeTraycerArtifactReferences,
  type StreamingTailCarry,
} from "./rehype-traycer-artifact-references";
import { rehypeTraycerChat } from "./rehype-traycer-chat";
import { rehypeTraycerEpic } from "./rehype-traycer-epic";
import { rehypeTraycerSpec } from "./rehype-traycer-spec";
import { rehypeTraycerTicket } from "./rehype-traycer-ticket";

// Product rehype plugins only. Tailmark already runs rehype-raw, sanitize, and
// its marker policy; do not re-register GFM / disable-indented-code (built-in).
// Intentionally no Tailmark `repairs` for next-steps - custom repairs force the
// full-document repair path, and TextSegment peels next-steps before render.
const PRODUCT_REHYPE_PLUGINS: PluggableList = [
  rehypeBracketedHostLinks,
  rehypeRootFileLinks,
  rehypeCustomMermaid,
  rehypeCustomWireframe,
  rehypeTraycerChat,
  rehypeTraycerEpic,
  rehypeTraycerSpec,
  rehypeTraycerTicket,
];

/** Everything a body's HTML goes through, `surfacePlugins` being its surface's own. */
export function markdownRehypePlugins(
  surfacePlugins: PluggableList | null,
): PluggableList {
  return surfacePlugins === null
    ? PRODUCT_REHYPE_PLUGINS
    : [...PRODUCT_REHYPE_PLUGINS, ...surfacePlugins];
}

// Artifact paths first: they carry UUIDs that the agent-reference pass would
// otherwise chip as standalone ids. Shared by `AgentReferenceMarkdown` and
// boundary-row speech projection so both recognize the same tokens.
export const AGENT_REFERENCE_REHYPE_PLUGINS: PluggableList = [
  rehypeTraycerArtifactReferences,
  rehypeTraycerAgentReferences,
];

/**
 * Replaces `rehypeTraycerArtifactReferences` with an instance carrying
 * `tailCarry` for the single active streaming block; returns `plugins`
 * unchanged when the artifact-reference plugin is not in `plugins`.
 */
export function withStreamingArtifactTailCarry(
  plugins: PluggableList,
  tailCarry: StreamingTailCarry,
): PluggableList {
  if (!plugins.includes(rehypeTraycerArtifactReferences)) {
    return plugins;
  }
  return plugins.map((entry): Pluggable =>
    entry === rehypeTraycerArtifactReferences
      ? [rehypeStreamingTailTraycerArtifactReferences, { tailCarry }]
      : entry,
  );
}
