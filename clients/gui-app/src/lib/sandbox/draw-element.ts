import type { CanvasBox } from "./canvas-bridge";

export interface ElementDrawing {
  /** How much of the page around the element is drawn with it. */
  readonly margin: number;
  /** What shows behind a page with no background, and the scheme it is in. */
  readonly backdrop: string;
  readonly colorScheme: "light" | "dark";
  /** Picture pixels for each page pixel, where the longest edge allows it. */
  readonly scale: number;
  readonly longestEdge: number;
  /** How much is written into the picture: the page's text and its files. */
  readonly mostBytes: number;
  /** Ends the drawing, with the files it still reads. */
  readonly signal: AbortSignal;
}

/**
 * Draws an element, with the page around it, as the page shows them now, and
 * gives a PNG as a data URL. Where the page is on the screen does not matter:
 * what is drawn is a copy of the page made into an image.
 *
 * An image runs no script, loads no file, and has nothing in it scrolled or
 * moving. Files and typed text are written into the copy. What a copy could only
 * imitate, such as a scrolled list or an animation, is refused instead: the
 * promise rejects, and the caller has a photograph to fall back on.
 *
 * Serialized into the page (`canvas-bootstrap.ts`): keep every helper inside.
 */
export async function drawElement(
  element: Element,
  box: CanvasBox,
  drawing: ElementDrawing,
): Promise<string> {
  const refuse: (why: string) => never = (why) => {
    throw new Error(`Not drawn: ${why}`);
  };
  interface Area {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  }
  const meet = (a: Area, b: Area): Area => ({
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right),
    bottom: Math.min(a.bottom, b.bottom),
  });
  const isEmpty = ({ left, top, right, bottom }: Area): boolean =>
    right <= left || bottom <= top;

  drawing.signal.throwIfAborted();
  const root = document.documentElement;
  const { body } = document;
  const own = getComputedStyle(root);
  /** What the page is laid out in: its view without its scroll bars. */
  const view = { width: root.clientWidth, height: root.clientHeight };

  // What is drawn. Every box here is where the page has it now.

  const fits = (start: number, size: number, room: number): boolean =>
    start > -1 && start + size < room + 1;
  if (window.scrollX !== 0 || !fits(box.x, box.width, view.width))
    refuse("an element out of the page to the side");
  if (box.height > view.height + 1) refuse("an element taller than the view");
  /** How far the page is from showing all of it. */
  const moved = fits(box.y, box.height, view.height)
    ? 0
    : Math.max(
        -window.scrollY,
        Math.min(
          root.scrollHeight - view.height - window.scrollY,
          Math.round(box.y - (view.height - box.height) / 2),
        ),
      );
  const scrollTop = window.scrollY + moved;
  const drawnView = {
    left: 0,
    top: moved,
    right: view.width,
    bottom: moved + view.height,
  };
  const around = meet(drawnView, {
    left: box.x - drawing.margin,
    top: box.y - drawing.margin,
    right: box.x + box.width + drawing.margin,
    bottom: box.y + box.height + drawing.margin,
  });
  // In whole pixels of that view, so that lines come out as sharp as they are.
  const whole = (edge: number, from: number): number =>
    from + Math.round(edge - from);
  const picture = {
    left: whole(around.left, drawnView.left),
    top: whole(around.top, drawnView.top),
    right: whole(around.right, drawnView.left),
    bottom: whole(around.bottom, drawnView.top),
  };
  // A part of a drawing has no box of its own to look for later.
  const placed =
    element instanceof SVGElement
      ? (element.ownerSVGElement ?? element)
      : element;
  /** What of it the lists around it leave to see. */
  const partShown = (): Area => {
    let shown = meet(picture, placed.getBoundingClientRect());
    for (
      let around = placed.parentElement;
      around !== null && around !== body && around !== root;
      around = around.parentElement
    )
      if (getComputedStyle(around).overflow !== "visible")
        shown = meet(shown, around.getBoundingClientRect());
    return shown;
  };
  const shown = partShown();
  if (isEmpty(shown)) refuse("an element with nothing to see");

  const nodes = Array.from(document.querySelectorAll("*"));
  const visible = nodes.filter((node) =>
    node.checkVisibility({
      opacityProperty: true,
      visibilityProperty: true,
      // The names of the two before Chrome 121.
      checkOpacity: true,
      checkVisibilityCSS: true,
    }),
  );
  const inPicture = new Set(
    visible.filter(
      (node) =>
        // The background of these two is that of the whole page.
        node === root ||
        node === body ||
        !isEmpty(meet(around, node.getBoundingClientRect())),
    ),
  );

  // The copy, in a document of its own: in this one its images would load
  // again and its custom elements run.

  const page = document.implementation
    .createHTMLDocument("")
    .importNode(root, true);
  const copies = [page, ...page.querySelectorAll("*")];
  const copyOf = new Map(nodes.map((node, index) => [node, copies[index]]));
  const make = (name: string): HTMLElement =>
    page.ownerDocument.createElement(name);
  const setStyles = (node: Element, styles: Record<string, string>): void => {
    const copy = copyOf.get(node);
    if (copy instanceof HTMLElement || copy instanceof SVGElement)
      for (const [name, value] of Object.entries(styles))
        copy.style.setProperty(name, value, "important");
  };

  // What goes into the image, each file as an address that holds it.

  let left = drawing.mostBytes;
  /**
   * All that is written into the image comes out of one budget, and is paid for
   * before any work is done on it. A page that writes large photos into a copy
   * is busy for longer than a picture may take, and cannot even say where to
   * photograph the element.
   */
  const pay = (bytes: number): void => {
    left -= bytes;
    if (left < 0) refuse("too much to write");
  };
  const payForText = (text: string): void => pay(new Blob([text]).size);
  const ask = async (address: string): Promise<Response> => {
    const response = await fetch(address, { signal: drawing.signal });
    return response.ok ? response : refuse(`no file at ${address}`);
  };
  const fileAt = async (address: string): Promise<Blob> => {
    let paid = 0;
    const payUpTo = (bytes: number): void => {
      pay(Math.max(0, bytes - paid));
      paid = Math.max(paid, bytes);
    };
    // An address can hold its file. Most others say their size before they come.
    payUpTo(address.length);
    const { body, headers } = await ask(address);
    payUpTo(Number(headers.get("Content-Length")));
    let read = 0;
    const paying = new TransformStream<Uint8Array, Uint8Array>({
      transform: (part, file) => {
        read += part.byteLength;
        payUpTo(read);
        file.enqueue(part);
      },
    });
    return new Response(body?.pipeThrough(paying), { headers }).blob();
  };
  /**
   * Of a picture of several moments, a copy shows the first. Every GIF counts
   * as one: only reading all of it would tell.
   */
  const checkIsStill = async (file: Blob): Promise<void> => {
    const bytes = new TextDecoder("latin1").decode(await file.arrayBuffer());
    if (
      bytes.startsWith("GIF") ||
      (bytes.startsWith("RIFF") && bytes.includes("ANMF")) ||
      (bytes.startsWith("PNG", 1) && bytes.includes("acTL")) ||
      // An AVIF names what it is at its start.
      /^[^]{4}ftyp[^]{0,64}avis/.test(bytes) ||
      /<svg[^]*(?:<animate|<set\b|@keyframes)/.test(bytes)
    )
      refuse("a picture that moves");
  };
  const dataUrlOf = async (file: Blob): Promise<string> => {
    const reader = new FileReader();
    const isRead = new Promise((resolve) => {
      reader.onloadend = resolve;
    });
    reader.readAsDataURL(file);
    await isRead;
    return typeof reader.result === "string"
      ? reader.result
      : refuse("a file that cannot be read");
  };
  const encode = async (address: string): Promise<string> => {
    const file = await fileAt(address);
    await checkIsStill(file);
    return (await dataUrlOf(file)) + new URL(address).hash;
  };
  const encoded = new Map<string, Promise<string>>();
  const dataOf = async (address: string): Promise<string> => {
    const before = encoded.get(address);
    const data = before ?? encode(address);
    encoded.set(address, data);
    const file = await data;
    // Encoded once, it is written anew in each place.
    if (before !== undefined) pay(file.length);
    return file;
  };
  /** Begun only once nothing more can refuse, so that none fails unheard. */
  const writing: (() => Promise<void>)[] = [];
  const setFile = async (
    node: Element,
    name: string,
    address: string,
  ): Promise<void> => {
    const file = await dataOf(new URL(address, document.baseURI).href);
    copyOf.get(node)?.setAttribute(name, file);
  };

  // What no copy can show.

  /** Told by a function that only it knows. */
  const isWebKit = CSS.supports(
    "background-image",
    'filter(url("a"), opacity(1))',
  );
  /** Whatever moves can move something into the picture, or out of it. */
  const isInMotion = (): boolean =>
    document.getAnimations().length > 0 ||
    document.querySelector(
      "marquee, svg :is(animate, animateTransform, animateMotion, set)",
    ) !== null;
  if (isInMotion()) refuse("a page in motion");
  const hasPageBars =
    window.innerWidth !== view.width || window.innerHeight !== view.height;
  const isScrolled = (node: Element): boolean =>
    node !== document.scrollingElement &&
    (node.scrollTop !== 0 || node.scrollLeft !== 0);
  /** Can be held at an edge of the view, where the copy would not have it. */
  const isStuck = (node: Element): boolean => {
    const { position, bottom } = getComputedStyle(node);
    return position === "sticky" && (scrollTop !== 0 || bottom !== "auto");
  };
  /** Says something that no attribute does. */
  const isOddField = (node: Element): boolean =>
    node instanceof HTMLSelectElement
      ? !node.multiple && node.size < 2 && node.selectedIndex === -1
      : node instanceof HTMLInputElement &&
        (node.validity.badInput || node.validity.customError);
  /**
   * Its blur runs over its edges in an image. Asked for by name, a property that
   * the engine does not know is empty: before Safari 18 that is the first.
   */
  const blursWhatIsBehind = (node: Element): boolean =>
    ["backdrop-filter", "-webkit-backdrop-filter"].some(
      (name) =>
        !["", "none"].includes(getComputedStyle(node).getPropertyValue(name)),
    );
  const isBeyondACopy = (node: Element): boolean =>
    node.shadowRoot !== null ||
    customElements.get(node.localName) !== undefined ||
    // Inside `:is()`, a state that the engine does not know is passed over.
    node.matches(
      ":is(video, audio[controls], iframe, frame, object, embed, input:is([type=file], [type=image], [type=checkbox]:indeterminate), :modal, :popover-open, :fullscreen)",
    ) ||
    // A part it takes from another file.
    (node instanceof SVGUseElement && !node.href.baseVal.startsWith("#")) ||
    // In an image, WebKit knows these fields only as text.
    (isWebKit &&
      node.matches(
        "input:is([type=color], [type=date], [type=time], [type=datetime-local], [type=month], [type=week])",
      )) ||
    blursWhatIsBehind(node) ||
    // Its place counts the page's own bars, which an image has none of.
    (hasPageBars &&
      getComputedStyle(node).backgroundAttachment.includes("fixed")) ||
    isScrolled(node) ||
    isStuck(node) ||
    isOddField(node);
  /** WebGL reads empty, and another site's pixels not at all. */
  const checkReadsWell = (canvas: HTMLCanvasElement): void => {
    const sample = document.createElement("canvas");
    sample.width = sample.height = 64;
    const context = sample.getContext("2d");
    context?.drawImage(canvas, 0, 0, 64, 64);
    const [first, ...others] = new Uint32Array(
      context?.getImageData(0, 0, 64, 64).data.buffer ?? [0],
    );
    if (others.every((pixel) => pixel === first))
      refuse("a canvas that reads empty");
  };

  // What the elements hold that their markup does not say.

  /** Keeps the place it takes, whatever the copy shows in it. */
  const keepBox = (node: Element): void => {
    const { display, width, height } = getComputedStyle(node);
    setStyles(node, {
      display: display === "inline" ? "inline-block" : display,
      width,
      height,
    });
  };
  const blankImage = (width: number, height: number): string =>
    `data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='${width}' height='${height}'/>`;
  const writeImage = (node: HTMLImageElement, copy: Element): void => {
    const { complete, naturalWidth, naturalHeight } = node;
    const isHere = complete && naturalWidth > 0;
    const isShown = inPicture.has(node);
    if (isShown && !isHere) refuse("a picture that is not there");
    // Its file can be of another size than it counts as, or not be here.
    if (!isHere || node.currentSrc !== node.src) keepBox(node);
    for (const name of ["srcset", "sizes", "loading"])
      copy.removeAttribute(name);
    copy.setAttribute("decoding", "sync");
    // One out of the picture still takes the room of its size.
    copy.setAttribute("src", blankImage(naturalWidth, naturalHeight));
    if (isShown) writing.push(() => setFile(node, "src", node.currentSrc));
  };
  /** One without a box is a part that other shapes use: a pattern, a mask. */
  const writeImageInDrawing = (
    node: SVGImageElement | SVGFEImageElement,
    copy: Element,
  ): void => {
    const address = node.href.baseVal;
    if (address.startsWith("#")) return;
    for (const name of ["href", "xlink:href"]) copy.removeAttribute(name);
    if (inPicture.has(node) || isEmpty(node.getBoundingClientRect()))
      writing.push(() => setFile(node, "href", address));
  };
  const canvases: (() => Promise<void>)[] = [];
  const writeCanvas = (node: HTMLCanvasElement, copy: Element): void => {
    // Where no script runs, a canvas is an empty box.
    copy.replaceChildren();
    keepBox(node);
    if (!inPicture.has(node)) return;
    const { backgroundImage, backgroundColor, objectFit } =
      getComputedStyle(node);
    if (objectFit !== "fill") refuse("a canvas that does not fill its box");
    checkReadsWell(node);
    // Taken now, and made a file while the page goes on: a large one takes long.
    const taken = new Promise<Blob | null>((resolve) => node.toBlob(resolve));
    canvases.push(async () => {
      const file = (await taken) ?? refuse("a canvas that cannot be read");
      pay(file.size);
      setStyles(node, {
        background: `url("${await dataUrlOf(file)}") 0 0 / 100% 100% no-repeat content-box, ${backgroundImage} ${backgroundColor}`,
      });
    });
  };
  const writeState = (node: Element, copy: Element): void => {
    if (node instanceof HTMLImageElement) writeImage(node, copy);
    else if (node instanceof HTMLCanvasElement) writeCanvas(node, copy);
    else if (
      node instanceof SVGImageElement ||
      node instanceof SVGFEImageElement
    )
      writeImageInDrawing(node, copy);
    else if (node instanceof HTMLSourceElement) copy.removeAttribute("srcset");
    else if (node instanceof HTMLInputElement) {
      // A button that names no text gets its own from the browser.
      if (node.value !== node.defaultValue)
        copy.setAttribute("value", node.value);
      copy.toggleAttribute("checked", node.checked);
    } else if (node instanceof HTMLTextAreaElement)
      copy.textContent = node.value;
    else if (node instanceof HTMLOptionElement)
      copy.toggleAttribute("selected", node.selected);
    // The styles that apply are written later.
    else if (node.matches("script, style")) copy.textContent = "";
    else if (node.matches("noscript, [data-traycer-html-scrollbars]"))
      setStyles(node, { display: "none" });
  };
  const writeElement = (node: Element, copy: Element): void => {
    if (isBeyondACopy(node)) {
      if (inPicture.has(node)) refuse(`<${node.localName}>`);
      keepBox(node);
      setStyles(node, { visibility: "hidden" });
    }
    writeState(node, copy);
  };

  // An image shows bars where these lists have none.

  const hasBars = (list: HTMLElement): boolean => {
    const style = getComputedStyle(list);
    const borders = ["left", "right", "top", "bottom"]
      .map((side) => style.getPropertyValue(`border-${side}-width`))
      .reduce((sum, border) => sum + Number.parseFloat(border), 0);
    const room = list.clientWidth + list.clientHeight + borders;
    return list.offsetWidth + list.offsetHeight > room + 2;
  };
  const hideBars = (): void => {
    for (const node of nodes) {
      if (!(node instanceof HTMLElement)) continue;
      const canShowBars =
        node.scrollWidth > node.clientWidth ||
        node.scrollHeight > node.clientHeight ||
        getComputedStyle(node).overflow.includes("scroll");
      if (canShowBars && !hasBars(node))
        setStyles(node, { "scrollbar-width": "none" });
    }
  };

  // Styles, with only the files that the picture needs.

  // In the image the page's root is no longer the root: it goes by a name.
  const ROOT = "data-traycer-root";
  const stylesShown = [
    ...Array.from(inPicture).flatMap((node) => [
      getComputedStyle(node),
      getComputedStyle(node, "::marker"),
    ]),
    // These can be far from the element they are a part of.
    ...visible
      .flatMap((node) => [
        getComputedStyle(node, "::before"),
        getComputedStyle(node, "::after"),
      ])
      .filter(({ content }) => content !== "none"),
  ];
  /** Many elements can show the same large picture. */
  const eachOnce = (values: string[]): string => [...new Set(values)].join();
  const contentShown = eachOnce(stylesShown.map(({ content }) => content));
  const imagesShown = eachOnce(
    stylesShown
      .flatMap((style) => [
        style.backgroundImage,
        // The name that the engines before Chrome 120 know too.
        style.getPropertyValue("-webkit-mask-image"),
        style.borderImageSource,
        style.listStyleImage,
        style.shapeOutside,
      ])
      .concat(contentShown),
  );
  const plainName = (family: string): string => family.replace(/["']/g, "");
  const fontName = (font: {
    readonly family: string;
    readonly style: string;
    readonly weight: string;
    readonly unicodeRange: string;
  }): string =>
    [
      plainName(font.family),
      font.style || "normal",
      font.weight || "normal",
      font.unicodeRange || "U+0-10FFFF",
    ].join();
  // A font comes in many files, of which a page loads the few it writes with.
  const fontsLoaded = new Map(
    Array.from(document.fonts)
      .filter(({ status }) => status === "loaded")
      .map((font) => [fontName(font), plainName(font.family)]),
  );
  const fontsInStyles = new Set<string>();
  const imported = new Set<string>();
  // Some hold a whole picture. WebKit finds nothing in a text that long with a
  // pattern that has a choice inside a repetition.
  const ADDRESS = /url\(\s*(["']?)(.*?)(?<!\\)\1\s*\)/gi;
  const isOfFile = (path: string): boolean => !/^(?:data:|#|$)/i.test(path);
  /** Such as a clip or a fill, which an image takes from no other file. */
  const isPartOfFile = (path: string): boolean => /^(?!data:).+#/i.test(path);
  /** `css` with what `written` makes of each file that `pattern` finds. */
  const withFiles = async (
    css: string,
    pattern: RegExp,
    base: string,
    written: (address: string) => Promise<string | null>,
  ): Promise<string> => {
    let text = css;
    for (const [whole, , path] of css.matchAll(pattern)) {
      if (!isOfFile(path)) continue;
      const address = new URL(path.replace(/\\(.)/g, "$1"), base).href;
      text = text.replaceAll(whole, (await written(address)) ?? whole);
    }
    return text;
  };
  // Such as a first letter, whose style no script can read.
  const FILE_OF_OTHER_PART =
    /:(?::(?!before|after|marker)|first-l)[\w-]+[^{}]*\{[^{}]*url\((?!\s*["']?(?:data:|#))/i;
  /** What the page is in and its styles can ask for, but a copy is not in. */
  const pageStates = [
    ":target",
    ":user-valid",
    ":user-invalid",
    ":autofill",
  ].filter((state) => document.querySelector(`:is(${state})`) !== null);
  const filesInStyles = new Set<string>();
  const fileInStyle = async (address: string): Promise<string> => {
    filesInStyles.add(address);
    return `url("${await dataOf(address)}")`;
  };
  /**
   * WebKit decodes a large picture after the image that needs it was drawn, and
   * says nothing when it is done. One it has to blend with another it decodes
   * at once.
   */
  const decodedAtOnce = (css: string): string =>
    isWebKit
      ? css.replace(
          /url\(\s*(["']?)data:image\/(?!svg)[^"')]+\1\s*\)/gi,
          (file) =>
            `-webkit-cross-fade(${file}, url("${blankImage(1, 1)}"), 0%)`,
        )
      : css;
  const withFonts = async (css: string, base: string): Promise<string> => {
    let text = css;
    for (const [font] of css.matchAll(/@font-face\s*\{[^}]*\}/gi)) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(font);
      const rule = sheet.cssRules.item(0);
      if (!(rule instanceof CSSFontFaceRule)) continue;
      const name = fontName({
        family: rule.style.getPropertyValue("font-family"),
        style: rule.style.getPropertyValue("font-style"),
        weight: rule.style.getPropertyValue("font-weight"),
        unicodeRange: rule.style.getPropertyValue("unicode-range"),
      });
      fontsInStyles.add(name);
      text = text.replace(
        font,
        fontsLoaded.has(name)
          ? await withFiles(font, ADDRESS, base, fileInStyle)
          : "",
      );
    }
    return text;
  };
  const selfContained = async (css: string, base: string): Promise<string> => {
    if (FILE_OF_OTHER_PART.test(css)) refuse("a picture on a part of text");
    if (pageStates.some((state) => css.includes(state)))
      refuse(`a style for ${pageStates.join()}`);
    const settled = css
      .replace(/:root\b/g, `[${ROOT}]`)
      // In an image nothing is a link.
      .replace(/:(?:-webkit-)?(?:any-)?link\b/g, "[href]")
      .replace(
        /@media([^{};]*)\{/gi,
        (_rule, query: string) =>
          `@media ${matchMedia(query).matches ? "all" : "not all"}{`,
      );
    const withImports = await withFiles(
      settled,
      /@import\s*(?:url\(\s*)?(["']?)(.*?)\1(?=[\s;)]|$)\s*\)?/gi,
      base,
      async (address) => {
        if (imported.has(address)) return null;
        imported.add(address);
        const text = await (await fileAt(address)).text();
        const sheet = await selfContained(text, address);
        return `@import url("data:text/css;charset=utf-8,${encodeURIComponent(sheet)}")`;
      },
    );
    return decodedAtOnce(
      await withFiles(
        await withFonts(withImports, base),
        ADDRESS,
        base,
        async (address) => {
          if (imagesShown.includes(address)) return fileInStyle(address);
          return isPartOfFile(address)
            ? refuse("a part of another file")
            : null;
        },
      ),
    );
  };
  const rulesOf = (sheet: CSSStyleSheet): string[] =>
    Array.from(sheet.cssRules, (rule) => rule.cssText);
  /** What a style element says, or its rules once a script changed them. */
  const styleOf = (sheet: CSSStyleSheet, text: string): string => {
    payForText(text);
    const written = new CSSStyleSheet();
    written.replaceSync(text);
    const rules = rulesOf(sheet);
    const isAsWritten =
      rulesOf(written).join() ===
      rules.filter((rule) => !rule.startsWith("@import")).join();
    if (isAsWritten) return text;
    const changed = rules.join("\n");
    payForText(changed);
    return changed;
  };
  const writeSheet = async (sheet: CSSStyleSheet): Promise<void> => {
    const owner = sheet.ownerNode;
    if (!(owner instanceof Element)) return;
    const style = make("style");
    copyOf.get(owner)?.replaceWith(style);
    if (sheet.disabled || !matchMedia(sheet.media.mediaText).matches) return;
    style.textContent = await selfContained(
      sheet.href === null
        ? styleOf(sheet, owner.textContent)
        : await (await fileAt(sheet.href)).text(),
      sheet.href ?? document.baseURI,
    );
  };
  const writeInlineStyle = async (copy: Element): Promise<void> => {
    const style = copy.getAttribute("style") ?? "";
    copy.setAttribute("style", await selfContained(style, document.baseURI));
  };
  /** The styles every other one goes before. */
  const writeLastStyle = async (): Promise<void> => {
    const last = make("style");
    page.append(last);
    const adopted = document.adoptedStyleSheets.flatMap(rulesOf).join("\n");
    payForText(adopted);
    // One that has ended would start again in the copy.
    last.textContent = `${await selfContained(adopted, document.baseURI)}
*,::before,::after{animation:none!important;transition:none!important}`;
  };
  /** A script's own font is in no style, so the copy would write in another. */
  const isWrittenByScript = ([name, family]: [string, string]): boolean =>
    !fontsInStyles.has(name) &&
    Array.from(inPicture).some((node) =>
      getComputedStyle(node).fontFamily.includes(family),
    );
  /** As a style can ask for one, an attribute of a drawing can. */
  const asksForPartOfFile = (node: Element): boolean =>
    Array.from(node.attributes).some(
      ({ name, value }) =>
        name !== "style" &&
        value.startsWith("url(") &&
        Array.from(value.matchAll(ADDRESS)).some(([, , path]) =>
          isPartOfFile(path),
        ),
    );
  const writeStyles = async (): Promise<void> => {
    if (nodes.some(asksForPartOfFile)) refuse("a part of another file");
    // Drawn by a script of the page's own.
    if (/(?:^|[ ,])paint\(/.test(imagesShown)) refuse("paint()");
    // What stands in the place of text cannot be blended.
    if (isWebKit && contentShown.includes("url(")) refuse("a picture as text");
    // First, as each becomes a style of its element.
    await Promise.all(canvases.map((write) => write()));
    await Promise.all([
      ...writing.map((write) => write()),
      ...Array.from(document.styleSheets, writeSheet),
      ...Array.from(page.querySelectorAll("[style*='url(']"), writeInlineStyle),
      writeLastStyle(),
    ]);
    if (Array.from(fontsLoaded).some(isWrittenByScript))
      refuse("a font of a script");
    const addresses = new Set(
      Array.from(imagesShown.matchAll(ADDRESS), ([, , address]) => address),
    );
    for (const address of addresses)
      // Its style has it already, and is paid for.
      if (address.startsWith("data:"))
        await checkIsStill(await (await ask(address)).blob());
      else if (isOfFile(address) && !filesInStyles.has(address))
        refuse(`a file named in a way not seen: ${address}`);
  };

  // The page itself.

  const isDark =
    own.colorScheme.includes("dark") &&
    (!own.colorScheme.includes("light") ||
      matchMedia("(prefers-color-scheme:dark)").matches);
  const colorScheme = isDark ? "dark" : "light";
  const writePage = (): void => {
    page.setAttribute(ROOT, "");
    setStyles(root, {
      // As a root does, it keeps the margins of what is in it.
      display: own.display === "block" ? "flow-root" : own.display,
      "min-height": "100%",
      color: own.color,
      "color-scheme": colorScheme,
      // The view cuts what the root and the body say to cut.
      overflow: "visible",
    });
    if (own.overflowY === "visible") setStyles(body, { overflow: "visible" });
    if (scrollTop !== 0)
      setStyles(root, { position: "relative", top: `${-scrollTop}px` });
    const first = make("style");
    first.textContent =
      "@layer traycer{a[href]{color:-webkit-link;text-decoration:underline}}";
    page.prepend(first);
  };

  // The image, which has to be good XML, as a page need not be.

  const PLACED = "data-traycer-placed";
  const markupOfCopy = (): string => {
    copyOf.get(placed)?.setAttribute(PLACED, "");
    for (const copy of copies)
      for (const { name, namespaceURI } of Array.from(copy.attributes))
        if (namespaceURI === null && !/^[a-z_][\w.-]*$/i.test(name))
          copy.removeAttribute(name);
    return (
      new XMLSerializer()
        .serializeToString(page)
        // Not every comment of a page is one in XML.
        .replace(/<!--[^]*?-->/g, "")
    );
  };
  const paint = async (
    markup: string,
    look: { readonly background: string; readonly rules: string },
    scale: number,
  ): Promise<HTMLCanvasElement> => {
    const image = new Image();
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${window.innerWidth}" height="${window.innerHeight}" style="all:initial!important;display:block!important;width:${window.innerWidth}px!important;height:${window.innerHeight}px!important;font-size:${own.fontSize}!important;color-scheme:${colorScheme}!important;background:${look.background}!important"><style>${look.rules}</style><foreignObject width="${view.width}" height="${view.height}" style="overflow:visible;font-size:medium">${markup}</foreignObject></svg>`,
    )}`;
    await image.decode();
    drawing.signal.throwIfAborted();
    const left = picture.left - drawnView.left;
    const top = picture.top - drawnView.top;
    const width = picture.right - picture.left;
    const height = picture.bottom - picture.top;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d");
    if (isWebKit) {
      // On a canvas it draws every shadow as if nothing were scaled.
      const pixels = await createImageBitmap(image, left, top, width, height, {
        resizeWidth: canvas.width,
        resizeHeight: canvas.height,
      });
      context?.drawImage(pixels, 0, 0);
    } else {
      // Drawn larger than it is, an image is laid out anew for a larger view.
      context?.scale(scale, scale);
      context?.drawImage(image, -left, -top);
    }
    return canvas;
  };
  /** Where on the canvas something is drawn. */
  const areaDrawn = (canvas: HTMLCanvasElement): Area => {
    const { width, height } = canvas;
    const pixels =
      canvas.getContext("2d")?.getImageData(0, 0, width, height).data ?? [];
    const area = { left: width, top: height, right: 0, bottom: 0 };
    for (let y = 0; y < height; y += 1)
      for (let x = 0; x < width; x += 1) {
        if (pixels[(y * width + x) * 4 + 3] < 128) continue;
        area.left = Math.min(area.left, x);
        area.right = Math.max(area.right, x + 1);
        area.top = Math.min(area.top, y);
        area.bottom = y + 1;
      }
    return area;
  };
  /**
   * Whether the element's box is where the page has it. An image can lay a long
   * page out a little differently, and the picture would be of what is beside
   * it. This says nothing of what is inside the box.
   */
  const isBoxInPlace = async (markup: string): Promise<boolean> => {
    const alone = await paint(
      markup,
      {
        background: "none",
        rules: `*,::before,::after{visibility:hidden!important}[${PLACED}],[${PLACED}] :is(td,th){visibility:visible!important;opacity:1!important;background:#000!important;color:transparent!important;box-shadow:inset 0 0 0 9999px #000!important;outline:2px solid #000!important;outline-offset:-2px!important;border-color:#000!important;border-radius:0!important;clip-path:none!important;-webkit-mask:none!important;filter:none!important}[${PLACED}]::marker{color:transparent!important}`,
      },
      1,
    );
    const drawn = areaDrawn(alone);
    return [
      drawn.left - (shown.left - picture.left),
      drawn.right - (shown.right - picture.left),
      drawn.top - (shown.top - picture.top),
      drawn.bottom - (shown.bottom - picture.top),
    ].every((difference) => Math.abs(difference) <= 5);
  };

  for (const [node, copy] of copyOf) writeElement(node, copy);
  hideBars();
  writePage();
  // Its own text, without the styles and pictures that are yet to be written.
  payForText(page.outerHTML);
  await writeStyles();
  const markup = markupOfCopy();
  if (!(await isBoxInPlace(markup))) refuse("a box out of its place");
  const longest = Math.max(
    picture.right - picture.left,
    picture.bottom - picture.top,
  );
  const canvas = await paint(
    markup,
    {
      background:
        colorScheme === drawing.colorScheme ? drawing.backdrop : "Canvas",
      rules: "",
    },
    Math.min(drawing.scale, drawing.longestEdge / longest),
  );
  return canvas.toDataURL("image/png");
}
