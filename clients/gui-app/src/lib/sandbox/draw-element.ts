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
}

/**
 * Draws an element, with the page around it, as the page shows them now, and
 * gives a PNG as a data URL. Where the page is on the screen does not matter:
 * what is drawn is a copy of the page made into an image.
 *
 * An image runs no script, loads no file and scrolls nothing, so what the page
 * got that way is written into the copy first. `null` where that cannot be
 * done, or where the element does not come out in its place: a picture must
 * never leave out or move what the person sees.
 *
 * Serialized into the page (`canvas-bootstrap.ts`): keep every helper inside.
 */
export async function drawElement(
  element: Element,
  box: CanvasBox,
  drawing: ElementDrawing,
): Promise<string | null> {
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

  const root = document.documentElement;
  const { body } = document;
  const own = getComputedStyle(root);
  const view = { width: window.innerWidth, height: window.innerHeight };

  // What is drawn. Every box here is where the page has it now.

  /** Where to scroll to, so that what is out of the page's view is in it. */
  const scrollFor = (
    position: number,
    start: number,
    size: number,
    room: number,
  ): number =>
    start >= 0 && start + size <= room
      ? position
      : position + start - Math.max(drawing.margin, (room - size) / 2);
  const within = (position: number, end: number): number =>
    Math.max(0, Math.min(end, position));
  const scroll = {
    x: within(
      scrollFor(window.scrollX, box.x, box.width, view.width),
      root.scrollWidth - root.clientWidth,
    ),
    y: within(
      scrollFor(window.scrollY, box.y, box.height, view.height),
      root.scrollHeight - root.clientHeight,
    ),
  };
  const drawnView = {
    left: scroll.x - window.scrollX,
    top: scroll.y - window.scrollY,
    right: scroll.x - window.scrollX + view.width,
    bottom: scroll.y - window.scrollY + view.height,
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
  if (isEmpty(shown)) return null;

  const nodes = Array.from(document.querySelectorAll("*"));
  const visible = nodes.filter((node) =>
    node.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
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

  // Files, each as an address that holds it.

  const readFile = async (address: string): Promise<string | null> => {
    try {
      const response = await fetch(address);
      if (!response.ok) return null;
      const reader = new FileReader();
      const isRead = new Promise((resolve) => {
        reader.onloadend = resolve;
      });
      reader.readAsDataURL(await response.blob());
      await isRead;
      return typeof reader.result === "string"
        ? reader.result + new URL(address).hash
        : null;
    } catch {
      return null;
    }
  };
  const askedFiles = new Map<string, Promise<string | null>>();
  const fileAt = (address: string): Promise<string | null> => {
    const file = askedFiles.get(address) ?? readFile(address);
    askedFiles.set(address, file);
    return file;
  };
  const textAt = async (address: string): Promise<string | null> => {
    const file = await fileAt(address);
    return file === null ? null : (await fetch(file)).text();
  };
  /** Each tells whether it could be written. */
  const writing: Promise<boolean>[] = [];
  const setFile = async (
    node: Element,
    name: string,
    address: string,
  ): Promise<boolean> => {
    const file = await fileAt(new URL(address, document.baseURI).href);
    if (file !== null) copyOf.get(node)?.setAttribute(name, file);
    return file !== null;
  };

  // What no copy can show.

  /** Told by a function that only it knows. */
  const isWebKit = CSS.supports(
    "background-image",
    'filter(url("a"), opacity(1))',
  );
  const isScrolled = (node: Element): boolean =>
    node !== document.scrollingElement &&
    (node.scrollTop !== 0 || node.scrollLeft !== 0);
  /** Held at an edge of a view that scrolls, which the copy has none of. */
  const isStuck = (node: Element): boolean => {
    const style = getComputedStyle(node);
    if (style.position !== "sticky") return false;
    let list = node.parentElement;
    while (list !== null && getComputedStyle(list).overflowY === "visible")
      list = list.parentElement;
    const isOfPage = list === null || list === body || list === root;
    return (
      style.bottom !== "auto" ||
      (list !== null && isScrolled(list)) ||
      (isOfPage && (scroll.x !== 0 || scroll.y !== 0))
    );
  };
  const isBeyondACopy = (node: Element): boolean =>
    node.shadowRoot !== null ||
    customElements.get(node.localName) !== undefined ||
    node.matches(
      "video, audio[controls], iframe, frame, object, embed, input:is([type=file], [type=image], [type=checkbox]:indeterminate), :modal, :popover-open",
    ) ||
    node.querySelector(
      ":scope > :is(animate, animateTransform, animateMotion, set)",
    ) !== null ||
    // A part it takes from another file.
    (node instanceof SVGUseElement && !node.href.baseVal.startsWith("#")) ||
    (node.matches("input, textarea, select") && isScrolled(node)) ||
    // In an image, WebKit knows these fields only as text.
    (isWebKit &&
      node.matches(
        "input:is([type=color], [type=date], [type=time], [type=datetime-local], [type=month], [type=week])",
      )) ||
    isStuck(node);
  /** What a script drew, or null where it cannot be read: WebGL reads empty. */
  const readCanvas = (canvas: HTMLCanvasElement): string | null => {
    const sample = document.createElement("canvas");
    sample.width = sample.height = 64;
    const context = sample.getContext("2d");
    if (context === null) return null;
    try {
      context.drawImage(canvas, 0, 0, 64, 64);
      const [first, ...others] = new Uint32Array(
        context.getImageData(0, 0, 64, 64).data.buffer,
      );
      return others.every((pixel) => pixel === first)
        ? null
        : canvas.toDataURL();
    } catch {
      return null;
    }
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
    // Its file can be of another size than it counts as, or not be here yet.
    if (!complete || node.currentSrc !== node.src) keepBox(node);
    for (const name of ["srcset", "sizes", "loading"])
      copy.removeAttribute(name);
    copy.setAttribute("decoding", "sync");
    // One that could not load is shown as missing in the copy as well.
    if (complete && naturalWidth === 0) return;
    if (complete && inPicture.has(node))
      writing.push(setFile(node, "src", node.currentSrc));
    // One out of the picture still takes the room of its size.
    else copy.setAttribute("src", blankImage(naturalWidth, naturalHeight));
  };
  /** One without a box is a part that other shapes use: a pattern, a mask. */
  const writeImageInDrawing = (
    node: SVGImageElement | SVGFEImageElement,
  ): void => {
    const address = node.href.baseVal;
    if (
      !address.startsWith("#") &&
      (inPicture.has(node) || isEmpty(node.getBoundingClientRect()))
    )
      writing.push(setFile(node, "href", address));
  };
  const writeCanvas = (node: HTMLCanvasElement, copy: Element): boolean => {
    // Where no script runs, a canvas is an empty box.
    copy.replaceChildren();
    keepBox(node);
    if (!inPicture.has(node)) return true;
    const drawn = readCanvas(node);
    const { backgroundImage, backgroundColor } = getComputedStyle(node);
    setStyles(node, {
      background: `url("${drawn}") 0 0 / 100% 100% no-repeat content-box, ${backgroundImage} ${backgroundColor}`,
    });
    return drawn !== null;
  };
  const writeState = (node: Element, copy: Element): void => {
    if (node instanceof HTMLImageElement) writeImage(node, copy);
    else if (
      node instanceof SVGImageElement ||
      node instanceof SVGFEImageElement
    )
      writeImageInDrawing(node);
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
    else if (node.matches("script")) copy.textContent = "";
    else if (node.matches("noscript, [data-traycer-html-scrollbars]"))
      setStyles(node, { display: "none" });
  };
  /** False where the picture would have a hole in it. */
  const writeElement = (node: Element, copy: Element): boolean => {
    if (isBeyondACopy(node)) {
      if (inPicture.has(node)) return false;
      keepBox(node);
      setStyles(node, { visibility: "hidden" });
    }
    if (node instanceof HTMLCanvasElement) return writeCanvas(node, copy);
    writeState(node, copy);
    return true;
  };

  // Lists, which the copy would show from their start and with their bars.

  const hasBars = (list: HTMLElement): boolean => {
    const style = getComputedStyle(list);
    const borders = [
      style.borderLeftWidth,
      style.borderRightWidth,
      style.borderTopWidth,
      style.borderBottomWidth,
    ].reduce((sum, border) => sum + Number.parseFloat(border), 0);
    const room = list.clientWidth + list.clientHeight + borders;
    return list.offsetWidth + list.offsetHeight > room + 2;
  };
  const moveContents = (list: Element, copy: Element): void => {
    const [left, top] = [`${-list.scrollLeft}px`, `${-list.scrollTop}px`];
    // Text has no style to move it by. What holds it bears a name that no rule
    // of the page is about.
    for (const text of Array.from(copy.childNodes))
      if (text instanceof Text && text.data.trim() !== "") {
        const moved = make("traycer-text");
        text.replaceWith(moved);
        moved.append(text);
        moved.style.cssText = `position:relative;left:${left};top:${top}`;
      }
    for (const child of list.children)
      setStyles(
        child,
        getComputedStyle(child).display === "inline"
          ? { position: "relative", left, top }
          : { translate: `${left} ${top}` },
      );
  };
  const writeLists = (): void => {
    for (const [node, copy] of copyOf) {
      if (!(node instanceof HTMLElement)) continue;
      const canShowBars =
        node.scrollWidth > node.clientWidth ||
        node.scrollHeight > node.clientHeight ||
        getComputedStyle(node).overflow.includes("scroll");
      if (canShowBars && !hasBars(node))
        setStyles(node, { "scrollbar-width": "none" });
      if (isScrolled(node) && !node.matches("input, textarea, select"))
        moveContents(node, copy);
    }
  };

  // Animations, which the copy would start over: it keeps the moment instead.

  const lastRules = [
    "*,::before,::after{animation:none!important;transition:none!important}",
  ];
  const keepMoment = (effect: KeyframeEffect, target: Element): void => {
    const { pseudoElement } = effect;
    const now = getComputedStyle(target, pseudoElement);
    const moment: Record<string, string> = {};
    for (const name of effect.getKeyframes().flatMap(Object.keys)) {
      const property = name.replace(/[A-Z]/g, (l) => `-${l.toLowerCase()}`);
      const value = now.getPropertyValue(property);
      if (value !== "") moment[property] = value;
    }
    if (pseudoElement === null) {
      setStyles(target, moment);
      return;
    }
    const mark = `data-traycer-moment-${lastRules.length}`;
    copyOf.get(target)?.setAttribute(mark, "");
    const declarations = Object.entries(moment)
      .map(([name, value]) => `${name}:${value}!important`)
      .join(";");
    lastRules.push(`[${mark}]${pseudoElement}{${declarations}}`);
  };
  const keepMoments = (): void => {
    for (const { effect } of document.getAnimations())
      if (effect instanceof KeyframeEffect && effect.target !== null)
        keepMoment(effect, effect.target);
  };

  // Styles, with only the files that the picture needs.

  // In the image the page's root is no longer the root: it goes by a name.
  const ROOT = "data-traycer-root";
  const TARGET = "data-traycer-target";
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
  const contentShown = stylesShown.map(({ content }) => content).join();
  const imagesShown = stylesShown
    .flatMap((style) => [
      style.backgroundImage,
      style.maskImage,
      style.borderImageSource,
      style.listStyleImage,
    ])
    .concat(contentShown)
    .join();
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
  const unread = new Set<string>();
  // Some hold a whole picture. WebKit finds nothing in a text that long with a
  // pattern that has a choice inside a repetition.
  const ADDRESS = /url\(\s*(["']?)(.*?)(?<!\\)\1\s*\)/gi;
  const isOfFile = (path: string): boolean => !/^(?:data:|#|$)/i.test(path);
  /** `css` with what `written` makes of each file that `pattern` finds. */
  const withFiles = async (
    css: string,
    pattern: RegExp,
    base: string,
    written: (address: string, path: string) => Promise<string | null>,
  ): Promise<string> => {
    let text = css;
    for (const [whole, , path] of css.matchAll(pattern)) {
      if (!isOfFile(path)) continue;
      const address = new URL(path.replace(/\\(.)/g, "$1"), base).href;
      const file = await written(address, path);
      if (file === null) unread.add(address);
      else text = text.replaceAll(whole, file || whole);
    }
    return text;
  };
  // Such as a first letter, whose style no script can read.
  const RULE_OF_OTHER_PART =
    /:(?::(?!before|after|marker)|first-l)[\w-]+[^{}]*\{[^{}]*\}/gi;
  const filesInStyles = new Set<string>();
  const fileInStyle = async (address: string): Promise<string | null> => {
    filesInStyles.add(address);
    const file = await fileAt(address);
    return file === null ? null : `url("${file}")`;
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
    const settled = css
      .replace(/:root\b/g, `[${ROOT}]`)
      // In an image nothing is a link, and no address points into it.
      .replace(/:(?:-webkit-)?(?:any-)?link\b/g, "[href]")
      .replace(/:target\b(?!-)/g, `[${TARGET}]`)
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
        if (imported.has(address)) return "";
        imported.add(address);
        const sheet = await textAt(address);
        return sheet === null
          ? null
          : `@import url("data:text/css;charset=utf-8,${encodeURIComponent(await selfContained(sheet, address))}")`;
      },
    );
    const otherParts = settled.match(RULE_OF_OTHER_PART)?.join() ?? "";
    return decodedAtOnce(
      await withFiles(
        await withFonts(withImports, base),
        ADDRESS,
        base,
        async (address, path) =>
          imagesShown.includes(address) || otherParts.includes(path)
            ? fileInStyle(address)
            : "",
      ),
    );
  };
  const rulesOf = (sheet: CSSStyleSheet): string[] =>
    Array.from(sheet.cssRules, (rule) => rule.cssText);
  /** What a style element says, or its rules once a script changed them. */
  const styleOf = (sheet: CSSStyleSheet, text: string): string => {
    const written = new CSSStyleSheet();
    written.replaceSync(text);
    const rules = rulesOf(sheet);
    const isAsWritten =
      rulesOf(written).join() ===
      rules.filter((rule) => !rule.startsWith("@import")).join();
    return isAsWritten ? text : rules.join("\n");
  };
  const writeSheet = async (sheet: CSSStyleSheet): Promise<boolean> => {
    const owner = sheet.ownerNode;
    if (!(owner instanceof Element)) return true;
    const style = make("style");
    copyOf.get(owner)?.replaceWith(style);
    if (sheet.disabled || !matchMedia(sheet.media.mediaText).matches)
      return true;
    const css =
      sheet.href === null
        ? styleOf(sheet, owner.textContent)
        : await textAt(sheet.href);
    if (css === null) return false;
    style.textContent = await selfContained(
      css,
      sheet.href ?? document.baseURI,
    );
    return true;
  };
  const writeInlineStyle = async (copy: Element): Promise<boolean> => {
    const style = copy.getAttribute("style") ?? "";
    copy.setAttribute("style", await selfContained(style, document.baseURI));
    return true;
  };
  /** The styles every other one goes before. */
  const writeLastStyle = async (): Promise<boolean> => {
    const adopted = document.adoptedStyleSheets.flatMap(rulesOf).join("\n");
    const last = make("style");
    page.append(last);
    last.textContent = [
      await selfContained(adopted, document.baseURI),
      ...lastRules,
    ].join("\n");
    return true;
  };
  /** A script's own font is in no style, so the copy would write in another. */
  const isWrittenByScript = ([name, family]: [string, string]): boolean =>
    !fontsInStyles.has(name) &&
    Array.from(inPicture).some((node) =>
      getComputedStyle(node).fontFamily.includes(family),
    );
  /** Whether some way to name a file was not seen in the styles. */
  const missesFile = (): boolean =>
    Array.from(imagesShown.matchAll(ADDRESS)).some(
      ([, , address]) => isOfFile(address) && !filesInStyles.has(address),
    );
  const writeStyles = async (): Promise<boolean> => {
    writing.push(
      ...Array.from(document.styleSheets, writeSheet),
      ...Array.from(page.querySelectorAll("[style*='url(']"), writeInlineStyle),
      writeLastStyle(),
    );
    return (
      !(await Promise.all(writing)).includes(false) &&
      unread.size === 0 &&
      !missesFile() &&
      // What stands in the place of text cannot be blended.
      !(isWebKit && contentShown.includes("url(")) &&
      !Array.from(fontsLoaded).some(isWrittenByScript)
    );
  };

  // The page itself.

  const isDark =
    own.colorScheme.includes("dark") &&
    (!own.colorScheme.includes("light") ||
      matchMedia("(prefers-color-scheme:dark)").matches);
  const colorScheme = isDark ? "dark" : "light";
  // What is behind a page goes on where the page is wider than its root.
  const behindPage = [own, getComputedStyle(body)];
  const pageColour = behindPage.find(
    ({ backgroundColor }) => backgroundColor !== "rgba(0, 0, 0, 0)",
  )?.backgroundColor;
  const hasPictureOutThere =
    scroll.x !== 0 &&
    behindPage.some(({ backgroundImage }) => backgroundImage !== "none");
  const writePage = (): void => {
    page.setAttribute(ROOT, "");
    const target = document.querySelector(":target");
    if (target !== null) copyOf.get(target)?.setAttribute(TARGET, "");
    setStyles(root, {
      display: "flow-root",
      "min-height": "100%",
      color: own.color,
      "color-scheme": colorScheme,
      // The view cuts what the root and the body say to cut.
      overflow: "visible",
    });
    if (own.overflowY === "visible") setStyles(body, { overflow: "visible" });
    if (scroll.x !== 0 || scroll.y !== 0)
      setStyles(root, {
        position: "relative",
        left: `${-scroll.x}px`,
        top: `${-scroll.y}px`,
        "box-shadow": `0 0 0 ${view.width + scroll.x}px ${pageColour}`,
      });
    const first = make("style");
    first.textContent =
      "@layer traycer{a[href]{color:LinkText;text-decoration:underline}}";
    page.prepend(first);
  };

  // The image, which has to be good XML, as a page need not be.

  const PLACED = "data-traycer-placed";
  const markupOfCopy = (): string => {
    copyOf.get(placed)?.setAttribute(PLACED, "");
    const comments = page.ownerDocument.createNodeIterator(
      page,
      NodeFilter.SHOW_COMMENT,
    );
    for (
      let comment = comments.nextNode();
      comment !== null;
      comment = comments.nextNode()
    )
      comment.parentNode?.removeChild(comment);
    for (const copy of copies)
      for (const { name, namespaceURI } of Array.from(copy.attributes))
        if (namespaceURI === null && !/^[a-z_][\w.-]*$/i.test(name))
          copy.removeAttribute(name);
    return new XMLSerializer().serializeToString(page);
  };
  const paint = async (
    markup: string,
    look: { readonly background: string; readonly rules: string },
    scale: number,
  ): Promise<HTMLCanvasElement | null> => {
    const image = new Image();
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${view.width}" height="${view.height}" style="all:initial!important;display:block!important;width:${view.width}px!important;height:${view.height}px!important;font-size:${own.fontSize}!important;color-scheme:${colorScheme}!important;background:${look.background}!important"><style>${look.rules}</style><foreignObject width="${root.clientWidth}" height="${view.height}" style="overflow:visible;font-size:medium">${markup}</foreignObject></svg>`,
    )}`;
    try {
      await image.decode();
    } catch {
      return null;
    }
    const left = picture.left - drawnView.left;
    const top = picture.top - drawnView.top;
    const width = picture.right - picture.left;
    const height = picture.bottom - picture.top;
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(width * scale);
    canvas.height = Math.ceil(height * scale);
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
  const areaDrawn = (canvas: HTMLCanvasElement): Area | null => {
    const { width, height } = canvas;
    const context = canvas.getContext("2d");
    if (context === null) return null;
    const pixels = context.getImageData(0, 0, width, height).data;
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
   * Whether the copy has the element where the page has it. An image can lay a
   * long page out a little differently, and would then show what is beside it.
   */
  const isInPlace = async (markup: string): Promise<boolean> => {
    const alone = await paint(
      markup,
      {
        background: "none",
        rules: `*,::before,::after{visibility:hidden!important}[${PLACED}],[${PLACED}] :is(td,th){visibility:visible!important;opacity:1!important;background:#000!important;color:transparent!important;box-shadow:inset 0 0 0 9999px #000!important;border-color:#000!important;border-radius:0!important;clip-path:none!important;mask:none!important;filter:none!important}[${PLACED}]::marker{color:transparent!important}`,
      },
      1,
    );
    const drawn = alone === null ? null : areaDrawn(alone);
    return (
      drawn !== null &&
      [
        drawn.left - (shown.left - picture.left),
        drawn.right - (shown.right - picture.left),
        drawn.top - (shown.top - picture.top),
        drawn.bottom - (shown.bottom - picture.top),
      ].every((difference) => Math.abs(difference) <= 5)
    );
  };

  if (hasPictureOutThere) return null;
  for (const [node, copy] of copyOf) if (!writeElement(node, copy)) return null;
  writeLists();
  keepMoments();
  writePage();
  if (!(await writeStyles())) return null;
  const markup = markupOfCopy();
  if (!(await isInPlace(markup))) return null;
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
  return canvas === null ? null : canvas.toDataURL("image/png");
}
