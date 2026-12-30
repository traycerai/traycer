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
  /** How many pixels its canvases hold: each has to be read and made a file. */
  readonly mostCanvasPixels: number;
  /** Whether the page draws an element: one that is hidden can keep its box. */
  readonly isDrawn: (element: Element) => boolean;
  /** The bytes of a file that came with the page. Any other can have changed. */
  readonly sizeOfOwnFile: (address: string) => number | null;
  /** `null` for one that is known to be too heavy. */
  readonly fileOfCanvas: (canvas: HTMLCanvasElement) => string | null;
  /** Ends the drawing, with the files it still reads. */
  readonly signal: AbortSignal;
}

/**
 * Draws an element, with the page around it, as the page shows them now, and
 * gives a PNG as a data URL. Where the page is on the screen does not matter:
 * what is drawn is a copy of the page made into an image. It does matter how the
 * page is scrolled: of an element, what is out of the page's own view is not in
 * the picture.
 *
 * An image runs no script, loads no file, and has nothing in it scrolled or
 * moving. Files and typed text are written into the copy. What a copy could only
 * imitate, such as a scrolled list or an animation, is refused instead, and so
 * is what is rare and would take code to get right: the promise rejects, and the
 * caller has a photograph to fall back on.
 *
 * Serialized into the page (`canvas-bootstrap.ts`): keep every helper inside.
 */
