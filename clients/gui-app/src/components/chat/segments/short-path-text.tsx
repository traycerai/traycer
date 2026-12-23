import { use } from "react";
import { ChatWorkspaceRootsContext } from "@/components/chat/chat-workspace-roots-context";
import { FIND_TEXT_ATTR } from "@/lib/find-engine/find-blocks";
import { hiddenPathPrefixLength } from "./tool-row-display";

/**
 * A path drawn from the chat's folder on. The rest stays in the DOM for a
 * screen reader and a copy, and find matches the whole path on the drawn part.
 */
export function ShortPathText(props: { readonly path: string }) {
  const { path } = props;
  const hidden = hiddenPathPrefixLength(path, use(ChatWorkspaceRootsContext));
  if (hidden === 0) return path;
  return (
    <>
      <span className="sr-only">{path.slice(0, hidden)}</span>
      <span {...{ [FIND_TEXT_ATTR]: path }}>{path.slice(hidden)}</span>
    </>
  );
}
