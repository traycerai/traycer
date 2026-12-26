import type { AnchoredCommentDraft } from "@/stores/comments/anchored-draft-store";

/** A comment with words in it, not sent yet, on the artifact in `tileId`. */
export function unsentDraft(tileId: string): AnchoredCommentDraft {
  return {
    draftId: "draft-1",
    tileId,
    artifactId: "spec-commented",
    artifactType: "file",
    anchor: { kind: "artifact" },
    quotedText: "",
    rect: { x: 10, y: 10, width: 100, height: 20 },
    selection: null,
    retargeted: false,
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "half a thought" }],
        },
      ],
    },
  };
}
