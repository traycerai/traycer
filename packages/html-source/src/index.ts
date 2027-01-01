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
  StampedSource,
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
export {
  locatePassage,
  type LocatedPassage,
  type PassagePlace,
} from "./passage";
export {
  joinText,
  PAGE_TEXT_RULES,
  SEARCHED_PAGE_MAX_CHARS,
  textDigest,
  textPiecesIn,
  type PageTextRules,
  type Passage,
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
