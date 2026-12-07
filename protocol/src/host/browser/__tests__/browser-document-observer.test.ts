import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import {
  BROWSER_DOCUMENT_OBSERVER_SOURCE,
  BROWSER_DOCUMENT_SCOPE_BINDING,
  browserDocumentScopeSchema,
  READ_DOCUMENT_TEXT_FOCUS,
  READ_FOCUS_STEP,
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

// jsdom leaves isContentEditable undefined; read it from the nearest attribute.
function withEditableHostAttributes(realm: PageWindow): void {
  Object.defineProperty(realm.HTMLElement.prototype, "isContentEditable", {
    get(this: HTMLElement) {
      const host = this.closest("[contenteditable]");
      return host !== null && host.getAttribute("contenteditable") !== "false";
    },
  });
}

describe("page focus observer, a focused field that stops taking text", () => {
  it.each([
    {
      name: "an input turns read-only",
      markup: "<input>",
      change: "input",
      attribute: "readonly",
      value: "",
    },
    {
      name: "an input turns disabled",
      markup: "<input>",
      change: "input",
      attribute: "disabled",
      value: "",
    },
    {
      name: "a field set around an input turns disabled",
      markup: "<fieldset><input></fieldset>",
      change: "fieldset",
      attribute: "disabled",
      value: "",
    },
    {
      name: "an input turns into a checkbox",
      markup: "<input>",
      change: "input",
      attribute: "type",
      value: "checkbox",
    },
    {
      name: "an editable host stops being editable",
      markup: '<div contenteditable="true" tabindex="0"></div>',
      change: "div",
      attribute: "contenteditable",
      value: "false",
    },
  ])(
    "reports the page out of text entry when $name",
    async ({ markup, change, attribute, value }) => {
      const { window } = new JSDOM(`<!doctype html><body>${markup}</body>`, {
        runScripts: "outside-only",
      });
      withEditableHostAttributes(window);
      const field = window.document.querySelector<HTMLElement>("input, div");
      const changed = window.document.querySelector(change);
      if (field === null || changed === null) throw new Error("no field");
      const page = observePage(window);

      field.focus();
      const focused = page.last();
      expect(focused.editable).toBe(true);

      const report = page.next();
      changed.setAttribute(attribute, value);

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

describe("one frame's step of a tap's read", () => {
  function pageWith(markup: string): PageWindow {
    const { window } = new JSDOM(`<!doctype html><body>${markup}</body>`, {
      runScripts: "outside-only",
    });
    withoutEditableHosts(window);
    return window;
  }

  function focused(root: ParentNode, selector: string): HTMLElement {
    const element = root.querySelector<HTMLElement>(selector);
    if (element === null) throw new Error(`no ${selector}`);
    element.focus();
    return element;
  }

  it("names the frame element focus is in", () => {
    const window = pageWith("<iframe></iframe>");
    const frame = focused(window.document, "iframe");

    expect(window.eval(READ_FOCUS_STEP)).toBe(frame);
  });

  it("names a frame element inside an open shadow root", () => {
    const window = pageWith("<div></div>");
    const { document } = window;
    const shadow = document.querySelector("div")?.attachShadow({
      mode: "open",
    });
    if (shadow === undefined) throw new Error("no shadow root");
    shadow.appendChild(document.createElement("iframe"));
    const frame = focused(shadow, "iframe");

    expect(window.eval(READ_FOCUS_STEP)).toBe(frame);
  });

  it.each([
    { name: "a text input", markup: "<input>", selector: "input", takes: true },
    {
      name: "a button",
      markup: "<button>Go</button>",
      selector: "button",
      takes: false,
    },
  ])(
    "answers $takes for $name that has focus",
    ({ markup, selector, takes }) => {
      const window = pageWith(markup);
      focused(window.document, selector);

      expect(window.eval(READ_FOCUS_STEP)).toBe(takes);
    },
  );
});