export async function drawElement(
  element: Element,
  drawing: ElementDrawing,
): Promise<string> {
  const refuse: (why: string) => never = (why) => {
    throw new Error(`Not drawn: ${why}`);
  };
  type Area = Pick<DOMRect, "left" | "top" | "right" | "bottom">;
  const meet = (a: Area, b: Area): Area => ({
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right),
    bottom: Math.min(a.bottom, b.bottom),
  });
  const isEmpty = ({ left, top, right, bottom }: Area): boolean =>
    right <= left || bottom <= top;

  drawing.signal.throwIfAborted();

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
  /** As the page has it: in the address, or a file that came with it and stays. */
  const fileAt = async (address: string): Promise<Blob> => {
    const size = address.startsWith("data:")
      ? address.length
      : drawing.sizeOfOwnFile(address);
    pay(size ?? refuse(`a file that is not the page's own: ${address}`));
    const response = await fetch(address, {
      signal: drawing.signal,
      redirect: "error",
    });
    return response.ok ? response.blob() : refuse(`no file at ${address}`);
  };

  // A page can change whenever it is waited for, and a picture is of one moment.
  // So what its own reading would have to wait for comes first: the rules in the
  // files of sheets. After that all is taken from the page in one go, and then
  // only files are waited for, which stay as they are.

  /** A document in which the browser reads styles and applies none. */
  const reader = document.implementation.createHTMLDocument("");
  const applies = ({ disabled, media }: CSSStyleSheet): boolean =>
    !disabled && matchMedia(media.mediaText).matches;
  const readable = (sheet: CSSStyleSheet): CSSRule[] | null => {
    try {
      return Array.from(sheet.cssRules);
    } catch {
      return null;
    }
  };
  /**
   * A page may not read a sheet that it links, not even one of its own files.
   * Then no script can have changed the rules, and the file says them. It has
   * to be in the letters in which it is read here.
   */
  const rulesInFiles = new Map<CSSStyleSheet, CSSRule[]>();
  const readFileOf = async (sheet: CSSStyleSheet): Promise<void> => {
    if (!applies(sheet) || readable(sheet) !== null) return;
    const isReadAsUtf8 =
      document.characterSet === "UTF-8" &&
      document.querySelector("link[charset]") === null;
    const file = await fileAt(sheet.href ?? refuse("a sheet of no file"));
    const css = new TextDecoder("utf-8", { fatal: true }).decode(
      await file.arrayBuffer(),
    );
    const saysOther =
      /charset=(?!utf-8)/i.test(file.type) ||
      /^@charset (?!"utf-8";)/i.test(css);
    if (!isReadAsUtf8 || saysOther) refuse("a sheet in other letters");
    const style = reader.createElement("style");
    style.textContent = css;
    reader.head.append(style);
    rulesInFiles.set(
      sheet,
      Array.from(style.sheet?.cssRules ?? refuse("a style not read")),
    );
  };
  await Promise.all(Array.from(document.styleSheets, readFileOf));

  // What is drawn. Every box here is where the page has it now.

  const root = document.documentElement;
  const { body } = document;
  const own = getComputedStyle(root);
  /** What the page is laid out in: its view without its scroll bars. */
  const view = { width: root.clientWidth, height: root.clientHeight };

  if (window.scrollX !== 0) refuse("a page scrolled to the side");
  /** An element with some of the page around it, as far as the view goes. */
  const withMargin = (part: Element, margin: number): Area => {
    const { left, top, right, bottom } = part.getBoundingClientRect();
    // In whole pixels, so that lines come out as sharp as they are.
    return {
      left: Math.round(Math.max(0, left - margin)),
      top: Math.round(Math.max(0, top - margin)),
      right: Math.round(Math.min(view.width, right + margin)),
      bottom: Math.round(Math.min(view.height, bottom + margin)),
    };
  };
  const picture = withMargin(element, drawing.margin);
  // A part of a drawing has no box of its own to look for later.
  const placed =
    element instanceof SVGElement
      ? (element.ownerSVGElement ?? element)
      : element;
  /** Where it is looked for: what moves out of the picture has to be seen too. */
  const surroundings = withMargin(placed, 10);
  /** What the lists around an element leave of an area of it. */
  const cutByLists = (part: Element, area: Area): Area => {
    let shown = area;
    for (
      let around = part.parentElement;
      around !== null && around !== body && around !== root;
      around = around.parentElement
    )
      if (getComputedStyle(around).overflow !== "visible")
        shown = meet(shown, around.getBoundingClientRect());
    return shown;
  };
  /** What of an element is to be seen there, by the lists around it too. */
  const partShown = (part: Element, there: Area): Area => {
    const { left, top, right, bottom } = part.getBoundingClientRect();
    // A line in a drawing has no height of its own.
    const least = part instanceof SVGElement ? 1 : 0;
    const box = {
      left,
      top,
      right: Math.max(right, left + least),
      bottom: Math.max(bottom, top + least),
    };
    return cutByLists(part, meet(there, box));
  };
  // The drawing that a part belongs to can show where the part does not.
  if (!drawing.isDrawn(element) || isEmpty(partShown(element, picture)))
    refuse("an element with nothing to see");
  const shown = partShown(placed, surroundings);
  /** Where a part of a drawing was picked. One with html has parts of its own. */
  const shapePlace = ((): Area | null => {
    const hasParts = element.matches("foreignObject, :has(foreignObject)");
    return placed === element || hasParts ? null : partShown(element, shown);
  })();
  const {
    left: start,
    top,
    right: end,
    bottom,
  } = placed.getBoundingClientRect();
  /** By the view, so that neither end tells where it stands. */
  const isCutAtBothEnds =
    (start < 0 && end > view.width) || (top < 0 && bottom > view.height);

  const nodes = Array.from(document.querySelectorAll("*"));
  /** With those that are hidden, or have no box: what is before one can show. */
  const rendered = nodes.filter(
    (node) =>
      node.checkVisibility({ opacityProperty: true }) ||
      getComputedStyle(node).display === "contents",
  );
  const visible = rendered.filter((node) =>
    node.checkVisibility({ visibilityProperty: true }),
  );
  /** A filter with a length, or one of the page's own, shows far from its box. */
  const reachesFar = rendered.filter((node) =>
    /px|url/.test(getComputedStyle(node).filter),
  );
  const isInPicture = (node: Element): boolean =>
    !isEmpty(meet(picture, node.getBoundingClientRect())) ||
    reachesFar.some((far) => far.contains(node));
  // The background of the first two is that of the whole page.
  const inPicture = new Set<Element>([
    root,
    body,
    ...visible.filter(isInPicture),
  ]);

  // The copy, in a document like the one that the image will be, which loads and
  // runs nothing. The page's elements are in it as they are on the page, with
  // nothing beside them: a style can tell.

  const SVG = "http://www.w3.org/2000/svg";
  const image = document.implementation.createDocument(SVG, "svg");
  const makeStyle = (): SVGStyleElement => image.createElementNS(SVG, "style");
  // Of what is important in layers, the first goes before all others.
  const [looks, helpers] = [makeStyle(), makeStyle()];
  const [fonts, styles] = [makeStyle(), makeStyle()];
  const holder = image.createElementNS(SVG, "foreignObject");
  image.documentElement.append(looks, helpers, fonts, styles, holder);
  image.documentElement.setAttribute("width", String(window.innerWidth));
  image.documentElement.setAttribute("height", String(window.innerHeight));
  holder.setAttribute("width", String(view.width));
  holder.setAttribute("height", String(view.height));
  const page = image.importNode(root, true);
  const copies = [page, ...page.querySelectorAll("*")];
  const copyOf = new Map(nodes.map((node, index) => [node, copies[index]]));
  /** What an element's own style says. */
  const styleOf = (element: Element | undefined): CSSStyleDeclaration | null =>
    element instanceof HTMLElement || element instanceof SVGElement
      ? element.style
      : null;
  const setStyles = (node: Element, styles: Record<string, string>): void => {
    for (const [name, value] of Object.entries(styles))
      styleOf(copyOf.get(node))?.setProperty(name, value, "important");
  };

  // What goes into the image, each file as an address that holds it.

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
      (bytes.includes("<svg") && /<animate|<set\b|@keyframes/.test(bytes))
    )
      refuse("a picture that moves");
  };
  const dataUrlOf = (file: Blob): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") resolve(reader.result);
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  const encode = async (address: string): Promise<string> => {
    const file = await fileAt(address);
    await checkIsStill(file);
    return address.startsWith("data:")
      ? address
      : (await dataUrlOf(file)) + new URL(address).hash;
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
  /** The attributes that get a file, begun all at once: none fails unheard. */
  const files: [copy: Element, name: string, address: string][] = [];

  // What no copy can show.

  /**
   * What it holds can lie by its depth, or it hides its back and can show that.
   * An image has the first by their order, and shows the second.
   */
  const isInDepth = (node: Element): boolean =>
    getComputedStyle(node).transformStyle === "preserve-3d" ||
    ["", "::before", "::after"].some((part) => {
      const { backfaceVisibility, transform, rotate, translate, scale } =
        getComputedStyle(node, part || null);
      return (
        backfaceVisibility === "hidden" &&
        (transform.startsWith("matrix3d") ||
          rotate.includes(" ") ||
          // One that has a value for depth takes no other.
          (translate !== "none" &&
            !CSS.supports("translate", `${translate} 0px`)) ||
          (scale !== "none" && !CSS.supports("scale", `${scale} 1`)))
      );
    });
  const checkPage = (): void => {
    if (rendered.some(isInDepth)) refuse("a page with boxes in depth");
    // Whatever moves can move something into the picture, or out of it.
    const isInMotion =
      document.getAnimations().length > 0 ||
      document.querySelector(
        "marquee, svg :is(animate, animateTransform, animateMotion, set, feImage)",
      ) !== null;
    if (isInMotion) refuse("a page in motion");
    const isBare = (style: CSSStyleDeclaration): boolean =>
      style.backgroundImage === "none" &&
      style.backgroundColor === "rgba(0, 0, 0, 0)";
    // The page takes the body's then. A picture of its own it shows again and
    // again, where its root is not as high as all of it.
    if (
      (isBare(own) && !isBare(getComputedStyle(body))) ||
      (own.backgroundImage !== "none" && root.offsetHeight < root.scrollHeight)
    )
      refuse("a ground that is not the copy's");
    // What a search in the page found is marked by the app.
    const marks = Array.from(CSS.highlights.keys());
    if (marks.some((name) => !name.startsWith("traycer-")))
      refuse("a text that a script marked");
    // By it a page has its text grow with the system's. An image does not.
    if (document.querySelector('meta[name="text-scale" i]') !== null)
      refuse("text of the system's size");
    const pixels = Array.from(inPicture)
      .filter((node) => node instanceof HTMLCanvasElement)
      .reduce((sum, { width, height }) => sum + width * height, 0);
    if (pixels > drawing.mostCanvasPixels)
      refuse("canvases of too many pixels");
  };
  checkPage();
  const hasPageBars =
    window.innerWidth !== view.width || window.innerHeight !== view.height;
  const isScrolled = (node: Element): boolean =>
    node !== document.scrollingElement &&
    (node.scrollTop !== 0 || node.scrollLeft !== 0);
  /** Can be held at an edge of the view, where the copy would not have it. */
  const isStuck = (node: Element): boolean => {
    const { position, bottom } = getComputedStyle(node);
    return position === "sticky" && (window.scrollY !== 0 || bottom !== "auto");
  };
  /**
   * By the height of the page's view, for which its moved copy has its own. Of a
   * part, such as `::after`, no script is told whether it is.
   */
  const isPlacedByView = (node: Element): boolean => {
    if (window.scrollY === 0) return false;
    const isStatic = (box: Element): boolean =>
      getComputedStyle(box).position === "static";
    const isOnPage = (box: Element | null): boolean =>
      box === null || (isStatic(box) && isOnPage(box.parentElement));
    const isPartPlaced = ["::before", "::after"].some((part) => {
      const { content, position } = getComputedStyle(node, part);
      return content !== "none" && position === "absolute";
    });
    if (isPartPlaced && isOnPage(node)) return true;
    const said = node.computedStyleMap();
    const byHeight = ["top", "height", "min-height", "max-height"];
    return (
      String(said.get("position")) === "absolute" &&
      (String(said.get("bottom")) !== "auto" ||
        byHeight.some((name) => String(said.get(name)).includes("%"))) &&
      isOnPage(node.parentElement)
    );
  };
  /** In the browser's own colour, which no script is told for one followed. */
  const isPlainLink = (node: Element): boolean =>
    node.matches("a[href]") &&
    ["rgb(0, 0, 238)", "rgb(158, 158, 255)"].includes(
      getComputedStyle(node).color,
    );
  /** Shows a ring, or a grip to make it larger, which an image does not have. */
  const isHandled = (node: Element): boolean => {
    const { resize, overflow } = getComputedStyle(node);
    return (
      node.matches(":focus") || (resize !== "none" && overflow !== "visible")
    );
  };
  /** Says something that no attribute does. */
  const isOddField = (node: Element): boolean =>
    node instanceof HTMLSelectElement
      ? !node.multiple && node.size < 2 && node.selectedIndex === -1
      : node instanceof HTMLInputElement &&
        (node.validity.badInput || node.validity.customError);
  /** Its blur runs over its edges in an image. */
  const blursWhatIsBehind = (node: Element): boolean =>
    getComputedStyle(node).backdropFilter.includes("(");
  const isBeyondACopy = (node: Element): boolean =>
    node.shadowRoot !== null ||
    customElements.get(node.localName) !== undefined ||
    // Inside `:is()`, a state that the engine does not know is passed over.
    node.matches(
      ":is(video, audio[controls], iframe, frame, object, embed, input:is([type=file], [type=image], [type=color], [type=date], [type=time], [type=datetime-local], [type=month], [type=week], [type=checkbox]:indeterminate), :modal, :popover-open, :fullscreen)",
    ) ||
    // A part it takes from another file.
    (node instanceof SVGUseElement && !node.href.baseVal.startsWith("#")) ||
    blursWhatIsBehind(node) ||
    // Its place counts the page's own bars, which an image has none of.
    (hasPageBars &&
      getComputedStyle(node).backgroundAttachment.includes("fixed")) ||
    isScrolled(node) ||
    isStuck(node) ||
    isPlacedByView(node) ||
    isHandled(node) ||
    isOddField(node);
  /** Where an element shows, with what stands out of it and its shadows. */
  const reachOf = (node: Element): Area => {
    const { left, top, right, bottom } = node.getBoundingClientRect();
    const { overflow, boxShadow } = getComputedStyle(node);
    const isOpen = overflow.includes("visible");
    // Its offset, its blur and its spread, whatever their signs are.
    const shadow = Array.from(boxShadow.matchAll(/[\d.]+(?=px)/g))
      .map(([size]) => Number(size))
      .reduce((sum, size) => sum + size, 0);
    return {
      left: left - shadow,
      top: top - shadow,
      right: Math.max(right, isOpen ? left + node.scrollWidth : right) + shadow,
      bottom:
        Math.max(bottom, isOpen ? top + node.scrollHeight : bottom) + shadow,
    };
  };
  /** Shows something that no script is told the place of. */
  const showsAnywhere = (node: Element): boolean =>
    getComputedStyle(node).display === "contents" ||
    ["::before", "::after"].some((part) => {
      const style = getComputedStyle(node, part);
      return (
        style.content !== "none" &&
        style.visibility === "visible" &&
        style.position !== "static"
      );
    });
  const showsInPicture = (node: Element): boolean =>
    inPicture.has(node) ||
    rendered.some(
      (part) =>
        node.contains(part) &&
        (showsAnywhere(part) ||
          (part.checkVisibility({ visibilityProperty: true }) &&
            !isEmpty(cutByLists(part, meet(picture, reachOf(part)))))),
    );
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
    if (!isHere || node.srcset !== "" || node.closest("picture") !== null) {
      const { objectFit } = getComputedStyle(node);
      if (isShown && /none|scale-down/.test(objectFit))
        refuse("a picture of another density");
      keepBox(node);
    }
    for (const name of ["srcset", "sizes", "loading"])
      copy.removeAttribute(name);
    copy.setAttribute("decoding", "sync");
    // One out of the picture still takes the room of its size.
    copy.setAttribute("src", blankImage(naturalWidth, naturalHeight));
    if (isShown) files.push([copy, "src", node.currentSrc]);
  };
  /** One without a box is a part that other shapes use: a pattern, a mask. */
  const writeImageInDrawing = (node: SVGImageElement, copy: Element): void => {
    const address = node.href.baseVal;
    if (address.startsWith("#")) return;
    for (const name of ["href", "xlink:href"]) copy.removeAttribute(name);
    if (inPicture.has(node) || isEmpty(node.getBoundingClientRect()))
      files.push([copy, "href", new URL(address, document.baseURI).href]);
  };
  const writeCanvas = (node: HTMLCanvasElement): void => {
    // Where no script runs, a canvas is an empty box.
    copyOf.get(node)?.replaceChildren();
    keepBox(node);
    if (!inPicture.has(node)) return;
    const style = getComputedStyle(node);
    const look = `${style.objectFit} ${style.backgroundImage} ${style.backgroundBlendMode} ${style.mixBlendMode} ${String(style.boxShadow.includes("inset"))}`;
    if (look !== "fill none normal normal false")
      refuse("a canvas that is more than its pixels");
    checkReadsWell(node);
    const file = drawing.fileOfCanvas(node) ?? refuse("a heavy canvas");
    pay(file.length);
    setStyles(node, {
      // Its pixels end at the round corners of its content, its colour does not.
      "background-clip": `content-box, ${style.backgroundClip}`,
      "background-image": `${inStyle(file)}, none`,
      "background-origin": "content-box",
      "background-position": "0 0",
      "background-repeat": "no-repeat",
      "background-size": "100% 100%",
    });
  };
  const writeState = (node: Element, copy: Element): void => {
    if (node instanceof HTMLImageElement) writeImage(node, copy);
    else if (node instanceof SVGImageElement) writeImageInDrawing(node, copy);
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
    // The styles that apply are written later, all in one.
    else if (node.matches("script, style")) copy.textContent = "";
    else if (node.matches("link")) copy.removeAttribute("href");
    else if (node.matches("noscript, [data-traycer-html-scrollbars]"))
      setStyles(node, { display: "none" });
  };
  const hasBars = (list: HTMLElement): boolean => {
    const style = getComputedStyle(list);
    const borders = ["left", "right", "top", "bottom"]
      .map((side) => style.getPropertyValue(`border-${side}-width`))
      .reduce((sum, border) => sum + Number.parseFloat(border), 0);
    const room = list.clientWidth + list.clientHeight + borders;
    return list.offsetWidth + list.offsetHeight > room + 2;
  };
  const writeElement = (node: Element, copy: Element): void => {
    // The image has to be good XML, as a page need not be.
    for (const { name, namespaceURI } of Array.from(copy.attributes))
      if (namespaceURI === null && !/^[a-z_][\w.-]*$/i.test(name))
        copy.removeAttribute(name);
    if (isBeyondACopy(node)) {
      if (showsInPicture(node)) refuse(`<${node.localName}>`);
      keepBox(node);
      setStyles(node, { visibility: "hidden" });
    }
    if (inPicture.has(node) && isPlainLink(node)) refuse("a plain link");
    writeState(node, copy);
    // An image shows bars where a list has none.
    if (
      node instanceof HTMLElement &&
      // A notes field is as wide as it is for its bars, shown or not.
      !(node instanceof HTMLTextAreaElement) &&
      getComputedStyle(node).overflow !== "visible" &&
      !hasBars(node)
    )
      setStyles(node, { "scrollbar-width": "none" });
  };

  // Styles. The browser reads them, and what it says of each rule is written into
  // the image. Asked again there, the rule has to say the same and to choose the
  // same elements as on the page. A kind of rule that is not here ends the
  // drawing.

  // In the image the page's root is no longer the root: it goes by a name.
  const ROOT = "data-traycer-root";
  /** What a selector is made of, or an escape or a string, which can look like it. */
  const PART = /\\.|"(?:[^"\\]|\\.)*"|::[\w-]+(?:\([^()]*\))?|:[\w-]+/g;
  const inImage = (selector: string): string =>
    selector.replace(PART, (part) => (part === ":root" ? `[${ROOT}]` : part));
  const hasLinks = document.querySelector(":any-link") !== null;
  /** Those that a rule styles, or styles a part of, such as what is before one. */
  const chosenBy = (
    { selectorText }: CSSStyleRule,
    from: Document,
  ): Element[] => {
    const selector = selectorText.replace(PART, (part) => {
      // No script is told which were followed, and in an image nothing is one.
      if (hasLinks && /^:(?:visited|(?:-webkit-)?(?:any-)?link)$/.test(part))
        refuse(`a style for ${part}`);
      return part.startsWith("::") ? ":not(_)" : part;
    });
    return Array.from(from.querySelectorAll(selector));
  };
  /** Where a variable is used, no script can always ask what came of it. */
  const namesPicture = (style: CSSStyleDeclaration): boolean =>
    Array.from(style).some(
      (name) =>
        name.startsWith("--") &&
        /url|image|src|\\/i.test(style.getPropertyValue(name)),
    );

  const faces: { css: string; base: string }[] = [];
  const written: CSSRule[] = [];
  const sayStyle = (rule: CSSStyleRule): string => {
    const { selectorText, style, cssRules } = rule;
    if (cssRules.length > 0) refuse("a rule in a rule");
    const chosen = chosenBy(rule, document);
    if (chosen.length === 0) return "";
    // One of a list could choose the same by the drawing that the copy is in.
    const names = selectorText.replace(PART, "");
    if (
      names.includes(",") &&
      /(?:^|[,(])\s*(?:svg|foreignObject)(?![\w-])[^,]*[\s>+~][^,\s]/.test(
        names,
      ) &&
      chosen.some((node) => node.closest("svg") === null)
    )
      refuse("a style for what is in a drawing, and for others");
    const selector = inImage(selectorText);
    if (namesPicture(style)) refuse("a picture in a variable");
    const css = style.cssText;
    // The style of such a part, as of a first letter, no script can ask for.
    if (/::(?!before|after)/.test(selector) && /\\|url\((?!"#)/.test(css))
      refuse("a picture on a part of an element");
    written.push(rule);
    return `${selector}{${css}}`;
  };
  const sayAll = (rules: Iterable<CSSRule>, base: string): string =>
    Array.from(rules, (rule) => say(rule, base)).join("\n");
  const say = (rule: CSSRule, base: string): string => {
    if (rule instanceof CSSStyleRule) return sayStyle(rule);
    if (rule instanceof CSSMediaRule || rule instanceof CSSSupportsRule) {
      const applies =
        rule instanceof CSSMediaRule
          ? matchMedia(rule.conditionText).matches
          : CSS.supports(rule.conditionText);
      return applies ? sayAll(rule.cssRules, base) : "";
    }
    if (rule instanceof CSSFontFaceRule) {
      faces.push({ css: rule.cssText, base });
      return "";
    }
    const kind = rule.constructor.name;
    // Nothing moves in an image, and it has no pages.
    if (/^CSS(?:Keyframes|Page|StartingStyle)Rule$/.test(kind)) return "";
    written.push(rule);
    if (rule instanceof CSSContainerRule)
      return `@container ${rule.conditionText}{${sayAll(rule.cssRules, base)}}`;
    return rule instanceof CSSPropertyRule ? rule.cssText : refuse(`a ${kind}`);
  };

  /**
   * What a style declares. The order counts only where two can speak of the same
   * thing: sides that go by the direction of the text, and `all`.
   */
  const declared = (style: CSSStyleDeclaration): string => {
    const names = Array.from(style);
    const all = names.map(
      (name) =>
        `${name}:${style.getPropertyValue(name)} ${style.getPropertyPriority(name)}`,
    );
    const isOrdered = names.some((name) =>
      /^all$|(?:^|-)(?:inline|block)(?:-|$)/.test(name),
    );
    return (isOrdered ? all : all.sort()).join(";");
  };
  const isForTheSame = (rule: CSSStyleRule, again: CSSStyleRule): boolean => {
    const chosen = chosenBy(rule, document);
    const chosenThere = chosenBy(again, image);
    const copied = chosenThere.filter((node) => page.contains(node));
    // The copy takes over the variables of what is around it.
    const addsVariables =
      copied.length < chosenThere.length &&
      chosen[0] !== root &&
      Array.from(rule.style).some((name) => name.startsWith("--"));
    return (
      !addsVariables &&
      chosen.length === copied.length &&
      chosen.every((node, index) => copyOf.get(node) === copied[index])
    );
  };
  const isSame = (rule: CSSRule, again: CSSRule): boolean => {
    if (rule instanceof CSSStyleRule && again instanceof CSSStyleRule)
      return (
        declared(rule.style) === declared(again.style) &&
        isForTheSame(rule, again)
      );
    return rule instanceof CSSContainerRule && again instanceof CSSContainerRule
      ? rule.conditionText === again.conditionText
      : rule.cssText === again.cssText;
  };
  const checkSaysTheSame = (): void => {
    const flat = (some: CSSRuleList): CSSRule[] =>
      Array.from(some).flatMap((rule) =>
        "cssRules" in rule && rule.cssRules instanceof CSSRuleList
          ? [rule, ...flat(rule.cssRules)]
          : [rule],
      );
    const there = flat(styles.sheet?.cssRules ?? refuse("a style not read"));
    if (
      there.length !== written.length ||
      !written.every((rule, index) => isSame(rule, there[index]))
    )
      refuse("a style that its rules do not say");
  };
  /** The same of an element's own style, which is in the copy as its text. */
  const checkOwnStyle = (element: Element): void => {
    const text = element.getAttribute("style");
    const style = styleOf(element);
    if (text === null || style === null) return;
    const again = reader.createElement("i");
    again.setAttribute("style", text);
    if (declared(again.style) !== declared(style))
      refuse("a style that its text does not say");
    if (namesPicture(style)) refuse("a picture in a variable");
  };

  // The files that styles name.

  /** An address in the browser's words, or a string, which can look like one. */
  const ADDRESS =
    /"[^"\\]*(?:\\[^][^"\\]*)*"|url\("((?!#)[^"\\]*(?:\\[^][^"\\]*)*)"\)/g;
  const addressesIn = (value: string): string[] =>
    Array.from(value.matchAll(ADDRESS))
      .filter(([said]) => said.startsWith("url"))
      .map(([, address]) => address.replace(/\\(.)/g, "$1"));
  const withoutFiles = (value: string): string =>
    value.replace(ADDRESS, (said) => (said.startsWith("url") ? "" : said));
  const inStyle = (file: string): string =>
    `url("${file.replace(/["\\]/g, "\\$&")}")`;
  const withFiles = async (value: string, base: string): Promise<string> => {
    const held = await Promise.all(
      addressesIn(value).map((address) => dataOf(new URL(address, base).href)),
    );
    return value.replace(ADDRESS, (said) =>
      said.startsWith("url") ? inStyle(held.shift() ?? "") : said,
    );
  };

  // Pictures in styles are taken from what the page has worked out of them.

  /** With a file, each of these is too rare for the code it would take. */
  const WITHOUT_FILES =
    "content -webkit-mask-image border-image-source list-style-image shape-outside filter clip-path offset-path fill stroke marker-start marker-mid marker-end";
  const SHOWS = "data-traycer-shows";
  /** The rule of each different one, with the part of an element it is on. */
  const backgrounds: string[] = [];
  const noteBackground = (node: Element, part: string): void => {
    const style = getComputedStyle(node, part || null);
    if (part !== "" && style.content === "none") return;
    const fileless = WITHOUT_FILES.split(" ").map((name) =>
      style.getPropertyValue(name),
    );
    if (addressesIn(fileless.join(" ")).length > 0)
      refuse("a file in a style that is not a background");
    if (part === "" && !inPicture.has(node)) return;
    const value = style.backgroundImage;
    // Many elements can show one large picture, and each is asked for it. That
    // takes about a 25th of the time that writing it does.
    pay(Math.ceil(value.length / 25));
    // Of a set the screen shows one, and an image, which has no screen, another.
    if (/paint\(|image-set\(/.test(withoutFiles(value)))
      refuse("a picture that is made or chosen while it is drawn");
    if (addressesIn(value).length === 0) return;
    const rule = `${part}{background-image:${value}!important}`;
    if (!backgrounds.includes(rule)) backgrounds.push(rule);
    const copy = copyOf.get(node);
    const ids = `${copy?.getAttribute(SHOWS) ?? ""} ${String(backgrounds.indexOf(rule))}`;
    copy?.setAttribute(SHOWS, ids);
    // Nothing goes before what is important here.
    if (part === "") styleOf(copy)?.removeProperty("background-image");
  };

  const writeStyles = (): void => {
    const sheets = [...document.styleSheets, ...document.adoptedStyleSheets];
    const said = sheets.filter(applies).map((sheet) => {
      const rules = readable(sheet) ?? rulesInFiles.get(sheet);
      const base = sheet.href ?? document.baseURI;
      return sayAll(rules ?? refuse("a sheet that just came"), base);
    });
    payForText(said.join("\n"));
    styles.textContent = said.join("\n");
    checkSaysTheSame();
    for (const node of rendered)
      for (const part of ["", "::before", "::after"])
        noteBackground(node, part);
    const fontsThere = Array.from(document.fonts, ({ status }) => status);
    if (
      fontsThere.length !== faces.length ||
      /loading|error/.test(fontsThere.join())
    )
      refuse("a font that is not there, or of a script");
    [...nodes, ...copies].forEach(checkOwnStyle);
  };
  const writeFiles = async (): Promise<void> => {
    const [fontRules, shows] = await Promise.all([
      Promise.all(faces.map(({ css, base }) => withFiles(css, base))),
      Promise.all(backgrounds.map((rule) => withFiles(rule, document.baseURI))),
      ...files.map(async ([copy, name, address]) => {
        copy.setAttribute(name, await dataOf(address));
      }),
    ]);
    fonts.textContent = fontRules.join("\n");
    const fontsSay = Array.from(fonts.sheet?.cssRules ?? [], (rule) =>
      withoutFiles(rule.cssText),
    );
    if (fontsSay.join() !== faces.map(({ css }) => withoutFiles(css)).join())
      refuse("a font that its rule does not say");
    // As important ones in a layer, they go before all that the page has.
    helpers.textContent = `@namespace html "http://www.w3.org/1999/xhtml";
@layer traycer{:root,:root>foreignObject{all:initial!important;direction:ltr!important;display:block!important;overflow:visible!important}
:root{width:100%!important;height:100%!important;font-size:${fontSize}!important;line-height:${lineHeight}!important;color-scheme:${colorScheme}!important}
:root>foreignObject{width:${view.width}px!important;height:${view.height}px!important}
html|a[href]{text-decoration:underline}
${shows.map((rule, id) => `[${SHOWS}~="${String(id)}"]${rule}`).join("\n")}}`;
  };

  // The page itself.

  const { fontSize, lineHeight, backgroundColor } = own;
  const isDark =
    own.colorScheme.includes("dark") &&
    (!own.colorScheme.includes("light") ||
      matchMedia("(prefers-color-scheme:dark)").matches);
  const colorScheme = isDark ? "dark" : "light";
  const writePage = (): void => {
    page.setAttribute(ROOT, "");
    holder.append(page);
    setStyles(root, {
      // As a root does, it keeps the margins of what is in it.
      display: own.display === "block" ? "flow-root" : own.display,
      "min-height": "100%",
      color: own.color,
      "color-scheme": colorScheme,
      // It is under all of the page, however high the root is.
      "background-color": "transparent",
      // The view cuts what the root and the body say to cut.
      overflow: "visible",
    });
    if (own.overflowY === "visible") setStyles(body, { overflow: "visible" });
    if (window.scrollY !== 0)
      setStyles(root, { position: "relative", top: `${-window.scrollY}px` });
  };

  // The image.

  /** The image as far as `area` goes, in pixels of the page. */
  const paint = async (
    look: string,
    area: Area,
    scale: number,
  ): Promise<HTMLCanvasElement> => {
    looks.textContent = `@layer look{${look}}`;
    const markup = new XMLSerializer()
      .serializeToString(image)
      // Not every comment of a page is one in XML.
      .replace(/<!--[^]*?-->/g, "");
    const drawn = new Image();
    drawn.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
    await drawn.decode();
    drawing.signal.throwIfAborted();
    const { left, top } = area;
    const [width, height] = [area.right - left, area.bottom - top];
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d");
    // Drawn larger than it is, an image is laid out anew for a larger view.
    context?.scale(scale, scale);
    context?.drawImage(drawn, -left, -top);
    return canvas;
  };
  const PLACED = "data-traycer-placed";
  const PICKED = "data-traycer-picked";
  const INNERMOST = "data-traycer-innermost";
  const holds = (around: Area, part: Area): boolean =>
    around.left <= part.left + 1 &&
    around.top <= part.top + 1 &&
    around.right >= part.right - 1 &&
    around.bottom >= part.bottom - 1;
  /** Where on a canvas each of its colours is. */
  const areasByColour = (canvas: HTMLCanvasElement): Map<number, Area> => {
    const { width, height } = canvas;
    const context = canvas.getContext("2d");
    const pixels = new Uint32Array(
      context?.getImageData(0, 0, width, height).data.buffer ?? [],
    );
    const areas = new Map<number, Area>();
    for (let y = 0; y < height; y += 1)
      for (let left = 0, right = 0; left < width; left = right) {
        const colour = pixels[y * width + left];
        while (right < width && pixels[y * width + right] === colour)
          right += 1;
        const known = areas.get(colour) ?? { left, top: y, right, bottom: y };
        areas.set(colour, {
          left: Math.min(known.left, left),
          top: known.top,
          right: Math.max(known.right, right),
          bottom: y + 1,
        });
      }
    return areas;
  };
  // What is looked for in the check of places. All of it is decided here, as the
  // page can change while the check waits for its image.

  /** Shows what is in it in other colours, or cuts it to a shape. */
  const isVeil = (node: Element): boolean => {
    const style = getComputedStyle(node);
    const look = `${style.opacity} ${style.filter} ${style.clipPath} ${style.maskImage} ${style.mixBlendMode} ${style.getPropertyValue("clip")}`;
    return look !== "1 none none none normal auto";
  };
  const parts = Array.from(placed.querySelectorAll("*"));
  const isUnderVeil = nodes.some(
    (node) => node !== placed && node.contains(placed) && isVeil(node),
  );
  const veils = parts.filter(
    (node) => isVeil(node) || getComputedStyle(node).zIndex.startsWith("-"),
  );
  const leaves = parts.filter(
    (node) =>
      node instanceof HTMLElement &&
      node.childElementCount === 0 &&
      // Its cells lie over it.
      !node.matches("col") &&
      inPicture.has(node),
  );
  /** Those that are whole in the picture. One that a list cuts off is not. */
  const wholeLeaves = leaves
    .map((node) => ({ node, place: node.getBoundingClientRect() }))
    .filter(
      ({ node, place }) =>
        !isEmpty(place) &&
        place.left >= shown.left &&
        place.top >= shown.top &&
        place.right <= shown.right &&
        place.bottom <= shown.bottom &&
        holds(partShown(node, shown), place),
    );
  /** Those that come out in the colour that they are given. */
  const innermost = wholeLeaves
    .filter(
      ({ node }) => !isUnderVeil && !veils.some((veil) => veil.contains(node)),
    )
    // As many as there are colours that a soft edge does not make of others. The
    // last, as what is off by a little in each row is so most at the end.
    .slice(-32 * 32)
    .map(({ node, place }, index) => {
      const [red, green] = [(index % 32) * 8, Math.floor(index / 32) * 8];
      return {
        isPicked: element.contains(node),
        copy: copyOf.get(node),
        place,
        colour: `rgb(${red},${green},255)`,
        pixel: 0xffff0000 + green * 256 + red,
      };
    });
  /** Where nothing is left to look for, the box alone would say too little. */
  const checkCanTell = (): void => {
    const isInDrawing = placed !== element;
    const needsPart =
      isCutAtBothEnds ||
      (isInDrawing ? shapePlace === null : wholeLeaves.length > 0);
    if (
      (isUnderVeil && (isInDrawing || leaves.length > 0)) ||
      (needsPart && !innermost.some(({ isPicked }) => isPicked))
    )
      refuse("an element that nothing tells the place of");
  };
  checkCanTell();
  const [placedCopy, pickedCopy] = [copyOf.get(placed), copyOf.get(element)];
  /**
   * The element, and the innermost parts of it, stand in the copy within 5 px of
   * where they stand on the page. An image can lay a page out a little
   * differently, by a pixel for each row of a table on a sharp screen, and what
   * comes after it would be cut off, or the picture be of what is beside. So
   * does a part of a drawing that was picked in it.
   */
  const paintPlaces = async (
    sought: typeof innermost,
  ): Promise<HTMLCanvasElement> => {
    placedCopy?.setAttribute(PLACED, "");
    for (const { copy, colour } of sought)
      copy?.setAttribute(INNERMOST, colour);
    pickedCopy?.setAttribute(PICKED, "");
    const filledWith = (colour: string): string =>
      `visibility:visible!important;opacity:1!important;background:${colour}!important;color:transparent!important;box-shadow:inset 0 0 0 9999px ${colour}!important;outline:2px solid ${colour}!important;outline-offset:-2px!important;border-color:${colour}!important;border-radius:0!important;clip-path:none!important;-webkit-mask:none!important;filter:none!important;object-fit:none!important;object-position:9999px!important`;
    const filled = await paint(
      `[${ROOT}],[${ROOT}] *,::before,::after{visibility:hidden!important}[${PLACED}],[${PLACED}] :is(td,th){${filledWith("#000")}}[${PLACED}] [${INNERMOST}]{${filledWith("var(--traycer-colour)")}}[${PLACED}]::marker{color:transparent!important}${sought.map(({ colour }) => `[${INNERMOST}="${colour}"]{--traycer-colour:${colour}}`).join("")}svg[${PLACED}] *{opacity:1!important;filter:none!important;clip-path:none!important;-webkit-mask:none!important}svg[${PLACED}] [${PICKED}],svg[${PLACED}] [${PICKED}] *{visibility:visible!important;fill:#fff!important;stroke:#fff!important}`,
      surroundings,
      1,
    );
    // A style of the page could tell a part by it in the picture.
    for (const { copy } of sought) copy?.removeAttribute(INNERMOST);
    placedCopy?.removeAttribute(PLACED);
    pickedCopy?.removeAttribute(PICKED);
    return filled;
  };
  const checkPlaces = async (): Promise<void> => {
    const filled = await paintPlaces(innermost);
    const areas = areasByColour(filled);
    /** How far each side of one lies outside of its place, or less than 0. */
    const outBy = (drawn: Area, place: Area): readonly number[] => [
      place.left - (surroundings.left + drawn.left),
      surroundings.left + drawn.right - place.right,
      place.top - (surroundings.top + drawn.top),
      surroundings.top + drawn.bottom - place.bottom,
    ];
    /** Where all that is drawn in such colours is. */
    const drawnIn = (isMeant: (colour: number) => boolean): Area =>
      Array.from(areas)
        .filter(([colour]) => isMeant(colour))
        .map(([, area]) => area)
        .reduce(
          (all, area) => ({
            left: Math.min(all.left, area.left),
            top: Math.min(all.top, area.top),
            right: Math.max(all.right, area.right),
            bottom: Math.max(all.bottom, area.bottom),
          }),
          { left: filled.width, top: filled.height, right: 0, bottom: 0 },
        );
    const whole = drawnIn((colour) => colour >>> 24 > 127);
    if (outBy(whole, shown).some((by) => Math.abs(by) > 5))
      refuse("a box out of its place");
    const isElsewhere = (place: Area): boolean => {
      // Black is the drawing it is in, soft where that has round corners.
      const picked = drawnIn(
        (colour) =>
          colour > 0xff000000 &&
          !innermost.some(({ pixel }) => pixel === colour),
      );
      const [left, right, top, bottom] = outBy(picked, place);
      // A wide line goes past its box by as much on all sides.
      return (
        isEmpty(picked) ||
        Math.abs(left - right) > 10 ||
        Math.abs(top - bottom) > 10
      );
    };
    if (shapePlace !== null && isElsewhere(shapePlace))
      refuse("a picked part out of its place");
    const isOutOfPlace = (drawn: Area, place: Area): boolean => {
      const [left, right, top, bottom] = outBy(drawn, place);
      // Another can lie over one side of it: then less of it is seen, not more.
      return (
        Math.max(left, right, top, bottom) > 5 ||
        Math.max(left, right) < -5 ||
        Math.max(top, bottom) < -5
      );
    };
    /** Those that others lie over are looked for again, without the others. */
    const checkParts = async (
      sought: typeof innermost,
      found: Map<number, Area>,
    ): Promise<void> => {
      const covered = sought.filter(({ pixel }) => !found.has(pixel));
      if (covered.length === sought.length) refuse("a part that is gone");
      const isMoved = sought.some(({ pixel, place }) => {
        const drawn = found.get(pixel);
        return drawn !== undefined && isOutOfPlace(drawn, place);
      });
      if (isMoved) refuse("a part out of its place");
      if (covered.length > 0)
        await checkParts(covered, areasByColour(await paintPlaces(covered)));
    };
    if (innermost.length > 0) await checkParts(innermost, areas);
  };

  for (const [node, copy] of copyOf) writeElement(node, copy);
  writePage();
  // Its own text, without the styles and pictures that are yet to be written.
  payForText(page.outerHTML);
  for (const canvas of document.querySelectorAll("canvas")) writeCanvas(canvas);
  writeStyles();
  // From here on the page is not looked at any more.
  await writeFiles();
  await checkPlaces();
  const background =
    colorScheme === drawing.colorScheme ? drawing.backdrop : "Canvas";
  const longest = Math.max(
    picture.right - picture.left,
    picture.bottom - picture.top,
  );
  const canvas = await paint(
    `:root{background:${background}!important}:root>foreignObject{background:${backgroundColor}!important}`,
    picture,
    Math.min(drawing.scale, drawing.longestEdge / longest),
  );
  return canvas.toDataURL("image/png");
}
