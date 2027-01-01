import { PASTED_PR_QUOTE_ATTRIBUTE } from "@/lib/composer/copied-pr-quotes";

const HEADING_TAGS: ReadonlySet<string> = new Set([
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
]);

const STRIP_SELECTOR = `blockquote:not([${PASTED_PR_QUOTE_ATTRIBUTE}])`;

export function sanitizeMarkdownHtml(html: string): HTMLElement | null {
  if (typeof window === "undefined" || typeof DOMParser === "undefined") {
    return null;
  }
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const body = parsed.body;
  demoteHeadingsToBoldParagraphs(body);
  unwrapElements(body, STRIP_SELECTOR);
  return body;
}

function demoteHeadingsToBoldParagraphs(root: HTMLElement): void {
  HEADING_TAGS.forEach((tag) => {
    const headings = Array.from(root.querySelectorAll(tag.toLowerCase()));
    headings.forEach((heading) => {
      const paragraph = root.ownerDocument.createElement("p");
      const strong = root.ownerDocument.createElement("strong");
      while (heading.firstChild !== null) {
        strong.appendChild(heading.firstChild);
      }
      paragraph.appendChild(strong);
      heading.replaceWith(paragraph);
    });
  });
}

function unwrapElements(root: HTMLElement, selector: string): void {
  for (const element of root.querySelectorAll(selector)) {
    element.replaceWith(...element.childNodes);
  }
}
