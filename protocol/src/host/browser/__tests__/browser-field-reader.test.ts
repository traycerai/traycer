import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import {
  BROWSER_FIELD_HINTS_SOURCE,
  BROWSER_FIELD_READER_BINDING,
  BROWSER_FIELD_READER_SOURCE,
  browserFieldHintsSchema,
  browserFieldReaderSampleSchema,
  type BrowserFieldReaderSample,
} from "../field-reader";

type PageWindow = JSDOM["window"];
type FieldReader = {
  readonly read: () => BrowserFieldReaderSample;
  readonly observe: () => Promise<BrowserFieldReaderSample | null>;
  readonly start: () => void;
  readonly stop: () => void;
  readonly prepareEdit: (edit: {
    readonly documentToken: string;
    readonly targetToken: string;
    readonly deleteBefore: number;
    readonly deleteAfter: number;
    readonly replaceComposing: boolean;
    readonly expectedSelection: {
      readonly start: number;
      readonly end: number;
    } | null;
  }) => boolean;
  readonly setSelection: (input: {
    readonly documentToken: string;
    readonly targetToken: string;
    readonly selectionStart: number;
    readonly selectionEnd: number;
  }) => boolean;
  readonly matches: (identity: {
    readonly documentToken: string;
    readonly targetToken: string;
    readonly requirePrepared?: boolean;
  }) => boolean;
};

function isFieldReader(value: unknown): value is FieldReader {
  return (
    typeof value === "object" &&
    value !== null &&
    "read" in value &&
    typeof value.read === "function" &&
    "observe" in value &&
    typeof value.observe === "function" &&
    "start" in value &&
    typeof value.start === "function" &&
    "stop" in value &&
    typeof value.stop === "function" &&
    "prepareEdit" in value &&
    typeof value.prepareEdit === "function" &&
    "setSelection" in value &&
    typeof value.setSelection === "function" &&
    "matches" in value &&
    typeof value.matches === "function"
  );
}

function isCSSStyleRule(rule: CSSRule): rule is CSSStyleRule {
  return (
    rule.type === 1 &&
    "selectorText" in rule &&
    typeof rule.selectorText === "string"
  );
}

function textNode(window: PageWindow, node: Node | null): Text {
  if (!(node instanceof window.Text)) throw new Error("missing text node");
  return node;
}

function fieldReader(window: PageWindow): FieldReader {
  const candidate: unknown = Object.getOwnPropertyDescriptor(
    window,
    "traycerFieldReader",
  )?.value;
  if (!isFieldReader(candidate))
    throw new Error("field reader was not installed");
  return candidate;
}

function useBrowserTextSecurityDefault(
  window: Pick<PageWindow, "document" | "getComputedStyle">,
): void {
  const htmlElementPrototype = Object.getPrototypeOf(
    Object.getPrototypeOf(window.document.createElement("div")),
  );
  Object.defineProperty(htmlElementPrototype, "isContentEditable", {
    configurable: true,
    get(this: HTMLElement) {
      const editable = this.closest("[contenteditable]");
      return (
        editable !== null &&
        editable.getAttribute("contenteditable") !== "false"
      );
    },
  });
  const getComputedStyle = window.getComputedStyle.bind(window);
  Object.defineProperty(window, "getComputedStyle", {
    configurable: true,
    value: (element: Element) => {
      const style = getComputedStyle(element);
      const inlineTextSecurity =
        /(?:^|;)\s*-webkit-text-security\s*:\s*([^;]+)/i
          .exec(element.getAttribute("style") ?? "")?.[1]
          ?.trim() ?? "";
      let cssomTextSecurity = "";
      for (const stylesheet of Array.from(element.ownerDocument.styleSheets)) {
        for (const rule of Array.from(stylesheet.cssRules)) {
          if (isCSSStyleRule(rule) && element.matches(rule.selectorText)) {
            cssomTextSecurity = rule.style.getPropertyValue(
              "--test-text-security",
            );
          }
        }
      }
      const textSecurity =
        style.getPropertyValue("-webkit-text-security") ||
        inlineTextSecurity ||
        cssomTextSecurity ||
        "none";
      if (textSecurity !== "none") {
        Object.defineProperty(style, "webkitTextSecurity", {
          value: textSecurity,
        });
      } else if (style.getPropertyValue("-webkit-text-security") === "") {
        Object.defineProperty(style, "webkitTextSecurity", { value: "none" });
      }
      return style;
    },
  });
}

interface RangeBox {
  readonly top: number;
  readonly height: number;
}

const rangeBoxes = new WeakMap<PageWindow, readonly RangeBox[]>();

/** Chromium's `Range.getClientRects`, which jsdom lacks; empty unless a test supplies boxes. */
function useRangeClientRects(window: PageWindow): void {
  Object.defineProperty(window.Range.prototype, "getClientRects", {
    configurable: true,
    value: () => rangeBoxes.get(window) ?? [],
  });
}

function installReader(window: PageWindow): {
  readonly frame: () => void;
  readonly reports: BrowserFieldReaderSample[];
} {
  const reports: BrowserFieldReaderSample[] = [];
  let nextFrame = 1;
  let callbacks = new Map<number, FrameRequestCallback>();
  Object.defineProperty(window, "requestAnimationFrame", {
    configurable: true,
    value: (callback: FrameRequestCallback) => {
      const id = nextFrame;
      nextFrame += 1;
      callbacks.set(id, callback);
      return id;
    },
  });
  Object.defineProperty(window, "cancelAnimationFrame", {
    configurable: true,
    value: (id: number) => callbacks.delete(id),
  });
  useBrowserTextSecurityDefault(window);
  useRangeClientRects(window);
  for (const frame of window.document.querySelectorAll("iframe")) {
    const frameWindow = frame.contentWindow;
    if (frameWindow !== null) useBrowserTextSecurityDefault(frameWindow);
  }
  Object.defineProperty(window, BROWSER_FIELD_READER_BINDING, {
    value: (payload: string) => {
      reports.push(browserFieldReaderSampleSchema.parse(JSON.parse(payload)));
    },
  });
  window.eval(BROWSER_FIELD_READER_SOURCE);
  return {
    frame: () => {
      const scheduled = callbacks;
      callbacks = new Map<number, FrameRequestCallback>();
      for (const callback of scheduled.values()) callback(0);
    },
    reports,
  };
}

function page(markup: string): PageWindow {
  return new JSDOM(`<!doctype html><body>${markup}</body>`, {
    runScripts: "outside-only",
  }).window;
}

function read(window: PageWindow): BrowserFieldReaderSample {
  return fieldReader(window).read();
}

