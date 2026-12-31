/**
 * Elements that start and end a paragraph of a drawn reply. Read aloud and
 * find both split a reply by them, so that neither runs two paragraphs, cells
 * or list items together.
 */
export const PARAGRAPH_TAGS: ReadonlyArray<string> = [
  "address",
  "article",
  "aside",
  "blockquote",
  "dd",
  "details",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "section",
  "summary",
  "table",
  "td",
  "th",
  "tr",
  "ul",
];
