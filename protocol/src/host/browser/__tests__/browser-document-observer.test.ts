import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import {
  BROWSER_DOCUMENT_OBSERVER_SOURCE,
  BROWSER_DOCUMENT_SCOPE_BINDING,
  browserDocumentScopeSchema,
  browserTapTextFocusSchema,
  READ_DOCUMENT_TEXT_FOCUS,
  READ_FOCUS_STEP,
  READ_OPAQUE_FRAME_HINTS,
  READ_TAP_TEXT_FOCUS,
  type BrowserDocumentTextFocus,
  type BrowserTapTextFocus,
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

// jsdom leaves `webkitTextSecurity` undefined, which reads as a masked field;
// a page that masks nothing reports "none", as Chromium does.
function withTextSecurityOff(realm: {
  readonly getComputedStyle: Window["getComputedStyle"];
}): void {
  const computedStyle = realm.getComputedStyle.bind(realm);
  Object.defineProperty(realm, "getComputedStyle", {
    configurable: true,
    value: (element: Element) => {
      const style = computedStyle(element);
      Object.defineProperty(style, "webkitTextSecurity", { value: "none" });
      return style;
    },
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
    withTextSecurityOff(window);
    return window;
  }

  function focused(root: ParentNode, selector: string): HTMLElement {
    const element = root.querySelector<HTMLElement>(selector);
    if (element === null) throw new Error(`no ${selector}`);
    element.focus();
    return element;
  }

  function stepOf(window: PageWindow): unknown {
    return JSON.parse(String(window.eval(READ_FOCUS_STEP)));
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

  it("answers false for a button that has focus", () => {
    const window = pageWith("<button>Go</button>");
    focused(window.document, "button");

    expect(window.eval(READ_FOCUS_STEP)).toBe(false);
  });

  it("answers a plain text input's hints as JSON", () => {
    const window = pageWith("<input>");
    focused(window.document, "input");

    expect(stepOf(window)).toEqual({
      inputType: "text",
      inputMode: null,
      enterKeyHint: null,
      autocapitalize: null,
      autocorrect: null,
      spellcheck: null,
    });
  });

  it("answers the hints a field's own attributes ask for", () => {
    const window = pageWith(
      '<input autocapitalize="words" autocorrect="off" spellcheck="false" inputmode="email" enterkeyhint="go">',
    );
    focused(window.document, "input");

    expect(stepOf(window)).toEqual({
      inputType: "text",
      inputMode: "email",
      enterKeyHint: "go",
      autocapitalize: "words",
      autocorrect: false,
      spellcheck: false,
    });
  });

  it("answers no learning hints for a field that may hold a secret", () => {
    const window = pageWith(
      '<input autocomplete="current-password" autocapitalize="words" spellcheck="true">',
    );
    focused(window.document, "input");

    expect(stepOf(window)).toMatchObject({
      autocapitalize: "none",
      autocorrect: false,
      spellcheck: false,
    });
  });

  it("answers the hints of a field in an open shadow root", () => {
    const window = pageWith("<div></div>");
    const shadow = window.document.querySelector("div")?.attachShadow({
      mode: "open",
    });
    if (shadow === undefined) throw new Error("no shadow root");
    const field = shadow.appendChild(window.document.createElement("input"));
    field.setAttribute("inputmode", "numeric");
    focused(shadow, "input");

    expect(stepOf(window)).toMatchObject({
      inputType: "text",
      inputMode: "numeric",
    });
  });
});

describe("a tap's whole read in the top document", () => {
  function pageWith(markup: string): PageWindow {
    const { window } = new JSDOM(`<!doctype html><body>${markup}</body>`, {
      runScripts: "outside-only",
    });
    withoutEditableHosts(window);
    withTextSecurityOff(window);
    observePage(window);
    return window;
  }

  function tapRead(window: PageWindow): BrowserTapTextFocus {
    return browserTapTextFocusSchema.parse(
      JSON.parse(JSON.stringify(window.eval(READ_TAP_TEXT_FOCUS))),
    );
  }

  function singleFrame(window: PageWindow): HTMLIFrameElement {
    const frame = window.document.querySelector("iframe");
    if (frame === null) throw new Error("no frame");
    return frame;
  }

  const IFRAME_HINTS = {
    inputType: "iframe",
    inputMode: null,
    enterKeyHint: null,
    autocapitalize: "none",
    autocorrect: false,
    spellcheck: false,
  } as const;

  it("carries the hints of the text field that has focus beside its focus read", () => {
    const window = pageWith('<input inputmode="email" autocapitalize="words">');
    window.document.querySelector("input")?.focus();

    expect(tapRead(window)).toMatchObject({
      editable: true,
      field: {
        inputType: "text",
        inputMode: "email",
        enterKeyHint: null,
        autocapitalize: "words",
        autocorrect: null,
        spellcheck: null,
      },
    });
  });

  it("carries no hints when the focused element takes no text", () => {
    const window = pageWith("<button>Go</button>");
    window.document.querySelector("button")?.focus();

    expect(tapRead(window)).toMatchObject({ editable: false, field: null });
  });

  it("carries the frame's own private hints when this world cannot read the frame", () => {
    const window = pageWith("<iframe></iframe>");
    const frame = singleFrame(window);
    Object.defineProperty(frame, "contentDocument", { get: () => null });
    frame.focus();

    expect(tapRead(window)).toMatchObject({
      editable: true,
      field: IFRAME_HINTS,
    });
  });

  it("carries the hints of the field inside a frame this world can read", () => {
    const window = pageWith("<iframe></iframe>");
    const child = singleFrame(window).contentDocument;
    if (child?.defaultView == null) throw new Error("the frame has no window");
    withoutEditableHosts(child.defaultView);
    withTextSecurityOff(child.defaultView);
    const field = child.body.appendChild(child.createElement("input"));
    field.setAttribute("inputmode", "search");
    field.focus();

    expect(tapRead(window)).toMatchObject({
      editable: true,
      field: { inputType: "text", inputMode: "search" },
    });
  });
});

describe("the opaque frame read, run on a frame element", () => {
  function readOn(window: PageWindow, frame: HTMLIFrameElement): unknown {
    const reader: unknown = window.eval(`(${READ_OPAQUE_FRAME_HINTS})`);
    if (typeof reader !== "function")
      throw new Error("the read is not a function");
    return JSON.parse(JSON.stringify(Reflect.apply(reader, frame, [])));
  }

  function mountedFrame(): {
    readonly window: PageWindow;
    readonly frame: HTMLIFrameElement;
  } {
    const { window } = new JSDOM(
      "<!doctype html><body><iframe></iframe></body>",
      {
        runScripts: "outside-only",
      },
    );
    withoutEditableHosts(window);
    withTextSecurityOff(window);
    const frame = window.document.querySelector("iframe");
    if (frame === null) throw new Error("no frame");
    return { window, frame };
  }

  it("answers null for a frame whose document this world can read", () => {
    const { window, frame } = mountedFrame();

    expect(readOn(window, frame)).toBeNull();
  });

  it("answers the frame's own private hints when its document cannot be read", () => {
    const { window, frame } = mountedFrame();
    Object.defineProperty(frame, "contentDocument", { get: () => null });

    expect(readOn(window, frame)).toEqual({
      inputType: "iframe",
      inputMode: null,
      enterKeyHint: null,
      autocapitalize: "none",
      autocorrect: false,
      spellcheck: false,
    });
  });
});
