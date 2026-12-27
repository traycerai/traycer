import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import { renderFencedBlock } from "../shared/markdown-fence-serializer";

export const ArtifactCodeBlock = CodeBlockLowlight.extend({
  renderMarkdown(node, helpers, context) {
    const language: unknown = node.attrs?.language;
    if (language !== "mermaid" && language !== "wireframe")
      return this.parent?.(node, helpers, context) ?? "";
    return renderFencedBlock(
      language,
      node.content?.map((child) => child.text ?? "").join("") ?? "",
    );
  },
});
