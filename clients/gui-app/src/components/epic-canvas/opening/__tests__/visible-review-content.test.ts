import { afterEach, describe, expect, it, vi } from "vitest";
import { visibleReviewContent } from "../visible-review-content";

const scope = document.createElement("div");
const initialHit = Object.getOwnPropertyDescriptor(
  document,
  "elementFromPoint",
);
function layout(element: HTMLElement, top: number) {
  element.getBoundingClientRect = () => new DOMRect(0, top, 480, 150);
}
function hit(element: Element | null) {
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: vi.fn(() => element),
  });
}

afterEach(() => {
  scope.replaceChildren();
  if (initialHit)
    Object.defineProperty(document, "elementFromPoint", initialHit);
  else Reflect.deleteProperty(document, "elementFromPoint");
});

describe("review paint target", () => {
  it("ignores overscan, placeholders and covered rows until an actual hunk is visible", () => {
    const host = document.createElement("diffs-container");
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    const line = document.createElement("span");
    line.dataset.line = "3";
    line.dataset.lineIndex = "3,2";
    line.textContent = "a visible change";
    shadow.append(line);
    Object.defineProperty(shadow, "elementFromPoint", { value: () => line });
    scope.append(host);
    layout(scope, 0);
    layout(host, 200);
    hit(host);
    expect(visibleReviewContent(scope)).toBeNull();
    layout(host, 0);
    hit(scope);
    expect(visibleReviewContent(scope)).toBeNull();
    hit(host);
    expect(visibleReviewContent(scope)).toBe(host);
    line.textContent = "";
    expect(visibleReviewContent(scope)).toBeNull();
    line.textContent = "\n";
    line.dataset.lineType = "change-addition";
    expect(visibleReviewContent(scope)).toBe(host);
    line.dataset.lineType = "change-deletion";
    expect(visibleReviewContent(scope)).toBe(host);
  });
  it("requires visible, decoded image pixels", () => {
    const image = document.createElement("img");
    image.className = "image-preview-outline";
    scope.append(image);
    layout(scope, 0);
    layout(image, 0);
    hit(image);
    Object.defineProperties(image, {
      complete: { value: true },
      naturalWidth: { value: 30 },
      naturalHeight: { value: 20 },
    });
    expect(visibleReviewContent(scope)).toBeNull();
    scope.dataset.reviewDecoded = "";
    expect(visibleReviewContent(scope)).toBe(image);
    layout(image, 200);
    expect(visibleReviewContent(scope)).toBeNull();
    delete scope.dataset.reviewDecoded;
  });
});
