export type {
  EditMissReason,
  EditResult,
  ElementLocator,
  HtmlAttribute,
  HtmlChild,
  HtmlCommentNode,
  HtmlElement,
  HtmlSourceDocument,
  HtmlTextNode,
  LocateMiss,
  LocateMissReason,
  LocateResult,
  SourceChange,
  SourceRange,
  SourceSplice,
} from "./types";
export { HtmlSource } from "./html-source";
export { hasCompleteHtmlTokens } from "./parse";
export { parseHtmlSource } from "./source-tree";
export {
  elementsAt,
  locateAmong,
  locateElement,
  replaceRange,
  stampPositions,
} from "./source";
export { insertTid, setAttribute, setTextContent, setTextNode } from "./edits";
export { setStyleDeclaration } from "./style";
export { findLiteralText, textInSourceRange } from "./text";
export { commentAnchorStatus, type CommentAnchorQuery } from "./comment-anchor";
export { locatePassage, type LocatedPassage } from "./passage";
export {
  PAGE_TEXT_RULES,
  passageFinder,
  SEARCHED_PAGE_MAX_CHARS,
  textPiecesIn,
  type CountedPassage,
  type FindPassage,
  type FoundPassage,
  type PageTextRules,
  type Passage,
  type TextPiece,
} from "./passages";
export { hasSafeStyleUrls } from "./style-urls";
export {
  readRootCustomProperties,
  setRootCustomProperty,
  type RootCustomProperty,
  type RootStyleMiss,
} from "./root-style";
export {
  wrapTextRange,
  unwrapTextRange,
  type TextFormatTag,
} from "./text-range";
