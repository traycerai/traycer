import { use } from "react";
import { ChatWorkspaceRootsContext } from "@/components/chat/chat-workspace-roots-context";
import { splitWorkspacePrefixes } from "./tool-row-display";

/**
 * Text whose paths under the chat's folders are drawn from the folder on. The
 * hidden part stays in the DOM: a screen reader and a copy get the whole path,
 * and find paints what its index counted.
 */
export function ShortPathText(props: { readonly text: string }) {
  const roots = use(ChatWorkspaceRootsContext);
  return splitWorkspacePrefixes(props.text, roots).map((part) =>
    part.hidden ? (
      <span key={part.offset} className="sr-only">
        {part.text}
      </span>
    ) : (
      part.text
    ),
  );
}
