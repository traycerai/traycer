import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import {
  BROWSER_DOCUMENT_OBSERVER_SOURCE,
  BROWSER_DOCUMENT_SCOPE_BINDING,
  browserDocumentScopeSchema,
  READ_DOCUMENT_TEXT_FOCUS,
  type BrowserDocumentTextFocus,
} from "../document-observer";

type PageWindow = JSDOM["window"];
type ScopeReport = BrowserDocumentTextFocus & {
  readonly targetToken: string | null;
};

// jsdom leaves isContentEditable undefined; these pages have no editable host.
function withoutEditableHosts(realm: {
  readonly HTMLElement: { readonly prototype: HTMLElement };
}): void {
  Object.defineProperty(realm.HTMLElement.prototype, "isContentEditable", {
    get: () => false,
  });
}

type MountedField = {
  readonly field: HTMLInputElement;
  readonly focus: () => void;
};

function appendField(
  document: Document,
  parent: Node & ParentNode,
): MountedField {
  const field = parent.appendChild(document.createElement("input"));
  return { field, focus: () => field.focus() };
}

const LAYOUTS: ReadonlyArray<{
  readonly name: string;
  readonly mount: (window: PageWindow) => MountedField;
}> = [
  {
    name: "in the document",
    mount: ({ document }) => appendField(document, document.body),
  },
  {
    name: "in an open shadow root",
    mount: ({ document }) =>
      appendField(
        document,
        document.body
          .appendChild(document.createElement("div"))
          .attachShadow({ mode: "open" }),
      ),
  },
  {
    name: "in a same-origin frame",
    mount: (window) => {
      const { document } = window;
      const frame = document.body.appendChild(document.createElement("iframe"));
      const child = frame.contentDocument;
      if (child?.defaultView == null) {
        throw new Error("the frame has no window");
      }
      withoutEditableHosts(child.defaultView);
      const { field } = appendField(child, child.body);
      return {
        field,
        // jsdom sends the top window no focus event for a frame's field; the
        // host's read reports it.
        focus: () => {
          field.focus();
          window.eval(READ_DOCUMENT_TEXT_FOCUS);
        },
      };
    },
  },
];

function observePage(window: PageWindow): {
  readonly last: () => ScopeReport;
  readonly next: () => Promise<ScopeReport>;
} {
  const reports: ScopeReport[] = [];
  let awaiting: ((report: ScopeReport) => void) | null = null;
  Object.defineProperty(window, BROWSER_DOCUMENT_SCOPE_BINDING, {
    value: (payload: string) => {
      const report = browserDocumentScopeSchema.parse(JSON.parse(payload));
      reports.push(report);
      awaiting?.(report);
      awaiting = null;
    },
  });
  window.eval(BROWSER_DOCUMENT_OBSERVER_SOURCE);
  return {
    last: () => {
      const report = reports.at(-1);
      if (report === undefined) throw new Error("the page reported nothing");
      return report;
    },
    next: () =>
      new Promise((resolve) => {
        awaiting = resolve;
      }),
  };
}

describe("page focus observer", () => {
  it.each(LAYOUTS)(
    "reports the page out of text entry when the focused field $name is removed",
    async ({ mount }) => {
      const { window } = new JSDOM("<!doctype html><body></body>", {
        runScripts: "outside-only",
      });
      withoutEditableHosts(window);
      const { field, focus } = mount(window);
      const page = observePage(window);

      focus();
      const focused = page.last();
      expect(focused.editable).toBe(true);

      const report = page.next();
      field.remove();

      expect(await report).toEqual({
        documentToken: focused.documentToken,
        targetToken: null,
        editable: false,
        revision: focused.revision + 1,
        lastNonEditableRevision: focused.revision + 1,
      });
    },
  );
});