describe("injected browser field reader", () => {
  it("mirrors field metadata and a bounded UTF-16 window, including script value changes", () => {
    const window = page(
      '<input id="entry" type="text" inputmode="search" enterkeyhint="go" autocapitalize="sentences" autocorrect="off" spellcheck="true">',
    );
    const { frame, reports } = installReader(window);
    const field = window.document.querySelector<HTMLInputElement>("#entry");
    if (field === null) throw new Error("missing field");
    field.value = `a${"😀".repeat(1200)}z`;
    field.setSelectionRange(2100, 2102);
    field.focus();

    const initial = read(window);
    expect(initial).toMatchObject({
      mode: "mirrored",
      inputType: "text",
      inputMode: "search",
      enterKeyHint: "go",
      autocapitalize: "sentences",
      autocorrect: false,
      spellcheck: true,
      multiline: false,
      selectionStart: 2099,
      selectionEnd: 2101,
    });
    expect(initial.text).toHaveLength(1999);
    expect(initial.windowStart).toBe(403);
    expect(initial.text).toBe(field.value.slice(403, 2402));

    const reader = fieldReader(window);
    reader.start();
    expect(reports.map((sample) => sample.sampleSeq)).toEqual([1]);
    frame();
    expect(reports.map((sample) => sample.sampleSeq)).toEqual([1]);
    const firstExplicitSample = reader.read();
    const secondExplicitSample = reader.read();
    expect(secondExplicitSample.sampleSeq).toBeGreaterThan(
      firstExplicitSample.sampleSeq,
    );

    field.value = "updated by page script";
    field.setSelectionRange(7, 7);
    frame();
    expect(reports.map((sample) => sample.sampleSeq)).toEqual([1, 4]);
    expect(reports.at(-1)).toMatchObject({
      targetToken: initial.targetToken,
      sampleSeq: 4,
      text: "updated by page script",
      selectionStart: 7,
      selectionEnd: 7,
    });
    reader.stop();
    window.close();
  });

  it.each([
    {
      name: "a plain field",
      markup:
        '<input id="entry" type="text" inputmode="search" enterkeyhint="go" autocapitalize="sentences" autocorrect="off" spellcheck="true">',
      autocapitalize: "sentences",
    },
    {
      name: "a field that may hold a secret",
      markup:
        '<input id="entry" type="text" inputmode="numeric" autocomplete="one-time-code" autocapitalize="sentences" spellcheck="true">',
      autocapitalize: "none",
    },
  ])(
    "publishes the hints the tap's hint rules give $name",
    ({ markup, autocapitalize }) => {
      const window = page(markup);
      installReader(window);
      const field = window.document.querySelector<HTMLInputElement>("#entry");
      if (field === null) throw new Error("missing field");
      field.focus();

      const sample = read(window);
      const tapHints = browserFieldHintsSchema.parse(
        JSON.parse(
          String(
            window.eval(
              `JSON.stringify((${BROWSER_FIELD_HINTS_SOURCE}).hintsFor(document.activeElement))`,
            ),
          ),
        ),
      );

      expect(sample.autocapitalize).toBe(autocapitalize);
      expect({
        inputType: sample.inputType,
        inputMode: sample.inputMode,
        enterKeyHint: sample.enterKeyHint,
        autocapitalize: sample.autocapitalize,
        autocorrect: sample.autocorrect,
        spellcheck: sample.spellcheck,
      }).toEqual(tapHints);
      window.close();
    },
  );

  it("observes the next unchanged owner tick without publishing a duplicate binding", async () => {
    const window = page('<input value="sample">');
    const { frame, reports } = installReader(window);
    const field = window.document.querySelector<HTMLInputElement>("input");
    if (field === null) throw new Error("expected input");
    field.focus();
    const reader = fieldReader(window);
    reader.start();
    const initial = reports.at(-1);
    if (initial === undefined) throw new Error("expected initial binding");

    const observation = reader.observe();
    expect(reports).toHaveLength(1);
    frame();
    const observed = await observation;

    expect(observed).not.toBeNull();
    expect(observed?.sampleSeq).toBeGreaterThan(initial.sampleSeq);
    expect(observed).toMatchObject({
      documentToken: initial.documentToken,
      targetToken: initial.targetToken,
      text: initial.text,
    });
    expect(reports).toHaveLength(1);
    reader.stop();
    window.close();
  });

  it("resolves a pending and a late observation to null after STOP", async () => {
    const window = page('<input value="sample">');
    const { frame, reports } = installReader(window);
    const field = window.document.querySelector<HTMLInputElement>("input");
    if (field === null) throw new Error("expected input");
    field.focus();
    const reader = fieldReader(window);
    reader.start();
    const initialReportCount = reports.length;
    const pending = reader.observe();

    reader.stop();
    await expect(pending).resolves.toBeNull();
    await expect(reader.observe()).resolves.toBeNull();
    frame();

    expect(reports).toHaveLength(initialReportCount);
    window.close();
  });

  it("shrinks a mirrored window rather than splitting a surrogate pair at its end", () => {
    const window = page('<input id="entry">');
    installReader(window);
    const field = window.document.querySelector<HTMLInputElement>("#entry");
    if (field === null) throw new Error("missing field");
    field.value = `${"x".repeat(1999)}😀zz`;
    field.setSelectionRange(1000, 1000);
    field.focus();

    const result = read(window);
    expect(result.windowStart).toBe(0);
    expect(result.text).toBe(field.value.slice(0, 1999));
    window.close();
  });

  it("clamps mirrored snapshots and explicit selections to the prior UTF-16 boundary", () => {
    const window = page('<input id="entry">');
    installReader(window);
    const field = window.document.querySelector<HTMLInputElement>("#entry");
    if (field === null) throw new Error("missing field");
    field.value = "a😀b";
    field.setSelectionRange(2, 2);
    field.focus();

    const snapshot = read(window);
    expect(snapshot).toMatchObject({ selectionStart: 1, selectionEnd: 1 });
    if (snapshot.targetToken === null)
      throw new Error("reader did not identify the focused field");
    expect(
      fieldReader(window).setSelection({
        documentToken: snapshot.documentToken,
        targetToken: snapshot.targetToken,
        selectionStart: 2,
        selectionEnd: 2,
      }),
    ).toBe(true);
    expect(field.selectionStart).toBe(1);
    expect(field.selectionEnd).toBe(1);
    window.close();
  });

  it("widens deletion around a UTF-16 surrogate pair", () => {
    const window = page('<input id="entry">');
    installReader(window);
    const field = window.document.querySelector<HTMLInputElement>("#entry");
    if (field === null) throw new Error("missing field");
    field.value = "a😀b";
    field.setSelectionRange(2, 2);
    field.focus();
    const snapshot = read(window);
    if (snapshot.targetToken === null)
      throw new Error("reader did not identify the focused field");

    expect(
      fieldReader(window).prepareEdit({
        documentToken: snapshot.documentToken,
        targetToken: snapshot.targetToken,
        deleteBefore: 0,
        deleteAfter: 1,
        replaceComposing: false,
        expectedSelection: null,
      }),
    ).toBe(true);
    const selectionStart = field.selectionStart;
    const selectionEnd = field.selectionEnd;
    if (selectionStart === null || selectionEnd === null) {
      throw new Error("input selection was unavailable");
    }
    expect([selectionStart, selectionEnd]).toEqual([1, 3]);
    field.setRangeText("", selectionStart, selectionEnd, "start");
    expect(field.value).toBe("ab");
    window.close();
  });

  it.each([
    {
      name: "password input",
      markup: '<input type="password" value="secret">',
    },
    {
      name: "email input",
      markup: '<input type="email" value="person@example.com">',
    },
    {
      name: "payment card autocomplete",
      markup:
        '<input type="text" autocomplete="cc-number" value="4111111111111111">',
    },
    {
      name: "one-time code autocomplete",
      markup: '<input type="text" autocomplete="one-time-code" value="123456">',
    },
    {
      name: "single-character code field",
      markup: '<input type="text" maxlength="1" value="7">',
    },
  ])("never exposes text from a $name", ({ markup }) => {
    const window = page(markup);
    installReader(window);
    const field = window.document.querySelector<HTMLInputElement>("input");
    if (field === null) throw new Error("missing field");
    field.focus();

    expect(read(window)).toMatchObject({ mode: "keys", text: "" });
    window.close();
  });

  it.each([
    {
      name: "password classification",
      markup: '<input id="entry" type="password" value="private">',
      expectedText: "private",
      reveal: (field: HTMLInputElement) => {
        field.type = "text";
      },
    },
    {
      name: "one-time-code classification",
      markup:
        '<input id="entry" type="text" autocomplete="one-time-code" value="123456">',
      expectedText: "123456",
      reveal: (field: HTMLInputElement) => {
        field.removeAttribute("autocomplete");
      },
    },
  ])(
    "keeps $name in keys mode until refocus",
    ({ markup, reveal, expectedText }) => {
      const window = page(markup);
      installReader(window);
      const field = window.document.querySelector<HTMLInputElement>("#entry");
      if (field === null) throw new Error("missing sensitive field");
      const reader = fieldReader(window);
      field.focus();
      const privateSample = reader.read();
      expect(privateSample).toMatchObject({ mode: "keys", text: "" });
      reveal(field);
      expect(reader.read()).toMatchObject({ mode: "keys", text: "" });

      field.blur();
      field.focus();
      expect(reader.read()).toMatchObject({
        mode: "mirrored",
        text: expectedText,
      });
      window.close();
    },
  );

  it("keeps a masked contenteditable descendant private until the editor is refocused", () => {
    const window = page(
      '<div id="editor" contenteditable="true" tabindex="0">public <span id="masked" style="-webkit-text-security: disc">private</span></div>',
    );
    installReader(window);
    const editor = window.document.querySelector<HTMLElement>("#editor");
    const masked = window.document.querySelector<HTMLElement>("#masked");
    const publicText = editor?.firstChild;
    if (
      editor === null ||
      masked === null ||
      publicText?.nodeType !== window.Node.TEXT_NODE
    ) {
      throw new Error("missing masked contenteditable fixture");
    }
    editor.focus();
    const selection = window.document.getSelection();
    if (selection === null) throw new Error("document has no selection");
    const initialRange = window.document.createRange();
    initialRange.setStart(publicText, 0);
    initialRange.collapse(true);
    selection.removeAllRanges();
    selection.addRange(initialRange);
    const reader = fieldReader(window);
    const privateSample = reader.read();
    expect(privateSample).toMatchObject({ mode: "keys", text: "" });
    expect(privateSample.targetToken).not.toBeNull();

    masked.removeAttribute("style");
    expect(reader.read()).toMatchObject({ mode: "keys", text: "" });

    editor.blur();
    editor.focus();
    const refocusedRange = window.document.createRange();
    refocusedRange.setStart(publicText, 0);
    refocusedRange.collapse(true);
    selection.removeAllRanges();
    selection.addRange(refocusedRange);
    expect(reader.read()).toMatchObject({
      mode: "mirrored",
      inputType: "contenteditable",
      text: "public private",
    });
    window.close();
  });

  it("keeps a focused password private when it becomes text before the next RAF", () => {
    const window = page('<input id="entry" type="password" value="secret">');
    const { frame, reports } = installReader(window);
    const field = window.document.querySelector<HTMLInputElement>("#entry");
    if (field === null) throw new Error("missing password field");
    const reader = fieldReader(window);
    reader.start();

    field.focus();
    field.type = "text";
    frame();

    expect(reports.at(-1)).toMatchObject({
      mode: "keys",
      inputType: "text",
      text: "",
    });
    expect(JSON.stringify(reports)).not.toContain("secret");
    reader.stop();
    window.close();
  });

  it("keeps an already-focused field in a same-origin frame keys-only when observation starts", () => {
    const window = page("<iframe></iframe>");
    const frame = window.document.querySelector<HTMLIFrameElement>("iframe");
    if (frame === null || frame.contentDocument === null) {
      throw new Error("missing same-origin frame document");
    }
    const field = frame.contentDocument.createElement("input");
    field.value = "preexisting frame secret";
    frame.contentDocument.body.appendChild(field);
    field.focus();

    const { frame: tick, reports } = installReader(window);
    const reader = fieldReader(window);
    reader.start();
    tick();

    expect(reports.at(-1)).toMatchObject({
      mode: "keys",
      inputType: "text",
      text: "",
    });
    expect(JSON.stringify(reports)).not.toContain("preexisting frame secret");
    reader.stop();
    window.close();
  });

  it("latches password focus in an already-watched child before it changes to text", () => {
    const window = page("<iframe></iframe>");
    const frame = window.document.querySelector<HTMLIFrameElement>("iframe");
    if (frame === null || frame.contentDocument === null) {
      throw new Error("missing same-origin frame document");
    }
    const field = frame.contentDocument.createElement("input");
    field.type = "password";
    field.value = "focused child secret";
    frame.contentDocument.body.appendChild(field);

    const { frame: tick, reports } = installReader(window);
    const reader = fieldReader(window);
    reader.start();
    field.focus();
    field.type = "text";
    tick();

    expect(reports.at(-1)).toMatchObject({
      mode: "keys",
      inputType: "text",
      text: "",
    });
    expect(JSON.stringify(reports)).not.toContain("focused child secret");
    reader.stop();
    window.close();
  });

  it("keeps a dynamically discovered child private until a later observed focus boundary", () => {
    const window = page("");
    const { frame: tick, reports } = installReader(window);
    const reader = fieldReader(window);
    reader.start();

    const frame = window.document.createElement("iframe");
    window.document.body.appendChild(frame);
    const child = frame.contentDocument;
    if (child === null || frame.contentWindow === null) {
      throw new Error("missing dynamically created child document");
    }
    useBrowserTextSecurityDefault(frame.contentWindow);
    const field = child.createElement("input");
    field.type = "password";
    field.value = "dynamic frame secret";
    child.body.appendChild(field);
    field.focus();
    field.type = "text";
    frame.dispatchEvent(new window.Event("load"));

    tick();
    expect(reports.at(-1)).toMatchObject({
      mode: "keys",
      inputType: "text",
      text: "",
    });
    expect(JSON.stringify(reports)).not.toContain("dynamic frame secret");

    field.blur();
    field.focus();
    tick();
    expect(reports.at(-1)).toMatchObject({
      mode: "mirrored",
      inputType: "text",
      text: "dynamic frame secret",
    });
    reader.stop();
    window.close();
  });

  it("changes target tokens on focus changes and reads focus through open shadow roots and same-origin frames", () => {
    const window = page(
      '<input id="first"><div id="host"></div><iframe></iframe>',
    );
    installReader(window);
    const first = window.document.querySelector<HTMLInputElement>("#first");
    const host = window.document.querySelector<HTMLElement>("#host");
    const frame = window.document.querySelector<HTMLIFrameElement>("iframe");
    if (
      first === null ||
      host === null ||
      frame === null ||
      frame.contentDocument === null
    ) {
      throw new Error("missing field fixture");
    }
    const shadow = host.attachShadow({ mode: "open" });
    const shadowField = shadow.appendChild(
      window.document.createElement("input"),
    );
    const framedField = frame.contentDocument.body.appendChild(
      frame.contentDocument.createElement("textarea"),
    );

    first.focus();
    const firstTarget = read(window).targetToken;
    shadowField.focus();
    const shadowSample = read(window);
    expect(shadowSample.inputType).toBe("text");
    expect(shadowSample.targetToken).not.toBe(firstTarget);

    framedField.focus();
    const frameSample = read(window);
    expect(frameSample.mode).toBe("mirrored");
    expect(frameSample.inputType).toBe("textarea");
    expect(frameSample.targetToken).not.toBe(shadowSample.targetToken);

    framedField.blur();
    window.document.body.focus();
    expect(read(window).targetToken).toBeNull();
    window.close();
  });

  it.each(["div", "span"] as const)(
    "reports a focused closed-shadow input through a non-tabbable %s without exposing text",
    (tagName) => {
      const window = page(
        `<${tagName} id="host">private host text</${tagName}>`,
      );
      installReader(window);
      const host = window.document.querySelector<HTMLElement>("#host");
      if (host === null) throw new Error("missing shadow host");
      const shadow = host.attachShadow({ mode: "closed" });
      const field = shadow.appendChild(window.document.createElement("input"));
      field.value = "closed shadow secret";
      field.focus();

      expect(window.document.activeElement).toBe(host);
      expect(shadow.activeElement).toBe(field);
      const snapshot = read(window);
      expect(snapshot).toMatchObject({ mode: "keys", text: "" });
      expect(snapshot.targetToken).not.toBeNull();
      window.close();
    },
  );

  it.each([
    { name: "button", markup: '<button id="control">Submit</button>' },
    { name: "checkbox", markup: '<input id="control" type="checkbox">' },
    { name: "radio", markup: '<input id="control" type="radio">' },
    {
      name: "span button role",
      markup: '<span id="control" tabindex="0" role="button">Run</span>',
    },
  ])(
    "does not treat body blur or a focused $name as a keyboard target",
    ({ markup }) => {
      const window = page(markup);
      installReader(window);
      const control = window.document.querySelector<HTMLElement>("#control");
      if (control === null) throw new Error("missing non-editable control");
      control.focus();

      expect(window.document.activeElement).toBe(control);
      expect(read(window)).toMatchObject({
        targetToken: null,
        mode: "keys",
        text: "",
      });
      control.blur();
      window.document.body.focus();
      expect(read(window)).toMatchObject({
        targetToken: null,
        mode: "keys",
        text: "",
      });
      window.close();
    },
  );

  it.each(["div", "span"] as const)(
    "does not target an unannotated tabindex=%s host",
    (tagName) => {
      const window = page(
        `<${tagName} id="host" tabindex="0">label</${tagName}>`,
      );
      installReader(window);
      const host = window.document.querySelector<HTMLElement>("#host");
      if (host === null) throw new Error("missing focusable host");
      host.focus();

      expect(window.document.activeElement).toBe(host);
      expect(read(window)).toMatchObject({
        targetToken: null,
        mode: "keys",
        text: "",
      });
      window.close();
    },
  );

  it("keeps an explicitly annotated tabindex textbox target keys-only", () => {
    const window = page(
      '<div id="host" tabindex="0" role="textbox">private field text</div>',
    );
    installReader(window);
    const host = window.document.querySelector<HTMLElement>("#host");
    if (host === null) throw new Error("missing textbox host");
    host.focus();

    expect(read(window)).toMatchObject({
      targetToken: expect.any(String),
      mode: "keys",
      text: "",
    });
    window.close();
  });

  it("rejects stale edit targets and prepares deletion around the current selection end", () => {
    const window = page('<input id="entry" value="abcdef">');
    installReader(window);
    const field = window.document.querySelector<HTMLInputElement>("#entry");
    if (field === null) throw new Error("missing field");
    field.focus();
    const sample = read(window);
    if (sample.targetToken === null)
      throw new Error("reader did not identify the focused field");
    const edit = {
      documentToken: sample.documentToken,
      targetToken: sample.targetToken,
      deleteBefore: 2,
      deleteAfter: 1,
      replaceComposing: false,
      expectedSelection: null,
    };

    expect(
      fieldReader(window).prepareEdit({
        ...edit,
        targetToken: "stale-target",
      }),
    ).toBe(false);

    field.setSelectionRange(2, 4);
    expect(fieldReader(window).prepareEdit(edit)).toBe(true);
    const selectionStart = field.selectionStart;
    const selectionEnd = field.selectionEnd;
    if (selectionStart === null || selectionEnd === null) {
      throw new Error("input selection was unavailable");
    }
    expect(selectionStart).toBe(2);
    expect(selectionEnd).toBe(5);
    field.setRangeText("", selectionStart, selectionEnd, "start");
    expect(field.value).toBe("abf");
    window.close();
  });

  it("reads contenteditable text and absolute selection across its text nodes", () => {
    const window = page(
      '<div id="editor" contenteditable="true" tabindex="0">alpha<strong>beta</strong>gamma</div>',
    );
    installReader(window);
    const editor = window.document.querySelector<HTMLElement>("#editor");
    const strong = editor?.querySelector("strong");
    const startNode = editor?.firstChild;
    const endNode = strong?.firstChild;
    if (
      editor === null ||
      strong === null ||
      startNode?.nodeType !== window.Node.TEXT_NODE ||
      endNode?.nodeType !== window.Node.TEXT_NODE
    ) {
      throw new Error("missing editable text nodes");
    }
    editor.focus();
    read(window);
    const selection = window.document.getSelection();
    if (selection === null) throw new Error("document has no selection");
    const range = window.document.createRange();
    range.setStart(startNode, 2);
    range.setEnd(endNode, 2);
    selection.removeAllRanges();
    selection.addRange(range);

    expect(read(window)).toMatchObject({
      mode: "mirrored",
      inputType: "contenteditable",
      multiline: true,
      text: "alphabetagamma",
      selectionStart: 2,
      selectionEnd: 7,
    });
    window.close();
  });

  it.each([
    {
      name: "a BR between text nodes",
      markup: '<span id="left">alpha</span><br><span id="right">beta</span>',
      startOffset: 2,
      endOffset: 3,
      expectedText: "alpha\nbeta",
      selectionStart: 2,
      selectionEnd: 9,
    },
    {
      name: "adjacent paragraphs",
      markup:
        '<p><span id="left">alpha</span></p><p><span id="right">beta</span></p>',
      startOffset: 2,
      endOffset: 3,
      expectedText: "alpha\nbeta",
      selectionStart: 2,
      selectionEnd: 9,
    },
    {
      name: "an empty paragraph between paragraphs",
      markup:
        '<p><span id="left">alpha</span></p><p></p><p><span id="right">beta</span></p>',
      startOffset: 5,
      endOffset: 0,
      expectedText: "alpha\n\nbeta",
      selectionStart: 5,
      selectionEnd: 7,
    },
    {
      name: "an empty BR placeholder paragraph between paragraphs",
      markup:
        '<p><span id="left">alpha</span></p><p><br></p><p><span id="right">beta</span></p>',
      startOffset: 5,
      endOffset: 0,
      expectedText: "alpha\n\nbeta",
      selectionStart: 5,
      selectionEnd: 7,
    },
    {
      name: "a trailing ProseMirror BR",
      markup:
        '<p><span id="left">alpha</span><br class="ProseMirror-trailingBreak"></p>',
      startOffset: 2,
      endOffset: 5,
      expectedText: "alpha",
      selectionStart: 2,
      selectionEnd: 5,
    },
  ])(
    "maps the snapshot and absolute selection for contenteditable $name",
    ({
      markup,
      startOffset,
      endOffset,
      expectedText,
      selectionStart,
      selectionEnd,
    }) => {
      const window = page(
        `<div id="editor" contenteditable="true" tabindex="0">${markup}</div>`,
      );
      installReader(window);
      const editor = window.document.querySelector<HTMLElement>("#editor");
      const left = editor?.querySelector("#left")?.firstChild;
      const right = editor?.querySelector("#right")?.firstChild ?? left;
      if (
        editor === null ||
        left?.nodeType !== window.Node.TEXT_NODE ||
        right?.nodeType !== window.Node.TEXT_NODE
      ) {
        throw new Error("missing contenteditable selection nodes");
      }
      editor.focus();
      const selection = window.document.getSelection();
      if (selection === null) throw new Error("document has no selection");
      const range = window.document.createRange();
      range.setStart(left, startOffset);
      range.setEnd(right, endOffset);
      selection.removeAllRanges();
      selection.addRange(range);

      const snapshot = read(window);
      expect(snapshot).toMatchObject({
        mode: "mirrored",
        inputType: "contenteditable",
        text: expectedText,
        selectionStart,
        selectionEnd,
      });
      if (snapshot.targetToken === null)
        throw new Error("reader did not identify the focused contenteditable");
      expect(
        fieldReader(window).setSelection({
          documentToken: snapshot.documentToken,
          targetToken: snapshot.targetToken,
          selectionStart,
          selectionEnd,
        }),
      ).toBe(true);
      expect(read(window)).toMatchObject({
        text: expectedText,
        selectionStart,
        selectionEnd,
      });
      window.close();
    },
  );

  it.each([
    { name: "pre", whiteSpace: "pre" },
    { name: "pre-wrap", whiteSpace: "pre-wrap" },
  ])(
    "normalizes line endings while preserving literal whitespace in contenteditable $name",
    ({ whiteSpace }) => {
      const window = page(
        `<div id="editor" contenteditable="true" tabindex="0" style="white-space: ${whiteSpace}">placeholder</div>`,
      );
      installReader(window);
      const editor = window.document.querySelector<HTMLElement>("#editor");
      if (editor === null)
        throw new Error("missing preserved whitespace editor");
      const text = textNode(window, editor.firstChild);
      text.data = "alpha\r\n  beta\rgamma";
      editor.focus();
      const selection = window.document.getSelection();
      if (selection === null) throw new Error("document has no selection");
      const range = window.document.createRange();
      range.setStart(text, 9);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);

      expect(read(window)).toMatchObject({
        mode: "mirrored",
        text: "alpha\n  beta\ngamma",
        selectionStart: 8,
        selectionEnd: 8,
      });
      window.close();
    },
  );

  it.each([
    {
      name: "one normal space across inline nodes",
      whiteSpace: "normal",
      childWhiteSpace: "normal",
      left: "A ",
      right: "B",
      mode: "mirrored",
      text: "A B",
    },
    {
      name: "two collapsed spaces across inline nodes",
      whiteSpace: "normal",
      childWhiteSpace: "normal",
      left: "A ",
      right: " B",
      mode: "keys",
      text: "",
    },
    {
      name: "preserved spaces across inline nodes",
      whiteSpace: "pre-wrap",
      childWhiteSpace: "pre-wrap",
      left: "A ",
      right: " B",
      mode: "mirrored",
      text: "A  B",
    },
  ])(
    "handles $name according to CSS white-space",
    ({ whiteSpace, childWhiteSpace, left, right, mode, text }) => {
      const window = page(
        `<div id="editor" contenteditable="true" tabindex="0" style="white-space: ${whiteSpace}"><span id="left" style="white-space: ${childWhiteSpace}">x</span><span id="right" style="white-space: ${childWhiteSpace}">y</span></div>`,
      );
      installReader(window);
      const editor = window.document.querySelector<HTMLElement>("#editor");
      const leftNode = textNode(
        window,
        editor?.querySelector("#left")?.firstChild ?? null,
      );
      const rightNode = textNode(
        window,
        editor?.querySelector("#right")?.firstChild ?? null,
      );
      if (editor === null) throw new Error("missing editor fixture");
      leftNode.data = left;
      rightNode.data = right;
      editor.focus();
      const selection = window.document.getSelection();
      if (selection === null) throw new Error("document has no selection");
      const range = window.document.createRange();
      range.setStart(leftNode, 0);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);

      expect(read(window)).toMatchObject({ mode, text });
      window.close();
    },
  );

  it("normalizes CRLF and lone CR while mapping selection and composition offsets", () => {
    const window = page(
      '<div id="editor" contenteditable="true" tabindex="0" style="white-space: pre-wrap">placeholder</div>',
    );
    installReader(window);
    const editor = window.document.querySelector<HTMLElement>("#editor");
    const text = textNode(window, editor?.firstChild ?? null);
    if (editor === null) throw new Error("missing editor fixture");
    text.data = "A😀\r\nB\rC";
    editor.focus();
    const selection = window.document.getSelection();
    if (selection === null) throw new Error("document has no selection");
    selection.setBaseAndExtent(text, 7, text, 3);

    const reader = fieldReader(window);
    const reversed = reader.read();
    expect(reversed).toMatchObject({
      mode: "mirrored",
      text: "A😀\nB\nC",
      selectionStart: 3,
      selectionEnd: 6,
    });
    expect(selection.anchorOffset).toBe(7);
    expect(selection.focusOffset).toBe(3);
    if (reversed.targetToken === null)
      throw new Error("reader did not identify the editor");
    expect(
      reader.setSelection({
        documentToken: reversed.documentToken,
        targetToken: reversed.targetToken,
        selectionStart: reversed.selectionStart,
        selectionEnd: reversed.selectionEnd,
      }),
    ).toBe(true);
    expect(selection.anchorNode).toBe(text);
    expect(selection.anchorOffset).toBe(3);
    expect(selection.focusNode).toBe(text);
    expect(selection.focusOffset).toBe(7);

    const betweenCrLf = window.document.createRange();
    betweenCrLf.setStart(text, 4);
    betweenCrLf.collapse(true);
    selection.removeAllRanges();
    selection.addRange(betweenCrLf);
    expect(reader.read()).toMatchObject({ selectionStart: 4, selectionEnd: 4 });
    expect(
      reader.setSelection({
        documentToken: reversed.documentToken,
        targetToken: reversed.targetToken,
        selectionStart: 4,
        selectionEnd: 4,
      }),
    ).toBe(true);
    expect(selection.anchorOffset).toBe(5);
    expect(selection.focusOffset).toBe(5);

    reader.start();
    editor.dispatchEvent(
      new window.CompositionEvent("compositionstart", {
        bubbles: true,
        data: "",
      }),
    );
    editor.dispatchEvent(
      new window.CompositionEvent("compositionupdate", {
        bubbles: true,
        data: "😀\r\nx\ry",
      }),
    );
    expect(reader.read()).toMatchObject({
      composingStart: 4,
      composingEnd: 10,
    });
    reader.stop();
    window.close();
  });

  it("normalizes CRLF split across inline text nodes and maps reverse selection offsets", () => {
    const window = page(
      '<div id="editor" contenteditable="true" tabindex="0" style="white-space: pre-wrap"><span id="left" style="white-space: pre-wrap">x</span><span id="right" style="white-space: pre-wrap">y</span></div>',
    );
    installReader(window);
    const editor = window.document.querySelector<HTMLElement>("#editor");
    const left = textNode(
      window,
      editor?.querySelector("#left")?.firstChild ?? null,
    );
    const right = textNode(
      window,
      editor?.querySelector("#right")?.firstChild ?? null,
    );
    if (editor === null) throw new Error("missing editor fixture");
    left.data = "A\r";
    right.data = "\nB";
    editor.focus();
    const selection = window.document.getSelection();
    if (selection === null) throw new Error("document has no selection");
    selection.setBaseAndExtent(right, 2, left, 1);

    const reader = fieldReader(window);
    const reversed = reader.read();
    expect(reversed).toMatchObject({
      mode: "mirrored",
      text: "A\nB",
      selectionStart: 1,
      selectionEnd: 3,
    });
    expect(selection.anchorNode).toBe(right);
    expect(selection.anchorOffset).toBe(2);
    expect(selection.focusNode).toBe(left);
    expect(selection.focusOffset).toBe(1);
    if (reversed.targetToken === null)
      throw new Error("reader did not identify the editor");

    expect(
      reader.setSelection({
        documentToken: reversed.documentToken,
        targetToken: reversed.targetToken,
        selectionStart: reversed.selectionStart,
        selectionEnd: reversed.selectionEnd,
      }),
    ).toBe(true);
    expect(selection.anchorNode).toBe(left);
    expect(selection.anchorOffset).toBe(1);
    expect(selection.focusNode).toBe(right);
    expect(selection.focusOffset).toBe(2);
    window.close();
  });

  it("prepares deletion of a normalized CRLF as one newline", () => {
    const window = page(
      '<div id="editor" contenteditable="true" tabindex="0" style="white-space: pre-wrap">placeholder</div>',
    );
    installReader(window);
    const editor = window.document.querySelector<HTMLElement>("#editor");
    const text = textNode(window, editor?.firstChild ?? null);
    if (editor === null) throw new Error("missing editor fixture");
    text.data = "AB\r\nCD";
    editor.focus();
    const selection = window.document.getSelection();
    if (selection === null) throw new Error("document has no selection");
    const caret = window.document.createRange();
    caret.setStart(text, 4);
    caret.collapse(true);
    selection.removeAllRanges();
    selection.addRange(caret);
    const reader = fieldReader(window);
    const sample = reader.read();
    expect(sample).toMatchObject({ text: "AB\nCD", selectionStart: 3 });
    if (sample.targetToken === null)
      throw new Error("reader did not identify the editor");

    expect(
      reader.prepareEdit({
        documentToken: sample.documentToken,
        targetToken: sample.targetToken,
        deleteBefore: 1,
        deleteAfter: 0,
        replaceComposing: false,
        expectedSelection: null,
      }),
    ).toBe(true);
    expect(selection.anchorNode).toBe(text);
    expect(selection.anchorOffset).toBe(2);
    expect(selection.focusNode).toBe(text);
    expect(selection.focusOffset).toBe(4);
    window.close();
  });

  it("keeps a generated break separate from a preceding text-node CR", () => {
    const window = page(
      '<div id="editor" contenteditable="true" tabindex="0" style="white-space: pre-wrap"><span id="left" style="white-space: pre-wrap">x</span><br><span id="right" style="white-space: pre-wrap">y</span></div>',
    );
    installReader(window);
    const editor = window.document.querySelector<HTMLElement>("#editor");
    const left = textNode(
      window,
      editor?.querySelector("#left")?.firstChild ?? null,
    );
    const right = textNode(
      window,
      editor?.querySelector("#right")?.firstChild ?? null,
    );
    if (editor === null) throw new Error("missing editor fixture");
    left.data = "A\r";
    right.data = "B";
    editor.focus();
    const selection = window.document.getSelection();
    if (selection === null) throw new Error("document has no selection");
    selection.setBaseAndExtent(right, 0, left, 1);
    const reader = fieldReader(window);
    const reversed = reader.read();
    expect(reversed).toMatchObject({
      mode: "mirrored",
      text: "A\n\nB",
      selectionStart: 1,
      selectionEnd: 3,
    });
    expect(selection.anchorNode).toBe(right);
    expect(selection.anchorOffset).toBe(0);
    expect(selection.focusNode).toBe(left);
    expect(selection.focusOffset).toBe(1);
    if (reversed.targetToken === null)
      throw new Error("reader did not identify the editor");

    expect(
      reader.setSelection({
        documentToken: reversed.documentToken,
        targetToken: reversed.targetToken,
        selectionStart: 1,
        selectionEnd: 3,
      }),
    ).toBe(true);
    expect(selection.anchorNode).toBe(left);
    expect(selection.anchorOffset).toBe(1);
    expect(selection.focusNode).toBe(editor);
    expect(selection.focusOffset).toBe(2);
    window.close();
  });

  it.each([
    { name: "normal", whiteSpace: "normal", text: "alpha  beta" },
    { name: "pre-line", whiteSpace: "pre-line", text: "alpha  beta" },
  ])(
    "uses keys-only mode for ambiguous collapsed whitespace in $name",
    ({ whiteSpace, text }) => {
      const window = page(
        `<div id="editor" contenteditable="true" tabindex="0" style="white-space: ${whiteSpace}">${text}</div>`,
      );
      installReader(window);
      const editor = window.document.querySelector<HTMLElement>("#editor");
      const textNode = editor?.firstChild;
      if (editor === null || textNode?.nodeType !== window.Node.TEXT_NODE)
        throw new Error("missing collapsed whitespace text node");
      editor.focus();
      const selection = window.document.getSelection();
      if (selection === null) throw new Error("document has no selection");
      const range = window.document.createRange();
      range.setStart(textNode, 7);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);

      const snapshot = read(window);
      expect(snapshot).toMatchObject({ mode: "keys", text: "" });
      expect(snapshot.targetToken).not.toBeNull();
      window.close();
    },
  );

  it("maps indented paragraphs and deletes a real selection across their boundary", () => {
    const window = page(
      '<div id="editor" contenteditable="true" tabindex="0"><p><span id="left">alpha</span></p>\n  <p><span id="right">beta</span></p></div>',
    );
    installReader(window);
    const editor = window.document.querySelector<HTMLElement>("#editor");
    const left = editor?.querySelector("#left")?.firstChild;
    const right = editor?.querySelector("#right")?.firstChild;
    if (
      editor === null ||
      left?.nodeType !== window.Node.TEXT_NODE ||
      right?.nodeType !== window.Node.TEXT_NODE
    ) {
      throw new Error("missing indented paragraph text nodes");
    }
    editor.focus();
    const selection = window.document.getSelection();
    if (selection === null) throw new Error("document has no selection");
    const initialRange = window.document.createRange();
    initialRange.setStart(right, 0);
    initialRange.collapse(true);
    selection.removeAllRanges();
    selection.addRange(initialRange);
    const reader = fieldReader(window);
    const snapshot = reader.read();
    if (snapshot.targetToken === null)
      throw new Error("reader did not identify the contenteditable target");
    expect(snapshot).toMatchObject({
      mode: "mirrored",
      text: "alpha\nbeta",
      selectionStart: 6,
      selectionEnd: 6,
    });

    expect(
      reader.setSelection({
        documentToken: snapshot.documentToken,
        targetToken: snapshot.targetToken,
        selectionStart: 6,
        selectionEnd: 6,
      }),
    ).toBe(true);
    expect(
      reader.prepareEdit({
        documentToken: snapshot.documentToken,
        targetToken: snapshot.targetToken,
        deleteBefore: 3,
        deleteAfter: 0,
        replaceComposing: false,
        expectedSelection: null,
      }),
    ).toBe(true);
    const range = selection.getRangeAt(0);
    expect(range.startContainer).toBe(left);
    expect(range.startOffset).toBe(3);
    const rightParagraph = editor.querySelector("#right")?.closest("p");
    if (rightParagraph === null || rightParagraph === undefined) {
      throw new Error("missing right paragraph boundary");
    }
    expect(range.endContainer).toBe(rightParagraph);
    expect(range.endOffset).toBe(0);
    range.deleteContents();

    expect(reader.read()).toMatchObject({
      mode: "mirrored",
      text: "alp\nbeta",
    });
    expect(window.document.querySelector("#left")?.textContent).toBe("alp");
    window.close();
  });

  it.each([
    {
      name: "BR separator",
      markup: '<span id="left">alpha</span><br><span id="right">beta</span>',
      start: 5,
      end: 6,
      startContainer: "editor",
      startOffset: 1,
      endContainer: "editor",
      endOffset: 2,
      expectedText: "alphabeta",
    },
    {
      name: "paragraph boundary with text on both sides",
      markup:
        '<p><span id="left">alpha</span></p><p><span id="right">beta</span></p>',
      start: 3,
      end: 8,
      startContainer: "left",
      startOffset: 3,
      endContainer: "right",
      endOffset: 2,
      expectedText: "alp\nta",
    },
  ])(
    "selects and deletes actual DOM content around a $name",
    ({
      markup,
      start,
      end,
      startContainer,
      startOffset,
      endContainer,
      endOffset,
      expectedText,
    }) => {
      const window = page(
        `<div id="editor" contenteditable="true" tabindex="0">${markup}</div>`,
      );
      installReader(window);
      const editor = window.document.querySelector<HTMLElement>("#editor");
      if (editor === null) throw new Error("missing contenteditable fixture");
      editor.focus();
      const initialSelection = window.document.getSelection();
      if (initialSelection === null)
        throw new Error("document has no selection");
      const initialRange = window.document.createRange();
      initialRange.selectNodeContents(editor);
      initialRange.collapse(true);
      initialSelection.removeAllRanges();
      initialSelection.addRange(initialRange);
      const snapshot = read(window);
      if (snapshot.targetToken === null)
        throw new Error("reader did not identify the focused contenteditable");

      const reader = fieldReader(window);
      if (startContainer === "editor") {
        expect(
          reader.setSelection({
            documentToken: snapshot.documentToken,
            targetToken: snapshot.targetToken,
            selectionStart: end,
            selectionEnd: end,
          }),
        ).toBe(true);
        expect(
          reader.prepareEdit({
            documentToken: snapshot.documentToken,
            targetToken: snapshot.targetToken,
            deleteBefore: 1,
            deleteAfter: 0,
            replaceComposing: false,
            expectedSelection: null,
          }),
        ).toBe(true);
      } else {
        expect(
          reader.setSelection({
            documentToken: snapshot.documentToken,
            targetToken: snapshot.targetToken,
            selectionStart: start,
            selectionEnd: end,
          }),
        ).toBe(true);
      }
      const selection = window.document.getSelection();
      const range = selection?.getRangeAt(0);
      if (range === undefined)
        throw new Error("reader did not set a DOM range");
      const expectedStartNode =
        startContainer === "editor"
          ? editor
          : editor.querySelector(`#${startContainer}`)?.firstChild;
      const expectedEndNode =
        endContainer === "editor"
          ? editor
          : editor.querySelector(`#${endContainer}`)?.firstChild;
      if (
        expectedStartNode === undefined ||
        expectedStartNode === null ||
        expectedEndNode === undefined ||
        expectedEndNode === null
      ) {
        throw new Error("missing expected DOM range endpoint");
      }
      expect(range.startContainer).toBe(expectedStartNode);
      expect(range.startOffset).toBe(startOffset);
      expect(range.endContainer).toBe(expectedEndNode);
      expect(range.endOffset).toBe(endOffset);

      range.deleteContents();
      expect(read(window)).toMatchObject({
        mode: "mirrored",
        text: expectedText,
      });
      window.close();
    },
  );

  it("maps insertion into a single empty paragraph", () => {
    const window = page(
      '<div id="editor" contenteditable="true" tabindex="0"><p id="empty"></p></div>',
    );
    installReader(window);
    const editor = window.document.querySelector<HTMLElement>("#editor");
    const paragraph =
      window.document.querySelector<HTMLParagraphElement>("#empty");
    if (editor === null || paragraph === null)
      throw new Error("missing empty paragraph fixture");
    editor.focus();
    const selection = window.document.getSelection();
    if (selection === null) throw new Error("document has no selection");
    const initialRange = window.document.createRange();
    initialRange.setStart(paragraph, 0);
    initialRange.collapse(true);
    selection.removeAllRanges();
    selection.addRange(initialRange);
    const reader = fieldReader(window);
    const snapshot = reader.read();
    if (snapshot.targetToken === null)
      throw new Error("reader did not identify the focused contenteditable");
    expect(snapshot).toMatchObject({ mode: "mirrored", text: "" });
    expect(
      reader.setSelection({
        documentToken: snapshot.documentToken,
        targetToken: snapshot.targetToken,
        selectionStart: 0,
        selectionEnd: 0,
      }),
    ).toBe(true);
    const range = selection.getRangeAt(0);
    expect(range.startContainer).toBe(paragraph);
    expect(range.startOffset).toBe(0);
    expect(range.endContainer).toBe(paragraph);
    expect(range.endOffset).toBe(0);
    range.insertNode(window.document.createTextNode("draft"));

    expect(reader.read()).toMatchObject({ mode: "mirrored", text: "draft" });
    expect(paragraph.textContent).toBe("draft");
    window.close();
  });

  it.each(["missing", "outside"] as const)(
    "rejects contenteditable mirroring when selection is %s",
    (selectionCase) => {
      const window = page(
        '<div id="editor" contenteditable="true" tabindex="0">inside</div><p id="outside">elsewhere</p>',
      );
      installReader(window);
      const editor = window.document.querySelector<HTMLElement>("#editor");
      const outside = window.document.querySelector<HTMLElement>("#outside");
      const outsideText = outside?.firstChild;
      if (
        editor === null ||
        outside === null ||
        outsideText?.nodeType !== window.Node.TEXT_NODE
      ) {
        throw new Error("missing editable selection fixture");
      }
      editor.focus();
      const selection = window.document.getSelection();
      if (selection === null) throw new Error("document has no selection");
      selection.removeAllRanges();
      if (selectionCase === "outside") {
        const range = window.document.createRange();
        range.setStart(outsideText, 1);
        range.collapse(true);
        selection.addRange(range);
      }

      const snapshot = read(window);
      expect(snapshot).toMatchObject({ mode: "keys", text: "" });
      if (snapshot.targetToken === null)
        throw new Error("reader did not identify the focused contenteditable");
      expect(
        fieldReader(window).prepareEdit({
          documentToken: snapshot.documentToken,
          targetToken: snapshot.targetToken,
          deleteBefore: 1,
          deleteAfter: 0,
          replaceComposing: false,
          expectedSelection: null,
        }),
      ).toBe(false);
      expect(
        fieldReader(window).setSelection({
          documentToken: snapshot.documentToken,
          targetToken: snapshot.targetToken,
          selectionStart: 1,
          selectionEnd: 1,
        }),
      ).toBe(false);
      window.close();
    },
  );

  it("tracks composition bounds in UTF-16 units for the focused contenteditable", () => {
    const window = page(
      '<div id="editor" contenteditable="true" tabindex="0">notes</div>',
    );
    installReader(window);
    const editor = window.document.querySelector<HTMLElement>("#editor");
    const text = editor?.firstChild;
    if (editor === null || text?.nodeType !== window.Node.TEXT_NODE) {
      throw new Error("missing editable text node");
    }
    editor.focus();
    read(window);
    const selection = window.document.getSelection();
    if (selection === null) throw new Error("document has no selection");
    const range = window.document.createRange();
    range.setStart(text, 3);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    const reader = fieldReader(window);
    reader.start();

    editor.dispatchEvent(
      new window.CompositionEvent("compositionstart", {
        bubbles: true,
        data: "",
      }),
    );
    expect(read(window)).toMatchObject({ composingStart: 3, composingEnd: 3 });
    editor.dispatchEvent(
      new window.CompositionEvent("compositionupdate", {
        bubbles: true,
        data: "😀",
      }),
    );
    expect(read(window)).toMatchObject({ composingStart: 3, composingEnd: 5 });
    editor.dispatchEvent(
      new window.CompositionEvent("compositionend", {
        bubbles: true,
        data: "😀",
      }),
    );
    expect(read(window)).toMatchObject({
      composingStart: null,
      composingEnd: null,
    });
    reader.stop();
    window.close();
  });

  it("does not read a focused field for composition events while observation is stopped", () => {
    const window = page('<input id="entry" value="draft">');
    installReader(window);
    const field = window.document.querySelector<HTMLInputElement>("#entry");
    if (field === null) throw new Error("missing field");
    field.focus();
    fieldReader(window).read();

    const reader = fieldReader(window);
    const valueDescriptor = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(field),
      "value",
    );
    if (
      valueDescriptor?.get === undefined ||
      valueDescriptor.set === undefined
    ) {
      throw new Error("input value accessors were unavailable");
    }
    const nativeValueGetter = valueDescriptor.get;
    const nativeValueSetter = valueDescriptor.set;
    let valueReads = 0;
    Object.defineProperty(field, "value", {
      configurable: true,
      get: () => {
        valueReads += 1;
        const value: unknown = nativeValueGetter.call(field);
        if (typeof value !== "string")
          throw new Error("input value was not text");
        return value;
      },
      set: (value: string) => nativeValueSetter.call(field, value),
    });
    valueReads = 0;
    reader.stop();
    field.dispatchEvent(
      new window.CompositionEvent("compositionstart", {
        bubbles: true,
        data: "",
      }),
    );
    field.dispatchEvent(
      new window.CompositionEvent("compositionupdate", {
        bubbles: true,
        data: "x",
      }),
    );

    expect(valueReads).toBe(0);
    window.close();
  });

  it("matches the stopped target by identity without reading its value, then fails after focus moves", () => {
    const window = page(
      '<input id="entry" value="draft"><input id="next" value="other">',
    );
    installReader(window);
    const field = window.document.querySelector<HTMLInputElement>("#entry");
    const next = window.document.querySelector<HTMLInputElement>("#next");
    if (field === null || next === null) throw new Error("missing fields");
    field.focus();
    const reader = fieldReader(window);
    const sample = reader.read();
    if (sample.targetToken === null)
      throw new Error("reader did not identify the focused field");

    const valueDescriptor = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(field),
      "value",
    );
    if (
      valueDescriptor?.get === undefined ||
      valueDescriptor.set === undefined
    ) {
      throw new Error("input value accessors were unavailable");
    }
    const nativeValueGetter = valueDescriptor.get;
    const nativeValueSetter = valueDescriptor.set;
    let valueReads = 0;
    Object.defineProperty(field, "value", {
      configurable: true,
      get: () => {
        valueReads += 1;
        const value: unknown = nativeValueGetter.call(field);
        if (typeof value !== "string")
          throw new Error("input value was not text");
        return value;
      },
      set: (value: string) => nativeValueSetter.call(field, value),
    });
    const identity = {
      documentToken: sample.documentToken,
      targetToken: sample.targetToken,
    };

    reader.stop();
    valueReads = 0;
    expect(reader.matches(identity)).toBe(true);
    expect(valueReads).toBe(0);

    next.focus();
    valueReads = 0;
    expect(reader.matches(identity)).toBe(false);
    expect(valueReads).toBe(0);
    window.close();
  });

  it("invalidates a delayed edit when focus leaves A and returns before the next sample", () => {
    const window = page(
      '<input id="first" value="first"><input id="second" value="second">',
    );
    installReader(window);
    const first = window.document.querySelector<HTMLInputElement>("#first");
    const second = window.document.querySelector<HTMLInputElement>("#second");
    if (first === null || second === null)
      throw new Error("missing focus targets");
    first.focus();
    const reader = fieldReader(window);
    const before = reader.read();
    if (before.targetToken === null)
      throw new Error("reader did not identify the first field");
    reader.start();

    second.focus();
    first.focus();
    expect(
      reader.prepareEdit({
        documentToken: before.documentToken,
        targetToken: before.targetToken,
        deleteBefore: 0,
        deleteAfter: 0,
        replaceComposing: false,
        expectedSelection: null,
      }),
    ).toBe(false);
    const after = reader.read();
    expect(after.targetToken).not.toBe(before.targetToken);
    reader.stop();
    window.close();
  });

  it.each([
    {
      name: "password classification",
      mutate: (field: HTMLInputElement) => {
        field.type = "password";
      },
    },
    {
      name: "one-time-code classification",
      mutate: (field: HTMLInputElement) => {
        field.setAttribute("autocomplete", "one-time-code");
      },
    },
    {
      name: "read-only state",
      mutate: (field: HTMLInputElement) => {
        field.readOnly = true;
      },
    },
  ])(
    "rechecks $name in matches after stop without reading value",
    ({ mutate }) => {
      const window = page('<input id="entry" value="draft">');
      installReader(window);
      const field = window.document.querySelector<HTMLInputElement>("#entry");
      if (field === null) throw new Error("missing field");
      field.focus();
      const reader = fieldReader(window);
      const snapshot = reader.read();
      if (snapshot.targetToken === null)
        throw new Error("reader did not identify the focused field");

      const valueDescriptor = Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(field),
        "value",
      );
      if (
        valueDescriptor?.get === undefined ||
        valueDescriptor.set === undefined
      ) {
        throw new Error("input value accessors were unavailable");
      }
      const nativeValueGetter = valueDescriptor.get;
      const nativeValueSetter = valueDescriptor.set;
      let valueReads = 0;
      Object.defineProperty(field, "value", {
        configurable: true,
        get: () => {
          valueReads += 1;
          const value: unknown = nativeValueGetter.call(field);
          if (typeof value !== "string")
            throw new Error("input value was not text");
          return value;
        },
        set: (value: string) => nativeValueSetter.call(field, value),
      });
      reader.stop();
      mutate(field);
      valueReads = 0;

      expect(
        reader.matches({
          documentToken: snapshot.documentToken,
          targetToken: snapshot.targetToken,
        }),
      ).toBe(false);
      expect(valueReads).toBe(0);
      window.close();
    },
  );

  it("retains an active composition mark across stop and restart", () => {
    const window = page('<input id="entry" value="draft">');
    const { reports } = installReader(window);
    const field = window.document.querySelector<HTMLInputElement>("#entry");
    if (field === null) throw new Error("missing field");
    field.setSelectionRange(2, 2);
    field.focus();
    const reader = fieldReader(window);
    reader.read();
    reader.start();
    field.dispatchEvent(
      new window.CompositionEvent("compositionstart", {
        bubbles: true,
        data: "",
      }),
    );
    field.dispatchEvent(
      new window.CompositionEvent("compositionupdate", {
        bubbles: true,
        data: "ab",
      }),
    );
    expect(reader.read()).toMatchObject({ composingStart: 2, composingEnd: 4 });

    const valueDescriptor = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(field),
      "value",
    );
    if (
      valueDescriptor?.get === undefined ||
      valueDescriptor.set === undefined
    ) {
      throw new Error("input value accessors were unavailable");
    }
    const nativeValueGetter = valueDescriptor.get;
    const nativeValueSetter = valueDescriptor.set;
    let valueReads = 0;
    Object.defineProperty(field, "value", {
      configurable: true,
      get: () => {
        valueReads += 1;
        const value: unknown = nativeValueGetter.call(field);
        if (typeof value !== "string")
          throw new Error("input value was not text");
        return value;
      },
      set: (value: string) => nativeValueSetter.call(field, value),
    });

    reader.stop();
    valueReads = 0;
    field.dispatchEvent(
      new window.CompositionEvent("compositionupdate", {
        bubbles: true,
        data: "😀xy",
      }),
    );
    expect(valueReads).toBe(0);
    reader.start();
    expect(reader.read()).toMatchObject({ composingStart: 2, composingEnd: 6 });
    expect(reports.at(-1)).toMatchObject({
      composingStart: 2,
      composingEnd: 6,
    });
    reader.stop();
    window.close();
  });

  it("sets an absolute clamped selection and rejects a stale target", () => {
    const window = page('<input id="entry" value="abcdef">');
    installReader(window);
    const field = window.document.querySelector<HTMLInputElement>("#entry");
    if (field === null) throw new Error("missing field");
    field.focus();
    const sample = read(window);
    if (sample.targetToken === null)
      throw new Error("reader did not identify the focused field");

    expect(
      fieldReader(window).setSelection({
        documentToken: sample.documentToken,
        targetToken: "stale-target",
        selectionStart: 2,
        selectionEnd: 4,
      }),
    ).toBe(false);
    expect(
      fieldReader(window).setSelection({
        documentToken: sample.documentToken,
        targetToken: sample.targetToken,
        selectionStart: 3,
        selectionEnd: 99,
      }),
    ).toBe(true);
    const selectionStart = field.selectionStart;
    const selectionEnd = field.selectionEnd;
    if (selectionStart === null || selectionEnd === null) {
      throw new Error("input selection was unavailable");
    }
    expect(selectionStart).toBe(3);
    expect(selectionEnd).toBe(6);
    window.close();
  });

  it("reuses the active contenteditable map on unchanged frames", () => {
    const window = page(
      '<div id="editor" contenteditable="true" tabindex="0">alpha<span>beta</span></div>',
    );
    const { frame } = installReader(window);
    const editor = window.document.querySelector<HTMLElement>("#editor");
    if (editor === null) throw new Error("missing editor");
    const querySelectorAll = editor.querySelectorAll.bind(editor);
    let walks = 0;
    Object.defineProperty(editor, "querySelectorAll", {
      value: (selectors: string) => {
        walks += 1;
        return querySelectorAll(selectors);
      },
    });
    editor.focus();
    const reader = fieldReader(window);
    reader.start();
    frame();
    const walksAfterPublication = walks;
    expect(walksAfterPublication).toBeGreaterThan(0);

    frame();
    frame();

    expect(walks).toBe(walksAfterPublication);
    reader.stop();
    window.close();
  });

  it("round-trips direct contenteditable selection boundaries through the binary map", () => {
    const window = page(
      '<div id="editor" contenteditable="true" tabindex="0">alpha<span>beta</span></div>',
    );
    installReader(window);
    const editor = window.document.querySelector<HTMLElement>("#editor");
    if (editor === null) throw new Error("missing editor");
    editor.focus();
    const snapshot = read(window);
    if (snapshot.targetToken === null)
      throw new Error("reader did not identify the editor");
    const reader = fieldReader(window);

    for (const offset of [0, 5, 9]) {
      expect(
        reader.setSelection({
          documentToken: snapshot.documentToken,
          targetToken: snapshot.targetToken,
          selectionStart: offset,
          selectionEnd: offset,
        }),
      ).toBe(true);
      expect(read(window)).toMatchObject({
        text: "alphabeta",
        selectionStart: offset,
        selectionEnd: offset,
      });
    }
    window.close();
  });

  it.each(["selection", "edit"] as const)(
    "refreshes synchronously after a sibling mutation before %s as its first operation",
    (operation) => {
      const window = page(
        '<style>#preceding.active ~ #editor #second { display: block; }</style><div id="preceding"></div><div id="editor" contenteditable="true" tabindex="0">alpha<span id="second">beta</span></div>',
      );
      installReader(window);
      const preceding =
        window.document.querySelector<HTMLElement>("#preceding");
      const editor = window.document.querySelector<HTMLElement>("#editor");
      const second = window.document.querySelector<HTMLElement>("#second");
      if (preceding === null || editor === null || second === null)
        throw new Error("missing editor fixture");
      const alpha = textNode(window, editor.firstChild);
      const beta = textNode(window, second.firstChild);
      const selection = window.document.getSelection();
      if (selection === null) throw new Error("document has no selection");
      editor.focus();
      const initialRange = window.document.createRange();
      initialRange.setStart(alpha, 5);
      initialRange.collapse(true);
      selection.removeAllRanges();
      selection.addRange(initialRange);

      const reader = fieldReader(window);
      const initial = reader.read();
      expect(initial.text).toBe("alphabeta");
      if (initial.targetToken === null)
        throw new Error("reader did not identify the editor");
      reader.start();
      preceding.classList.add("active");

      if (operation === "selection") {
        expect(
          reader.setSelection({
            documentToken: initial.documentToken,
            targetToken: initial.targetToken,
            selectionStart: 6,
            selectionEnd: 6,
          }),
        ).toBe(true);
        expect(selection.anchorNode).toBe(beta);
        expect(selection.anchorOffset).toBe(1);
      } else {
        expect(
          reader.prepareEdit({
            documentToken: initial.documentToken,
            targetToken: initial.targetToken,
            deleteBefore: 0,
            deleteAfter: 1,
            replaceComposing: false,
            expectedSelection: null,
          }),
        ).toBe(true);
        expect(selection.anchorNode).toBe(alpha);
        expect(selection.anchorOffset).toBe(5);
        expect(selection.focusNode).toBe(second);
        expect(selection.focusOffset).toBe(0);
      }
      reader.stop();
      window.close();
    },
  );

  it("publishes synchronous programmatic text and selection changes on the next frame", () => {
    const window = page(
      '<div id="editor" contenteditable="true" tabindex="0">alpha<span>beta</span></div>',
    );
    const { frame, reports } = installReader(window);
    const editor = window.document.querySelector<HTMLElement>("#editor");
    if (editor === null) throw new Error("missing editor fixture");
    const beta = textNode(window, editor.lastChild?.firstChild ?? null);
    editor.focus();
    const selection = window.document.getSelection();
    if (selection === null) throw new Error("document has no selection");
    const range = window.document.createRange();
    range.setStart(beta, 4);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    const reader = fieldReader(window);
    reader.start();
    frame();
    const firstCount = reports.length;

    beta.data = "BETA";
    range.setStart(beta, 2);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    frame();

    expect(reports).toHaveLength(firstCount + 1);
    expect(reports.at(-1)).toMatchObject({
      text: "alphaBETA",
      selectionStart: 7,
      selectionEnd: 7,
    });
    reader.stop();
    window.close();
  });

  it("translates an absolute selection across a sibling-selector separator change", async () => {
    const window = page(
      '<style>#preceding.active ~ #editor #second { display: block; }</style><div id="preceding"></div><div id="editor" contenteditable="true" tabindex="0">alpha<span id="second">beta</span></div>',
    );
    const { frame, reports } = installReader(window);
    const preceding = window.document.querySelector<HTMLElement>("#preceding");
    const editor = window.document.querySelector<HTMLElement>("#editor");
    const second = window.document.querySelector<HTMLElement>("#second");
    if (preceding === null || editor === null || second === null)
      throw new Error("missing editor fixture");
    const beta = textNode(window, second.firstChild);
    editor.focus();
    const selection = window.document.getSelection();
    if (selection === null) throw new Error("document has no selection");
    const range = window.document.createRange();
    range.setStart(beta, 1);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    const reader = fieldReader(window);
    reader.start();
    frame();
    const delivered = reader.read();
    expect(delivered).toMatchObject({ text: "alphabeta", selectionStart: 6 });
    if (delivered.targetToken === null)
      throw new Error("reader did not identify the editor");

    preceding.classList.add("active");
    expect(
      reader.setSelection({
        documentToken: delivered.documentToken,
        targetToken: delivered.targetToken,
        selectionStart: 6,
        selectionEnd: 6,
      }),
    ).toBe(true);

    expect(selection.anchorNode).toBe(beta);
    expect(selection.anchorOffset).toBe(1);
    const reportsBeforeRemapTick = reports.length;
    const remapObservation = reader.observe();
    frame();
    const remapped = await remapObservation;
    if (remapped === null) throw new Error("expected active observation");
    expect(remapped.selectionStart).toBe(7);
    expect(remapped.selectionEnd).toBe(7);
    expect(reports).toHaveLength(reportsBeforeRemapTick + 1);
    expect(reports.at(-1)).toEqual(remapped);
    expect(reader.read()).toMatchObject({
      text: "alpha\nbeta",
      selectionStart: 7,
      selectionEnd: 7,
    });
    reader.stop();
    window.close();
  });

  it("rejects an absolute selection when its delivered text node changed", () => {
    const window = page(
      '<div id="editor" contenteditable="true" tabindex="0">alpha<span id="second">beta</span></div>',
    );
    installReader(window);
    const editor = window.document.querySelector<HTMLElement>("#editor");
    const second = window.document.querySelector<HTMLElement>("#second");
    if (editor === null || second === null)
      throw new Error("missing editor fixture");
    const changedText = textNode(window, second.firstChild);
    editor.focus();
    const selection = window.document.getSelection();
    if (selection === null) throw new Error("document has no selection");
    const range = window.document.createRange();
    range.setStart(changedText, 1);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    const reader = fieldReader(window);
    const delivered = reader.read();
    expect(delivered.mode).toBe("mirrored");
    if (delivered.targetToken === null)
      throw new Error("reader did not identify the editor");

    expect(
      reader.setSelection({
        documentToken: delivered.documentToken,
        targetToken: delivered.targetToken,
        selectionStart: 6,
        selectionEnd: 6,
      }),
    ).toBe(true);
    changedText.data = "gamma";

    expect(
      reader.setSelection({
        documentToken: delivered.documentToken,
        targetToken: delivered.targetToken,
        selectionStart: 6,
        selectionEnd: 6,
      }),
    ).toBe(false);
    window.close();
  });

  it("keeps cursor-relative edit preparation valid after unrelated text changes", () => {
    const window = page(
      '<div id="editor" contenteditable="true" tabindex="0">alpha<span id="first">beta</span><span id="second">gamma</span></div>',
    );
    installReader(window);
    const editor = window.document.querySelector<HTMLElement>("#editor");
    const first = window.document.querySelector<HTMLElement>("#first");
    const second = window.document.querySelector<HTMLElement>("#second");
    if (editor === null || first === null || second === null) {
      throw new Error("missing editor fixture");
    }
    const beta = textNode(window, first.firstChild);
    const gamma = textNode(window, second.firstChild);
    editor.focus();
    const selection = window.document.getSelection();
    if (selection === null) throw new Error("document has no selection");
    const range = window.document.createRange();
    range.setStart(gamma, 4);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    const reader = fieldReader(window);
    const delivered = reader.read();
    if (delivered.targetToken === null)
      throw new Error("reader did not identify the editor");

    beta.data = "BETA";
    expect(
      reader.prepareEdit({
        documentToken: delivered.documentToken,
        targetToken: delivered.targetToken,
        deleteBefore: 1,
        deleteAfter: 0,
        replaceComposing: false,
        expectedSelection: null,
      }),
    ).toBe(true);
    expect(reader.read()).toMatchObject({
      text: "alphaBETAgamma",
      selectionStart: 12,
      selectionEnd: 13,
    });
    window.close();
  });

  it("rejects a prepared edit after whitespace changes even when a tick drains records", () => {
    const window = page(
      '<div id="editor" contenteditable="true" tabindex="0">alpha beta</div>',
    );
    const { frame, reports } = installReader(window);
    const editor = window.document.querySelector<HTMLElement>("#editor");
    if (editor === null) throw new Error("missing editor");
    const text = textNode(window, editor.firstChild);
    editor.focus();
    const selection = window.document.getSelection();
    if (selection === null) throw new Error("document has no selection");
    const range = window.document.createRange();
    range.setStart(text, 6);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);

    const reader = fieldReader(window);
    reader.start();
    frame();
    const sample = reader.read();
    if (sample.targetToken === null)
      throw new Error("reader did not identify the editor");
    const edit = {
      documentToken: sample.documentToken,
      targetToken: sample.targetToken,
      deleteBefore: 1,
      deleteAfter: 0,
      replaceComposing: false,
      expectedSelection: null,
    };
    expect(reader.prepareEdit(edit)).toBe(true);
    frame();
    expect(
      reader.matches({
        documentToken: sample.documentToken,
        targetToken: `${sample.targetToken}-other`,
        requirePrepared: true,
      }),
    ).toBe(false);
    expect(
      reader.matches({
        documentToken: sample.documentToken,
        targetToken: sample.targetToken,
        requirePrepared: true,
      }),
    ).toBe(true);

    text.data = "alpha  beta";
    frame();

    expect(reports.at(-1)).toMatchObject({ mode: "keys", text: "" });
    expect(
      reader.matches({
        documentToken: sample.documentToken,
        targetToken: sample.targetToken,
      }),
    ).toBe(false);
    reader.stop();
    window.close();
  });

  it("allows an independent match after a successful prepared edit and fresh read", () => {
    const window = page(
      '<div id="editor" contenteditable="true" tabindex="0">alpha beta</div>',
    );
    const { frame } = installReader(window);
    const editor = window.document.querySelector<HTMLElement>("#editor");
    if (editor === null) throw new Error("missing editor");
    const text = textNode(window, editor.firstChild);
    editor.focus();
    const selection = window.document.getSelection();
    if (selection === null) throw new Error("document has no selection");
    const range = window.document.createRange();
    range.setStart(text, 10);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    const reader = fieldReader(window);
    reader.start();
    frame();
    const sample = reader.read();
    if (sample.targetToken === null)
      throw new Error("reader did not identify the editor");
    const identity = {
      documentToken: sample.documentToken,
      targetToken: sample.targetToken,
    };

    expect(
      reader.prepareEdit({
        ...identity,
        deleteBefore: 1,
        deleteAfter: 0,
        replaceComposing: false,
        expectedSelection: null,
      }),
    ).toBe(true);
    frame();
    expect(reader.matches(identity)).toBe(true);
    expect(reader.matches({ ...identity, requirePrepared: true })).toBe(true);

    text.data = "alpha betX";
    range.setStart(text, 10);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    expect(reader.read()).toMatchObject({
      text: "alpha betX",
      selectionStart: 10,
      selectionEnd: 10,
    });
    expect(reader.matches(identity)).toBe(true);
    reader.stop();
    window.close();
  });

  it("keeps iframe-invalidated preparations stale across publication until re-prepared", () => {
    const window = page(
      '<div id="editor" contenteditable="true" tabindex="0">alpha beta</div><iframe></iframe>',
    );
    const { frame, reports } = installReader(window);
    const editor = window.document.querySelector<HTMLElement>("#editor");
    const iframe = window.document.querySelector("iframe");
    if (editor === null || iframe === null)
      throw new Error("missing editor or iframe fixture");
    const text = textNode(window, editor.firstChild);
    editor.focus();
    const selection = window.document.getSelection();
    if (selection === null) throw new Error("document has no selection");
    const range = window.document.createRange();
    range.setStart(text, 10);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    const reader = fieldReader(window);
    reader.start();
    frame();
    const sample = reader.read();
    if (sample.targetToken === null)
      throw new Error("reader did not identify the editor");
    const identity = {
      documentToken: sample.documentToken,
      targetToken: sample.targetToken,
    };

    expect(
      reader.prepareEdit({
        ...identity,
        deleteBefore: 1,
        deleteAfter: 0,
        replaceComposing: false,
        expectedSelection: null,
      }),
    ).toBe(true);
    range.setStart(text, 5);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    iframe.dispatchEvent(new window.Event("load"));
    frame();
    expect(reports.at(-1)).toMatchObject({ selectionStart: 5 });
    expect(reader.read()).toMatchObject({ selectionStart: 5 });

    expect(reader.matches(identity)).toBe(true);
    expect(reader.matches({ ...identity, requirePrepared: true })).toBe(false);
    expect(
      reader.prepareEdit({
        ...identity,
        deleteBefore: 1,
        deleteAfter: 0,
        replaceComposing: false,
        expectedSelection: null,
      }),
    ).toBe(true);
    expect(reader.matches(identity)).toBe(true);
    expect(reader.matches({ ...identity, requirePrepared: true })).toBe(true);

    expect(reader.read()).toMatchObject({ mode: "mirrored" });
    expect(reader.matches(identity)).toBe(true);

    expect(
      reader.prepareEdit({
        ...identity,
        deleteBefore: 1,
        deleteAfter: 0,
        replaceComposing: false,
        expectedSelection: null,
      }),
    ).toBe(true);
    iframe.dispatchEvent(new window.Event("load"));
    expect(
      reader.prepareEdit({
        ...identity,
        deleteBefore: 1,
        deleteAfter: 0,
        replaceComposing: false,
        expectedSelection: null,
      }),
    ).toBe(true);
    expect(reader.matches({ ...identity, requirePrepared: true })).toBe(true);
    reader.stop();
    window.close();
  });

  it.each([
    { name: "input", markup: '<input id="entry" value="draft">' },
    { name: "textarea", markup: '<textarea id="entry">draft</textarea>' },
  ])(
    "refuses a prepared $name when selection changes without reading its value",
    ({ markup }) => {
      const window = page(markup);
      installReader(window);
      const field = window.document.querySelector<
        HTMLInputElement | HTMLTextAreaElement
      >("#entry");
      if (field === null) throw new Error("missing text field");
      field.setSelectionRange(2, 2);
      field.focus();
      const reader = fieldReader(window);
      const sample = reader.read();
      if (sample.targetToken === null)
        throw new Error("reader did not identify the field");
      const identity = {
        documentToken: sample.documentToken,
        targetToken: sample.targetToken,
      };
      expect(
        reader.prepareEdit({
          ...identity,
          deleteBefore: 1,
          deleteAfter: 0,
          replaceComposing: false,
          expectedSelection: null,
        }),
      ).toBe(true);

      const valueDescriptor = Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(field),
        "value",
      );
      if (
        valueDescriptor?.get === undefined ||
        valueDescriptor.set === undefined
      ) {
        throw new Error("text field value accessors were unavailable");
      }
      const nativeValueGetter = valueDescriptor.get;
      const nativeValueSetter = valueDescriptor.set;
      let valueReads = 0;
      Object.defineProperty(field, "value", {
        configurable: true,
        get: () => {
          valueReads += 1;
          const value: unknown = nativeValueGetter.call(field);
          if (typeof value !== "string")
            throw new Error("text field value was not text");
          return value;
        },
        set: (value: string) => nativeValueSetter.call(field, value),
      });

      valueReads = 0;
      expect(reader.matches({ ...identity, requirePrepared: true })).toBe(true);
      expect(valueReads).toBe(0);
      expect(
        reader.prepareEdit({
          ...identity,
          deleteBefore: 1,
          deleteAfter: 0,
          replaceComposing: false,
          expectedSelection: null,
        }),
      ).toBe(true);
      field.setSelectionRange(0, 0);
      valueReads = 0;

      expect(reader.matches({ ...identity, requirePrepared: true })).toBe(
        false,
      );
      expect(valueReads).toBe(0);
      window.close();
    },
  );

  it.each(["stop", "focus change"] as const)(
    "refuses a prepared edit after %s",
    (boundary) => {
      const window = page(
        '<input id="entry" value="draft"><input id="next" value="other">',
      );
      installReader(window);
      const field = window.document.querySelector<HTMLInputElement>("#entry");
      const next = window.document.querySelector<HTMLInputElement>("#next");
      if (field === null || next === null)
        throw new Error("missing focus targets");
      field.setSelectionRange(2, 2);
      field.focus();
      const reader = fieldReader(window);
      const sample = reader.read();
      if (sample.targetToken === null)
        throw new Error("reader did not identify the field");
      const identity = {
        documentToken: sample.documentToken,
        targetToken: sample.targetToken,
      };
      expect(
        reader.prepareEdit({
          ...identity,
          deleteBefore: 1,
          deleteAfter: 0,
          replaceComposing: false,
          expectedSelection: null,
        }),
      ).toBe(true);

      if (boundary === "stop") reader.stop();
      else next.focus();

      expect(reader.matches({ ...identity, requirePrepared: true })).toBe(
        false,
      );
      window.close();
    },
  );

  it("allows an ordinary match without a pending preparation", () => {
    const window = page('<input id="entry" value="draft">');
    installReader(window);
    const field = window.document.querySelector<HTMLInputElement>("#entry");
    if (field === null) throw new Error("missing field");
    field.focus();
    const sample = read(window);
    if (sample.targetToken === null)
      throw new Error("reader did not identify the field");
    expect(
      fieldReader(window).matches({
        documentToken: sample.documentToken,
        targetToken: sample.targetToken,
      }),
    ).toBe(true);
    window.close();
  });

  it("blocks prepare and selection after a failed match until a fresh read", () => {
    const window = page(
      '<div id="editor" contenteditable="true" tabindex="0">alpha beta</div>',
    );
    const { frame } = installReader(window);
    const editor = window.document.querySelector<HTMLElement>("#editor");
    if (editor === null) throw new Error("missing editor");
    const text = textNode(window, editor.firstChild);
    editor.focus();
    const selection = window.document.getSelection();
    if (selection === null) throw new Error("document has no selection");
    const range = window.document.createRange();
    range.setStart(text, 10);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    const reader = fieldReader(window);
    reader.start();
    frame();
    const sample = reader.read();
    if (sample.targetToken === null)
      throw new Error("reader did not identify the editor");
    const identity = {
      documentToken: sample.documentToken,
      targetToken: sample.targetToken,
    };
    const edit = {
      ...identity,
      deleteBefore: 1,
      deleteAfter: 0,
      replaceComposing: false,
      expectedSelection: null,
    };
    expect(reader.prepareEdit(edit)).toBe(true);

    text.data = "alpha zeta";
    frame();
    expect(reader.matches({ ...identity, requirePrepared: true })).toBe(false);
    expect(reader.prepareEdit(edit)).toBe(false);
    expect(
      reader.setSelection({
        ...identity,
        selectionStart: 3,
        selectionEnd: 3,
      }),
    ).toBe(false);

    const refreshed = reader.read();
    expect(refreshed).toMatchObject({ text: "alpha zeta", mode: "mirrored" });
    expect(
      reader.setSelection({
        documentToken: refreshed.documentToken,
        targetToken: sample.targetToken,
        selectionStart: 3,
        selectionEnd: 3,
      }),
    ).toBe(true);
    expect(
      reader.prepareEdit({
        ...identity,
        deleteBefore: 1,
        deleteAfter: 0,
        replaceComposing: false,
        expectedSelection: null,
      }),
    ).toBe(true);
    reader.stop();
    window.close();
  });

  it("publishes a root CSSOM-only mask on the next frame and keeps focus private", () => {
    const window = page(
      '<style id="rules"></style><div id="editor" contenteditable="true" tabindex="0">private root text</div>',
    );
    const { frame, reports } = installReader(window);
    const editor = window.document.querySelector<HTMLElement>("#editor");
    const style = window.document.querySelector<HTMLStyleElement>("#rules");
    if (editor === null || style?.sheet === null || style === null)
      throw new Error("missing editor or stylesheet");
    editor.focus();
    const reader = fieldReader(window);
    reader.start();
    frame();
    expect(reports.at(-1)).toMatchObject({
      mode: "mirrored",
      text: "private root text",
    });

    const reportsBeforeMask = reports.length;
    style.sheet.insertRule("#editor { --test-text-security: disc; }");
    frame();

    expect(reports.at(-1)).toMatchObject({ mode: "keys", text: "" });
    expect(JSON.stringify(reports.slice(reportsBeforeMask))).not.toContain(
      "private root text",
    );
    const reportCount = reports.length;
    style.sheet.deleteRule(0);
    frame();
    expect(reports).toHaveLength(reportCount);
    expect(reader.read()).toMatchObject({ mode: "keys", text: "" });
    reader.stop();
    window.close();
  });

  it.each([
    "read",
    "matches",
    "selection",
    "edit",
    "changed publication",
  ] as const)(
    "detects a descendant CSSOM-only mask before %s and latches it for the focus",
    (boundary) => {
      const window = page(
        '<style id="rules"></style><div id="editor" contenteditable="true" tabindex="0">public <span id="masked">private</span></div>',
      );
      const { frame, reports } = installReader(window);
      const editor = window.document.querySelector<HTMLElement>("#editor");
      const style = window.document.querySelector<HTMLStyleElement>("#rules");
      const publicText = editor?.firstChild;
      if (
        editor === null ||
        style === null ||
        style.sheet === null ||
        publicText?.nodeType !== window.Node.TEXT_NODE
      ) {
        throw new Error("missing contenteditable fixture");
      }
      editor.focus();
      const selection = window.document.getSelection();
      if (selection === null) throw new Error("document has no selection");
      const range = window.document.createRange();
      range.setStart(publicText, 0);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      const reader = fieldReader(window);
      const initial = reader.read();
      if (initial.targetToken === null)
        throw new Error("reader did not identify the editor");
      reader.start();
      frame();
      expect(reports.at(-1)?.text).toContain("private");
      const reportsBeforeMask = reports.length;
      style.sheet.insertRule("#masked { --test-text-security: disc; }");

      if (boundary === "read") {
        expect(reader.read()).toMatchObject({ mode: "keys", text: "" });
      } else if (boundary === "matches") {
        expect(
          reader.matches({
            documentToken: initial.documentToken,
            targetToken: initial.targetToken,
          }),
        ).toBe(false);
      } else if (boundary === "selection") {
        expect(
          reader.setSelection({
            documentToken: initial.documentToken,
            targetToken: initial.targetToken,
            selectionStart: 1,
            selectionEnd: 1,
          }),
        ).toBe(false);
      } else if (boundary === "edit") {
        expect(
          reader.prepareEdit({
            documentToken: initial.documentToken,
            targetToken: initial.targetToken,
            deleteBefore: 1,
            deleteAfter: 0,
            replaceComposing: false,
            expectedSelection: null,
          }),
        ).toBe(false);
      } else {
        const textNode = editor.firstChild;
        if (textNode?.nodeType !== window.Node.TEXT_NODE)
          throw new Error("missing public text node");
        range.setStart(textNode, 1);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        frame();
        expect(reports.at(-1)).toMatchObject({ mode: "keys", text: "" });
      }

      style.sheet.deleteRule(0);
      expect(reader.read()).toMatchObject({ mode: "keys", text: "" });
      expect(JSON.stringify(reports.slice(reportsBeforeMask))).not.toContain(
        "private",
      );
      reader.stop();
      window.close();
    },
  );

  it.each(["blur", "stop", "navigation"] as const)(
    "disconnects the active editor mutation observer on %s",
    (boundary) => {
      const window = page(
        '<div id="editor" contenteditable="true" tabindex="0">text</div><iframe></iframe>',
      );
      const NativeMutationObserver = window.MutationObserver;
      const observers: MutationObserver[] = [];
      const disconnected = new WeakSet<MutationObserver>();
      class TrackedMutationObserver extends NativeMutationObserver {
        constructor(callback: MutationCallback) {
          super(callback);
          observers.push(this);
        }

        override disconnect(): void {
          disconnected.add(this);
          super.disconnect();
        }
      }
      Object.defineProperty(window, "MutationObserver", {
        configurable: true,
        value: TrackedMutationObserver,
      });
      installReader(window);
      const editor = window.document.querySelector<HTMLElement>("#editor");
      const frameElement = window.document.querySelector("iframe");
      if (editor === null || frameElement === null)
        throw new Error("missing editor or frame");
      editor.focus();
      const reader = fieldReader(window);
      reader.start();
      reader.read();
      expect(observers).toHaveLength(1);
      expect(disconnected.has(observers[0])).toBe(false);

      if (boundary === "blur") editor.blur();
      else if (boundary === "stop") reader.stop();
      else frameElement.dispatchEvent(new window.Event("load"));

      expect(disconnected.has(observers[0])).toBe(true);
      reader.stop();
      window.close();
    },
  );

  it("publishes an identical sample after prepared contenteditable mapping reconciliation", async () => {
    const window = page('<div contenteditable="true">editor value</div>');
    const { frame, reports } = installReader(window);
    const editor =
      window.document.querySelector<HTMLElement>("[contenteditable]");
    if (editor === null) throw new Error("expected editor");
    const originalText = textNode(window, editor.firstChild);
    editor.focus();
    const selection = window.document.getSelection();
    if (selection === null) throw new Error("expected selection");
    const range = window.document.createRange();
    range.setStart(originalText, 6);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);

    const reader = fieldReader(window);
    reader.start();
    frame();
    const sample = reader.read();
    if (sample.targetToken === null) throw new Error("expected target token");
    const identity = {
      documentToken: sample.documentToken,
      targetToken: sample.targetToken,
    };
    expect(
      reader.prepareEdit({
        ...identity,
        deleteBefore: 1,
        deleteAfter: 0,
        replaceComposing: false,
        expectedSelection: null,
      }),
    ).toBe(true);

    const replacementText = window.document.createTextNode(originalText.data);
    originalText.replaceWith(replacementText);
    range.setStart(replacementText, 6);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    expect(reader.matches({ ...identity, requirePrepared: true })).toBe(false);

    const reportsBeforeReconciliation = reports.length;
    const firstObservation = reader.observe();
    const laterObservation = reader.observe();
    expect(reports).toHaveLength(reportsBeforeReconciliation);
    frame();
    const [firstReconciled, reconciled] = await Promise.all([
      firstObservation,
      laterObservation,
    ]);

    if (firstReconciled === null)
      throw new Error("expected first active observation");
    if (reconciled === null) throw new Error("expected active observation");
    expect(firstReconciled).toEqual(reconciled);
    expect(reconciled.sampleSeq).toBeGreaterThan(sample.sampleSeq);
    expect({ ...reconciled, sampleSeq: sample.sampleSeq }).toEqual(sample);
    expect(reports).toHaveLength(reportsBeforeReconciliation + 1);
    expect(reports.at(-1)).toEqual(reconciled);

    const reportsAfterReconciliation = reports.length;
    const unchangedObservation = reader.observe();
    frame();
    const unchanged = await unchangedObservation;
    if (unchanged === null) throw new Error("expected active observation");
    expect(unchanged.sampleSeq).toBeGreaterThan(reconciled.sampleSeq);
    expect(reports).toHaveLength(reportsAfterReconciliation);
    reader.stop();
    window.close();
  });

  describe("whole-selection edits", () => {
    it("selects a selection longer than the window only while the page still holds it", () => {
      const window = page('<textarea id="entry"></textarea>');
      const { frame, reports } = installReader(window);
      const field =
        window.document.querySelector<HTMLTextAreaElement>("#entry");
      if (field === null) throw new Error("missing field");
      field.value = "a".repeat(3000);
      field.setSelectionRange(0, 3000);
      field.focus();
      const reader = fieldReader(window);
      const sample = reader.read();
      expect(sample.text).toHaveLength(2000);
      const { targetToken } = sample;
      if (targetToken === null) throw new Error("expected a focused field");
      const edit = {
        documentToken: sample.documentToken,
        targetToken,
        deleteBefore: 3000,
        deleteAfter: 0,
        replaceComposing: false,
        expectedSelection: { start: 0, end: 3000 },
      };

      expect(reader.prepareEdit(edit)).toBe(true);
      expect([field.selectionStart, field.selectionEnd]).toEqual([0, 3000]);

      reader.start();
      const published = reports.length;
      field.setSelectionRange(0, 2999);
      expect(reader.prepareEdit(edit)).toBe(false);
      field.setSelectionRange(0, 3000);
      expect(reader.prepareEdit(edit)).toBe(false);
      frame();
      expect(reports.length).toBeGreaterThan(published);
      expect(reports.at(-1)).toMatchObject({
        selectionStart: 0,
        selectionEnd: 3000,
      });
      expect(reader.prepareEdit(edit)).toBe(true);
      reader.stop();
      window.close();
    });
  });

  it("refuses a continuation piece when the page caret is not where the previous piece left it", () => {
    const window = page('<textarea id="entry"></textarea>');
    installReader(window);
    const field = window.document.querySelector<HTMLTextAreaElement>("#entry");
    if (field === null) throw new Error("missing field");
    field.value = "a".repeat(5000);
    field.setSelectionRange(0, 0);
    field.focus();
    const reader = fieldReader(window);
    const sample = reader.read();
    const { targetToken } = sample;
    if (targetToken === null) throw new Error("expected a focused field");

    expect(
      reader.prepareEdit({
        documentToken: sample.documentToken,
        targetToken,
        deleteBefore: 0,
        deleteAfter: 0,
        replaceComposing: false,
        expectedSelection: { start: 4096, end: 4096 },
      }),
    ).toBe(false);
    window.close();
  });

  describe("keyboard hints", () => {
    const hinted = 'autocorrect="on" autocapitalize="sentences"';

    it.each([
      {
        name: "a password",
        markup: `<input type="password" style="-webkit-text-security: disc" ${hinted}>`,
      },
      {
        name: "a card number",
        markup: `<input type="text" autocomplete="cc-number" ${hinted}>`,
      },
      {
        name: "a card security code",
        markup: `<input type="text" autocomplete="cc-csc" ${hinted}>`,
      },
      {
        name: "a one-time code",
        markup: `<input type="text" autocomplete="one-time-code" ${hinted}>`,
      },
      {
        name: "a single-character field",
        markup: `<input type="text" maxlength="1" ${hinted}>`,
      },
    ])("turns the page's hints off for $name", ({ markup }) => {
      const window = page(markup);
      installReader(window);
      const field = window.document.querySelector<HTMLInputElement>("input");
      if (field === null) throw new Error("missing field");
      field.setAttribute("spellcheck", "true");
      field.focus();

      expect(read(window)).toMatchObject({
        mode: "keys",
        autocorrect: false,
        autocapitalize: "none",
        spellcheck: false,
      });
      window.close();
    });

    it.each(["cc-name", "cc-exp"])(
      "mirrors a text input with autocomplete %s and keeps its hints",
      (autocomplete) => {
        const window = page(
          `<input type="text" autocomplete="${autocomplete}" autocorrect="on" autocapitalize="words" spellcheck="true">`,
        );
        installReader(window);
        const field = window.document.querySelector<HTMLInputElement>("input");
        if (field === null) throw new Error("missing field");
        field.focus();

        expect(read(window)).toMatchObject({
          mode: "mirrored",
          autocorrect: true,
          autocapitalize: "words",
          spellcheck: true,
        });
        window.close();
      },
    );

    it("keeps the page's own hints for an email field the mirror does not cover", () => {
      const window = page('<input type="email" autocapitalize="words">');
      installReader(window);
      const field = window.document.querySelector<HTMLInputElement>("input");
      if (field === null) throw new Error("missing field");
      field.focus();

      expect(read(window)).toMatchObject({
        mode: "keys",
        autocapitalize: "words",
      });
      window.close();
    });
  });

  describe("caret line", () => {
    /** Where the element is drawn; its layout box is 200 by 80. */
    function placeBox(
      element: HTMLElement,
      box: {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
      },
    ): void {
      Object.defineProperty(element, "offsetWidth", { value: 200 });
      Object.defineProperty(element, "offsetHeight", { value: 80 });
      element.getBoundingClientRect = () => ({
        ...box,
        top: box.y,
        left: box.x,
        right: box.x + box.width,
        bottom: box.y + box.height,
        toJSON: () => ({}),
      });
    }

    const UNSCALED = { width: 200, height: 80 } as const;

    it("reports a contenteditable caret from the last client rect of the collapsed range", () => {
      const window = page('<div id="editor" contenteditable>hello</div>');
      installReader(window);
      const editor = window.document.querySelector<HTMLElement>("#editor");
      if (editor === null) throw new Error("missing editor");
      placeBox(editor, { x: 10, y: 20, ...UNSCALED });
      editor.focus();
      const selection = window.getSelection();
      if (selection === null) throw new Error("missing selection");
      const range = window.document.createRange();
      range.setStart(textNode(window, editor.firstChild), 3);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      rangeBoxes.set(window, [
        { top: 25, height: 10 },
        { top: 44, height: 18 },
      ]);

      const sample = read(window);
      expect(sample.rect).toEqual({ x: 10, y: 20, width: 200, height: 80 });
      expect(sample.caret).toEqual({ x: 10, y: 44, width: 200, height: 18 });
      window.close();
    });

    it("reports no caret when the page has no canvas to measure wrapping", () => {
      const window = page('<textarea id="entry">one\ntwo</textarea>');
      installReader(window);
      const field =
        window.document.querySelector<HTMLTextAreaElement>("#entry");
      if (field === null) throw new Error("missing field");
      field.focus();

      expect(read(window).caret).toBeNull();
      window.close();
    });

    function textareaCaret(input: {
      readonly attributes: string;
      readonly style: string;
      readonly value: string;
      readonly drawn: { readonly width: number; readonly height: number };
      readonly parentStyle: string;
    }): BrowserFieldReaderSample["caret"] {
      const window = page(
        `<div style="${input.parentStyle}"><textarea id="entry" ${input.attributes} style="padding: 10px; line-height: 20px; font-size: 16px; ${input.style}"></textarea></div>`,
      );
      Object.defineProperty(window, "OffscreenCanvas", {
        configurable: true,
        value: class {
          getContext() {
            return {
              font: "",
              measureText: (text: string) => ({ width: 8 * text.length }),
            };
          }
        },
      });
      installReader(window);
      const field =
        window.document.querySelector<HTMLTextAreaElement>("#entry");
      if (field === null) throw new Error("missing field");
      placeBox(field, { x: 10, y: 50, ...input.drawn });
      Object.defineProperty(field, "clientWidth", { value: 200 });
      Object.defineProperty(field, "scrollTop", { value: 6 });
      field.value = input.value;
      field.setSelectionRange(field.value.length, field.value.length);
      field.focus();
      const { caret } = read(window);
      window.close();
      return caret;
    }

    const wrapping =
      "white-space: pre-wrap; overflow-wrap: break-word; word-break: normal;";
    const wrapped = "aaaaaaaaaa bbbbbbbbbb cccccccccc\nsecond\nthird";

    it("places a textarea caret on its wrapped line, below the padding and above the scroll", () => {
      expect(
        textareaCaret({
          attributes: "",
          style: wrapping,
          value: wrapped,
          drawn: UNSCALED,
          parentStyle: "",
        }),
      ).toEqual({ x: 10, y: 50 + 10 + 3 * 20 - 6, width: 200, height: 20 });
    });

    it("scales a textarea's line metrics with the element when it is drawn at twice its size", () => {
      expect(
        textareaCaret({
          attributes: 'wrap="off"',
          style: "",
          value: "first\nsecond",
          drawn: { width: 400, height: 160 },
          parentStyle: "",
        }),
      ).toEqual({
        x: 10,
        y: 50 + (10 + 20 - 6) * 2,
        width: 400,
        height: 40,
      });
    });

    it.each([
      { name: "wrap=off", attributes: 'wrap="off"', style: wrapping },
      { name: "white-space: pre", attributes: "", style: "white-space: pre;" },
    ])(
      "counts the lines of the value, not wrapped ones, for $name",
      ({ attributes, style }) => {
        expect(
          textareaCaret({
            attributes,
            style,
            value: "aaaaaaaaaa bbbbbbbbbb cccccccccc dddddddddd eeeeeeeeee",
            drawn: UNSCALED,
            parentStyle: "",
          }),
        ).toEqual({ x: 10, y: 50 + 10 - 6, width: 200, height: 20 });
      },
    );

    it.each([
      {
        name: "letter spacing",
        style: `${wrapping} letter-spacing: 2px;`,
        value: wrapped,
      },
      { name: "a tab before the caret", style: wrapping, value: "a\tb" },
      { name: "no wrapping rule set", style: "", value: wrapped },
    ])(
      "does not place a caret it cannot measure: $name",
      ({ style, value }) => {
        expect(
          textareaCaret({
            attributes: "",
            style,
            value,
            drawn: UNSCALED,
            parentStyle: "",
          }),
        ).toBeNull();
      },
    );

    it.each([
      {
        name: "the field turned half a turn",
        style: "transform: matrix(-1, 0, 0, -1, 0, 0);",
        parentStyle: "",
        drawn: UNSCALED,
      },
      {
        name: "a parent flipped upside down",
        style: "",
        parentStyle: "transform: matrix(1, 0, 0, -1, 0, 0);",
        drawn: UNSCALED,
      },
      {
        name: "a parent turned a quarter",
        style: "",
        parentStyle: "transform: matrix(0, 1, -1, 0, 0, 0);",
        drawn: { width: 80, height: 200 },
      },
      {
        name: "the field scaled to nothing",
        style: "",
        parentStyle: "",
        drawn: { width: 0, height: 0 },
      },
    ])(
      "does not place a caret where the line cannot be mapped: $name",
      ({ style, parentStyle, drawn }) => {
        expect(
          textareaCaret({
            attributes: 'wrap="off"',
            style,
            value: "first\nsecond",
            drawn,
            parentStyle,
          }),
        ).toBeNull();
      },
    );
  });
});
