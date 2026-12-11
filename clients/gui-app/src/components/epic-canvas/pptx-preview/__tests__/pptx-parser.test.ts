/**
 * `parsePptxPresentation` end to end over real `.pptx` packages built with
 * `zipSync`: theme + `clrMap` colour resolution, placeholder inheritance for
 * python-pptx-style slides that carry no geometry or run sizes, explicit
 * pptxgenjs-style shapes, tables, groups, geometry, honest placeholders for
 * unsupported graphics, and hyperlink resolution. The colour modifiers and
 * geometry builders are covered directly where a deck would only restate them.
 */
import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { MAX_PPTX_TOTAL_ELEMENTS, parsePptxPresentation } from "../pptx-parser";
import { openPptxArchive } from "../pptx-zip";
import { parseOoxmlXml } from "../pptx-xml";
import {
  DEFAULT_COLOR_MAP,
  resolveColorElement,
  resolveThemeColors,
} from "../pptx-color";
import {
  buildConnectorPath,
  buildPresetPath,
  geometryToSvgPaths,
} from "../pptx-shapes";
import type {
  PptxElement,
  PptxPresentation,
  PptxRun,
  PptxShapeElement,
  PptxSlide,
  PptxTableElement,
} from "../pptx-model";
import {
  BASE_DECK,
  BASE_SLIDE,
  buildPptx,
  paragraphXml,
  placeholderXml,
  relationship,
  runXml,
  shapeXml,
  themeColorsXml,
  xfrmXml,
  type DeckSpec,
  type SlideSpec,
} from "./pptx-fixtures";

async function parseDeck(spec: DeckSpec): Promise<PptxPresentation> {
  const presentation = await parsePptxPresentation(
    openPptxArchive(buildPptx(spec)),
    () => false,
  );
  if (presentation === null) throw new Error("parse was cancelled");
  return presentation;
}

function slideOf(spec: SlideSpec): DeckSpec {
  return { ...BASE_DECK, slides: [spec] };
}

function onlySlide(presentation: PptxPresentation): PptxSlide {
  expect(presentation.slides).toHaveLength(1);
  return presentation.slides[0];
}

function shapeAt(slide: PptxSlide, index: number): PptxShapeElement {
  const element: PptxElement = slide.elements[index];
  if (element.kind !== "shape") {
    throw new Error(`element ${index} is a ${element.kind}, not a shape`);
  }
  return element;
}

function firstRunOf(shape: PptxShapeElement): PptxRun {
  const run = shape.textBody?.paragraphs[0].runs[0];
  if (run === undefined) throw new Error("shape has no text run");
  return run;
}

const BOX = xfrmXml({ xPx: 96, yPx: 96, widthPx: 192, heightPx: 96 });

function textShape(id: number, paragraphs: string, spPrExtra: string): string {
  return shapeXml({
    id,
    box: BOX,
    preset: "rect",
    spPrExtra,
    cNvPrChildren: "",
    bodyPrAttrs: "",
    paragraphs,
  });
}

const TITLE_BOX = xfrmXml({ xPx: 96, yPx: 48, widthPx: 768, heightPx: 96 });
const BODY_BOX = xfrmXml({ xPx: 96, yPx: 168, widthPx: 768, heightPx: 336 });

const INHERITANCE_TX_STYLES = `<p:txStyles>
  <p:titleStyle><a:lvl1pPr algn="ctr"><a:defRPr sz="4400"><a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle>
  <p:bodyStyle><a:lvl1pPr marL="342900" indent="-342900"><a:buChar char="•"/><a:defRPr sz="2800"><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr></p:bodyStyle>
</p:txStyles>`;

const INHERITANCE_MASTER_SHAPES =
  placeholderXml({
    id: 2,
    phAttrs: 'type="title"',
    box: TITLE_BOX,
    paragraphs: "",
  }) +
  placeholderXml({
    id: 3,
    phAttrs: 'type="body" idx="1"',
    box: BODY_BOX,
    paragraphs: "",
  });

function plainParagraph(text: string): string {
  return paragraphXml("", runXml(text, ""));
}

describe("presentation structure", () => {
  const NS_DECL =
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

  function slideWithText(text: string): string {
    const sp = shapeXml({
      id: 2,
      box: BOX,
      preset: "rect",
      spPrExtra: "",
      cNvPrChildren: "",
      bodyPrAttrs: "",
      paragraphs: paragraphXml("", runXml(text, "")),
    });
    return `<p:sld ${NS_DECL}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${sp}</p:spTree></p:cSld></p:sld>`;
  }

  it("reads non-default slide dimensions and orders slides by sldIdLst rather than filename", async () => {
    // 12192000 x 6858000 EMU = 1280 x 720 CSS px (distinct from 960 x 540 fallback).
    // sldIdLst lists slide3 -> slide1 -> slide2 out of filename order.
    const archive = openPptxArchive(
      zipSync({
        "ppt/presentation.xml": strToU8(
          `<p:presentation ${NS_DECL} firstSlideNum="10"><p:sldIdLst><p:sldId id="256" r:id="rId3"/><p:sldId id="257" r:id="rId1"/><p:sldId id="258" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
        ),
        "ppt/_rels/presentation.xml.rels": strToU8(
          `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationship({ id: "rId1", type: "slide", target: "slides/slide1.xml", external: false })}${relationship({ id: "rId2", type: "slide", target: "slides/slide2.xml", external: false })}${relationship({ id: "rId3", type: "slide", target: "slides/slide3.xml", external: false })}</Relationships>`,
        ),
        "ppt/slides/slide1.xml": strToU8(slideWithText("Second")),
        "ppt/slides/slide2.xml": strToU8(slideWithText("Third")),
        "ppt/slides/slide3.xml": strToU8(slideWithText("First")),
      }),
    );

    const presentation = await parsePptxPresentation(archive, () => false);
    if (presentation === null) throw new Error("parse was cancelled");

    expect(presentation.slideWidthPx).toBe(1280);
    expect(presentation.slideHeightPx).toBe(720);
    expect(presentation.slides.map((slide) => slide.index)).toEqual([1, 2, 3]);
    expect(
      presentation.slides.map((slide) => firstRunOf(shapeAt(slide, 0)).text),
    ).toEqual(["First", "Second", "Third"]);
  });

  it("uses firstSlideNum for slidenum fields while preserving 1-based slide indices", async () => {
    const fieldShape = shapeXml({
      id: 2,
      box: BOX,
      preset: "rect",
      spPrExtra: "",
      cNvPrChildren: "",
      bodyPrAttrs: "",
      paragraphs: paragraphXml(
        "",
        '<a:fld id="{1}" type="slidenum"><a:t>?</a:t></a:fld>',
      ),
    });
    const slideXml = `<p:sld ${NS_DECL}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${fieldShape}</p:spTree></p:cSld></p:sld>`;
    const archive = openPptxArchive(
      zipSync({
        "ppt/presentation.xml": strToU8(
          `<p:presentation ${NS_DECL} firstSlideNum="10"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>`,
        ),
        "ppt/_rels/presentation.xml.rels": strToU8(
          `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationship({ id: "rId1", type: "slide", target: "slides/slide1.xml", external: false })}${relationship({ id: "rId2", type: "slide", target: "slides/slide2.xml", external: false })}</Relationships>`,
        ),
        "ppt/slides/slide1.xml": strToU8(slideXml),
        "ppt/slides/slide2.xml": strToU8(slideXml),
      }),
    );

    const presentation = await parsePptxPresentation(archive, () => false);
    if (presentation === null) throw new Error("parse was cancelled");

    expect(presentation.slides.map((s) => s.index)).toEqual([1, 2]);
    expect(
      presentation.slides.map((s) => firstRunOf(shapeAt(s, 0)).text),
    ).toEqual(["10", "11"]);
  });

  it("rejects a package without presentation.xml", async () => {
    const archive = openPptxArchive(
      zipSync({ "ppt/other.xml": strToU8("<x/>") }),
    );

    await expect(parsePptxPresentation(archive, () => false)).rejects.toThrow(
      "Presentation is missing ppt/presentation.xml",
    );
  });

  it("rejects a presentation with no slides", async () => {
    await expect(parseDeck({ ...BASE_DECK, slides: [] })).rejects.toThrow(
      "Presentation contains no slides",
    );
  });

  it("rejects a presentation whose manifest slides are all unreadable", async () => {
    const archive = openPptxArchive(
      zipSync({
        "ppt/presentation.xml": strToU8(
          `<p:presentation ${NS_DECL}><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
        ),
        "ppt/_rels/presentation.xml.rels": strToU8(
          `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationship({ id: "rId1", type: "slide", target: "slides/missing.xml", external: false })}</Relationships>`,
        ),
      }),
    );

    await expect(parsePptxPresentation(archive, () => false)).rejects.toThrow(
      "Presentation contains no readable slides",
    );
  });

  it("rejects a presentation whose total generated elements (including master shapes) exceed the cap", async () => {
    const masterDecor = Array.from({ length: 205 }, (_, i) =>
      shapeXml({
        id: 100 + i,
        box: BOX,
        preset: "rect",
        spPrExtra: '<a:solidFill><a:srgbClr val="112233"/></a:solidFill>',
        cNvPrChildren: "",
        bodyPrAttrs: "",
        paragraphs: "",
      }),
    ).join("");
    const slideCount = Math.ceil((MAX_PPTX_TOTAL_ELEMENTS + 1) / 205);

    await expect(
      parseDeck({
        ...BASE_DECK,
        masterShapes: masterDecor,
        slides: Array.from({ length: slideCount }, () => BASE_SLIDE),
      }),
    ).rejects.toThrow("Presentation exceeds the maximum element count");
  });

  it("counts nested master table cells against the presentation-wide output budget", async () => {
    const rowXml = `<a:tr h="370840">${Array.from(
      { length: 20 },
      () =>
        `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${paragraphXml("", runXml("x", ""))}</a:txBody><a:tcPr/></a:tc>`,
    ).join("")}</a:tr>`;
    const masterTable = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="50" name="BigTable"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="1905000" cy="952500"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid>${Array.from({ length: 20 }, () => '<a:gridCol w="95250"/>').join("")}</a:tblGrid>${rowXml.repeat(25)}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    // Each slide inherits 1 table + 25 rows + 500 cells = 526 elements, so 20 slides > 10,000.
    const slideCount = Math.ceil((MAX_PPTX_TOTAL_ELEMENTS + 1) / 526);

    await expect(
      parseDeck({
        ...BASE_DECK,
        masterShapes: masterTable,
        slides: Array.from({ length: slideCount }, () => BASE_SLIDE),
      }),
    ).rejects.toThrow("Presentation exceeds the maximum element count");
  });
});

describe("colours", () => {
  const clrScheme = parseOoxmlXml(
    `<a:clrScheme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">${themeColorsXml({ accent1: "FF0000", lt1: "FFFFFF", dk1: "000000" })}</a:clrScheme>`,
  ).documentElement;
  const theme = resolveThemeColors(clrScheme);

  function colorOf(xml: string): string | null {
    const element = parseOoxmlXml(
      `<a:root xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">${xml}</a:root>`,
    ).documentElement.firstElementChild;
    if (element === null) throw new Error("no colour element");
    return resolveColorElement(element, {
      theme,
      colorMap: DEFAULT_COLOR_MAP,
      phColor: null,
    });
  }

  it.each([
    [
      "lumMod",
      '<a:srgbClr val="FFFFFF"><a:lumMod val="20000"/></a:srgbClr>',
      "#333333",
    ],
    [
      "lumOff",
      '<a:srgbClr val="000000"><a:lumOff val="40000"/></a:srgbClr>',
      "#666666",
    ],
    [
      "tint",
      '<a:srgbClr val="000000"><a:tint val="40000"/></a:srgbClr>',
      "#999999",
    ],
    [
      "shade",
      '<a:srgbClr val="FFFFFF"><a:shade val="40000"/></a:srgbClr>',
      "#666666",
    ],
    [
      "alpha",
      '<a:srgbClr val="FF0000"><a:alpha val="50000"/></a:srgbClr>',
      "rgba(255, 0, 0, 0.5)",
    ],
    [
      "a scheme colour with a modifier",
      '<a:schemeClr val="accent1"><a:alpha val="25000"/></a:schemeClr>',
      "rgba(255, 0, 0, 0.25)",
    ],
    ["linear scrgbClr black", '<a:scrgbClr r="0" g="0" b="0"/>', "#000000"],
    [
      "linear scrgbClr 50% midpoint gamma-encoded to sRGB",
      '<a:scrgbClr r="50000" g="50000" b="50000"/>',
      "#bcbcbc",
    ],
    [
      "linear scrgbClr white",
      '<a:scrgbClr r="100000" g="100000" b="100000"/>',
      "#ffffff",
    ],
  ])("applies %s", (_label, xml, expected) => {
    expect(colorOf(xml)).toBe(expected);
  });

  it("resolves scheme colours through the master clrMap into the theme's clrScheme", async () => {
    // A dark master: background is dk1 and text is lt1.
    const fill = '<a:solidFill><a:schemeClr val="tx1"/></a:solidFill>';
    const presentation = await parseDeck({
      ...slideOf({
        ...BASE_SLIDE,
        shapes: textShape(2, plainParagraph("x"), fill),
      }),
      clrMapAttrs:
        'bg1="dk1" tx1="lt1" bg2="dk2" tx2="lt2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"',
      themeColors: themeColorsXml({ lt1: "ABCDEF" }),
    });

    expect(shapeAt(onlySlide(presentation), 0).fill).toEqual({
      kind: "solid",
      color: "#abcdef",
    });
  });
});

describe("placeholder inheritance (python-pptx style)", () => {
  const LAYOUT_CTR_TITLE = placeholderXml({
    id: 2,
    phAttrs: 'type="ctrTitle"',
    box: xfrmXml({ xPx: 144, yPx: 192, widthPx: 672, heightPx: 144 }),
    paragraphs: "",
  });
  const LAYOUT_SUBTITLE = placeholderXml({
    id: 3,
    phAttrs: 'type="subTitle" idx="1"',
    box: "",
    paragraphs: "",
  });
  const inheritanceDeck: DeckSpec = {
    ...BASE_DECK,
    masterShapes: INHERITANCE_MASTER_SHAPES,
    masterTxStyles: INHERITANCE_TX_STYLES,
  };

  it("takes geometry from the layout, then the master, and styles from the master's txStyles and theme fonts", async () => {
    const presentation = await parseDeck({
      ...inheritanceDeck,
      layoutShapes: LAYOUT_CTR_TITLE + LAYOUT_SUBTITLE,
      slides: [
        {
          ...BASE_SLIDE,
          shapes:
            placeholderXml({
              id: 2,
              phAttrs: 'type="ctrTitle"',
              box: "",
              paragraphs: plainParagraph("Deck title"),
            }) +
            placeholderXml({
              id: 3,
              phAttrs: 'type="subTitle" idx="1"',
              box: "",
              paragraphs: plainParagraph("Deck subtitle"),
            }),
        },
      ],
    });
    const slide = onlySlide(presentation);

    // Layout and master placeholders themselves are not drawn: only the slide's two shapes.
    expect(slide.elements).toHaveLength(2);

    const title = shapeAt(slide, 0);
    expect([title.x, title.y, title.width, title.height]).toEqual([
      144, 192, 672, 144,
    ]);
    expect(title.textBody?.paragraphs[0].align).toBe("center");
    expect(firstRunOf(title)).toMatchObject({
      text: "Deck title",
      fontFamily: "MajorFont",
    });
    expect(firstRunOf(title).fontSizePx).toBeCloseTo(58.667, 2);

    // The layout subtitle has no box of its own, so the master body supplies it.
    const subtitle = shapeAt(slide, 1);
    expect([subtitle.x, subtitle.y, subtitle.width, subtitle.height]).toEqual([
      96, 168, 768, 336,
    ]);
    expect(firstRunOf(subtitle).fontFamily).toBe("MinorFont");
    expect(firstRunOf(subtitle).fontSizePx).toBeCloseTo(37.333, 2);
    expect(subtitle.textBody?.paragraphs[0]).toMatchObject({
      marginLeftPx: 36,
      indentPx: -36,
      bullet: { kind: "char", char: "•" },
    });
  });

  it("falls back from ctrTitle to the master's title and from subTitle/obj to its body", async () => {
    const presentation = await parseDeck({
      ...inheritanceDeck,
      layoutShapes: "",
      slides: [
        {
          ...BASE_SLIDE,
          shapes:
            placeholderXml({
              id: 2,
              phAttrs: 'type="ctrTitle"',
              box: "",
              paragraphs: plainParagraph("Title"),
            }) +
            placeholderXml({
              id: 3,
              phAttrs: 'type="obj" idx="13"',
              box: "",
              paragraphs: plainParagraph("Content"),
            }) +
            placeholderXml({
              id: 4,
              phAttrs: 'type="subTitle" idx="14"',
              box: "",
              paragraphs: plainParagraph("Sub"),
            }),
        },
      ],
    });
    const slide = onlySlide(presentation);

    const [title, content, sub] = [0, 1, 2].map((i) => shapeAt(slide, i));
    expect([title.x, title.y, title.width, title.height]).toEqual([
      96, 48, 768, 96,
    ]);
    expect(firstRunOf(title).fontSizePx).toBeCloseTo(58.667, 2);
    for (const body of [content, sub]) {
      expect([body.x, body.y, body.width, body.height]).toEqual([
        96, 168, 768, 336,
      ]);
      expect(firstRunOf(body).fontSizePx).toBeCloseTo(37.333, 2);
    }
  });

  it("drops a placeholder that has no box anywhere in its chain", async () => {
    const presentation = await parseDeck(
      slideOf({
        ...BASE_SLIDE,
        shapes: placeholderXml({
          id: 2,
          phAttrs: 'type="dt" idx="10"',
          box: "",
          paragraphs: plainParagraph("date"),
        }),
      }),
    );

    expect(onlySlide(presentation).elements).toEqual([]);
  });

  it("matches a slide placeholder with omitted idx to the layout's idx=0 slot even after idx=7", async () => {
    const layoutTitle7 = placeholderXml({
      id: 2,
      phAttrs: 'type="title" idx="7"',
      box: xfrmXml({ xPx: 10, yPx: 10, widthPx: 100, heightPx: 30 }),
      paragraphs: "",
    });
    const layoutTitle0 = placeholderXml({
      id: 3,
      phAttrs: 'type="title" idx="0"',
      box: xfrmXml({ xPx: 200, yPx: 40, widthPx: 500, heightPx: 90 }),
      paragraphs: "",
    });
    const presentation = await parseDeck({
      ...BASE_DECK,
      layoutShapes: layoutTitle7 + layoutTitle0,
      slides: [
        {
          ...BASE_SLIDE,
          shapes: placeholderXml({
            id: 4,
            phAttrs: 'type="title"',
            box: "",
            paragraphs: plainParagraph("Matched Zero"),
          }),
        },
      ],
    });

    expect(shapeAt(onlySlide(presentation), 0)).toMatchObject({
      x: 200,
      y: 40,
      width: 500,
      height: 90,
    });
  });

  it("stops outline inheritance when a shape or connector declares explicit a:noFill", async () => {
    const layoutOutlined = `<p:sp><p:nvSpPr><p:cNvPr id="2" name="PH"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr>${BOX}<a:ln w="25400"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:ln></p:spPr></p:sp>`;
    const slideShapeNoOutline = `<p:sp><p:nvSpPr><p:cNvPr id="3" name="NoLine"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr><a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/>${paragraphXml("", runXml("Borderless", ""))}</p:txBody></p:sp>`;
    const slideCxnNoOutline = `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="4" name="NoLineCxn"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr>${BOX}<a:prstGeom prst="straightConnector1"><a:avLst/></a:prstGeom><a:ln><a:noFill/></a:ln></p:spPr><p:style><a:lnRef idx="1"><a:srgbClr val="00FF00"/></a:lnRef><a:fillRef idx="0"><a:srgbClr val="000000"/></a:fillRef><a:effectRef idx="0"><a:srgbClr val="000000"/></a:effectRef><a:fontRef idx="minor"><a:srgbClr val="000000"/></a:fontRef></p:style></p:cxnSp>`;

    const presentation = await parseDeck({
      ...BASE_DECK,
      layoutShapes: layoutOutlined,
      slides: [
        {
          ...BASE_SLIDE,
          shapes: slideShapeNoOutline + slideCxnNoOutline,
        },
      ],
    });
    const slide = onlySlide(presentation);

    expect(shapeAt(slide, 0).stroke).toBeNull();
    expect(slide.elements[1]).toMatchObject({
      kind: "connector",
      stroke: null,
    });
  });

  it("parses a selected theme blipFill directly against the theme's own relationships", async () => {
    const NS_DECL =
      'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
    const themeXml = `<a:theme ${NS_DECL} name="Test"><a:themeElements><a:clrScheme name="Test">${themeColorsXml({})}</a:clrScheme><a:fontScheme name="Test"><a:majorFont><a:latin typeface="MajorFont"/></a:majorFont><a:minorFont><a:latin typeface="MinorFont"/></a:minorFont></a:fontScheme><a:fmtScheme name="Test"><a:fillStyleLst><a:solidFill><a:srgbClr val="112233"/></a:solidFill><a:blipFill><a:blip r:embed="rIdThemeImg"/></a:blipFill></a:fillStyleLst><a:lnStyleLst/><a:effectStyleLst/><a:bgFillStyleLst/></a:fmtScheme></a:themeElements></a:theme>`;
    const shape1 = `<p:sp><p:nvSpPr><p:cNvPr id="2" name="SolidRef"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${BOX}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:style><a:lnRef idx="0"><a:srgbClr val="000000"/></a:lnRef><a:fillRef idx="1"><a:srgbClr val="000000"/></a:fillRef><a:effectRef idx="0"><a:srgbClr val="000000"/></a:effectRef><a:fontRef idx="minor"><a:srgbClr val="000000"/></a:fontRef></p:style></p:sp>`;
    const shape2 = `<p:sp><p:nvSpPr><p:cNvPr id="3" name="BlipRef"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${BOX}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:style><a:lnRef idx="0"><a:srgbClr val="000000"/></a:lnRef><a:fillRef idx="2"><a:srgbClr val="000000"/></a:fillRef><a:effectRef idx="0"><a:srgbClr val="000000"/></a:effectRef><a:fontRef idx="minor"><a:srgbClr val="000000"/></a:fontRef></p:style></p:sp>`;

    const archive = openPptxArchive(
      zipSync({
        "ppt/presentation.xml": strToU8(
          `<p:presentation ${NS_DECL}><p:sldIdLst><p:sldId id="256" r:id="rIdS1"/></p:sldIdLst></p:presentation>`,
        ),
        "ppt/_rels/presentation.xml.rels": strToU8(
          `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationship({ id: "rIdS1", type: "slide", target: "slides/slide1.xml", external: false })}${relationship({ id: "rIdTheme", type: "theme", target: "theme/theme1.xml", external: false })}</Relationships>`,
        ),
        "ppt/theme/theme1.xml": strToU8(themeXml),
        "ppt/theme/_rels/theme1.xml.rels": strToU8(
          `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationship({ id: "rIdThemeImg", type: "image", target: "../media/theme-tex.png", external: false })}</Relationships>`,
        ),
        "ppt/slides/slide1.xml": strToU8(
          `<p:sld ${NS_DECL}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shape1}${shape2}</p:spTree></p:cSld></p:sld>`,
        ),
        "ppt/slides/_rels/slide1.xml.rels": strToU8(
          `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationship({ id: "rIdThemeImg", type: "image", target: "../media/wrong-slide-img.png", external: false })}</Relationships>`,
        ),
      }),
    );

    const presentation = await parsePptxPresentation(archive, () => false);
    if (presentation === null) throw new Error("parse was cancelled");
    const slide = onlySlide(presentation);

    expect(shapeAt(slide, 0).fill).toEqual({
      kind: "solid",
      color: "#112233",
    });
    expect(shapeAt(slide, 1).fill).toEqual({
      kind: "image",
      mediaPath: "ppt/media/theme-tex.png",
    });
  });

  it("clamps non-finite or unsafe buAutoNum startAt values to 1 while keeping valid starts", async () => {
    const shapes = shapeXml({
      id: 2,
      box: BOX,
      preset: "rect",
      spPrExtra: "",
      cNvPrChildren: "",
      bodyPrAttrs: "",
      paragraphs:
        paragraphXml(
          `<a:pPr><a:buAutoNum type="alphaLcPeriod" startAt="${"9".repeat(310)}"/></a:pPr>`,
          runXml("Clamped", ""),
        ) +
        paragraphXml(
          '<a:pPr><a:buAutoNum type="alphaLcPeriod" startAt="3"/></a:pPr>',
          runXml("Valid", ""),
        ),
    });

    const presentation = await parseDeck(slideOf({ ...BASE_SLIDE, shapes }));
    const paragraphs = shapeAt(onlySlide(presentation), 0).textBody?.paragraphs;

    expect(paragraphs?.[0]?.bullet).toMatchObject({
      kind: "autoNum",
      startAt: 1,
    });
    expect(paragraphs?.[1]?.bullet).toMatchObject({
      kind: "autoNum",
      startAt: 3,
    });
  });
});

describe("explicit shapes (pptxgenjs style)", () => {
  it("parses gradient fill, dashed stroke, anchor, alignment, auto-numbering, run style and the slide-number field", async () => {
    const gradient =
      '<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:lin ang="5400000"/></a:gradFill>';
    const line =
      '<a:ln w="19050"><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill><a:prstDash val="dash"/></a:ln>';
    const paragraphs = paragraphXml(
      '<a:pPr algn="r" marL="457200" indent="-228600"><a:buAutoNum type="arabicPeriod" startAt="3"/></a:pPr>',
      runXml(
        "Item",
        '<a:solidFill><a:srgbClr val="112233"/></a:solidFill>',
      ).replace('lang="en-US"', 'lang="en-US" sz="2000" b="1" i="1" u="sng"') +
        '<a:fld id="{00000000-0000-0000-0000-000000000000}" type="slidenum"><a:rPr lang="en-US"/><a:t>‹#›</a:t></a:fld>',
    );
    const shapes = shapeXml({
      id: 2,
      box: BOX,
      preset: "roundRect",
      spPrExtra: gradient + line,
      cNvPrChildren: "",
      bodyPrAttrs: 'anchor="ctr" lIns="0" tIns="95250"',
      paragraphs,
    });

    const presentation = await parseDeck({
      ...BASE_DECK,
      slides: [BASE_SLIDE, { ...BASE_SLIDE, shapes }],
    });
    const shape = shapeAt(presentation.slides[1], 0);

    expect(shape).toMatchObject({
      x: 96,
      y: 96,
      width: 192,
      height: 96,
      geometry: { kind: "preset", name: "roundRect" },
      // OOXML 90deg (top to bottom) is CSS 180deg.
      fill: {
        kind: "linearGradient",
        angleDeg: 180,
        stops: [
          { positionPercent: 0, color: "#ff0000" },
          { positionPercent: 100, color: "#0000ff" },
        ],
      },
      stroke: { widthPx: 2, color: "#00ff00", dash: "dash" },
    });
    expect(shape.textBody).toMatchObject({
      verticalAnchor: "middle",
      paddingLeftPx: 0,
      paddingTopPx: 10,
    });
    const paragraph = shape.textBody?.paragraphs[0];
    expect(paragraph).toMatchObject({
      align: "right",
      marginLeftPx: 48,
      indentPx: -24,
      bullet: { kind: "autoNum", scheme: "arabicPeriod", startAt: 3 },
    });
    expect(paragraph?.runs[0]).toMatchObject({
      text: "Item",
      bold: true,
      italic: true,
      underline: true,
      color: "#112233",
    });
    expect(paragraph?.runs[0].fontSizePx).toBeCloseTo(26.667, 2);
    // The field becomes the slide's own number, not its placeholder text.
    expect(paragraph?.runs[1].text).toBe("2");
  });

  it("parses a solid fill, a text break and a radial gradient", async () => {
    const radial =
      '<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FFFFFF"/></a:gs><a:gs pos="100000"><a:srgbClr val="000000"/></a:gs></a:gsLst><a:path path="circle"/></a:gradFill>';
    const presentation = await parseDeck(
      slideOf({
        ...BASE_SLIDE,
        shapes:
          textShape(
            2,
            plainParagraph("a"),
            '<a:solidFill><a:srgbClr val="336699"/></a:solidFill>',
          ) +
          textShape(
            3,
            paragraphXml("", runXml("a", "") + "<a:br/>" + runXml("b", "")),
            radial,
          ),
      }),
    );
    const slide = onlySlide(presentation);

    expect(shapeAt(slide, 0).fill).toEqual({ kind: "solid", color: "#336699" });
    expect(shapeAt(slide, 1).fill.kind).toBe("radialGradient");
    expect(
      shapeAt(slide, 1).textBody?.paragraphs[0].runs.map((run) => run.text),
    ).toEqual(["a", "\n", "b"]);
  });
});

describe("tables", () => {
  function cell(attrs: string, text: string, tcPr: string): string {
    return `<a:tc ${attrs}><a:txBody><a:bodyPr/><a:lstStyle/>${text === "" ? "<a:p/>" : plainParagraph(text)}</a:txBody><a:tcPr>${tcPr}</a:tcPr></a:tc>`;
  }

  it("parses grid widths, spans, merges, borders, fills and cell text", async () => {
    const header = cell(
      'gridSpan="2"',
      "Header",
      '<a:lnB w="12700"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:lnB><a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill>',
    );
    const table = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="952500" y="952500"/><a:ext cx="3810000" cy="1143000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid><a:gridCol w="1905000"/><a:gridCol w="1905000"/></a:tblGrid>
      <a:tr h="381000">${header}${cell('hMerge="1"', "", "")}</a:tr>
      <a:tr h="381000">${cell('rowSpan="2"', "Tall", "")}${cell("", "B1", "")}</a:tr>
      <a:tr h="381000">${cell('vMerge="1"', "", "")}${cell("", "B2", "")}</a:tr>
    </a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;

    const presentation = await parseDeck(
      slideOf({ ...BASE_SLIDE, shapes: table }),
    );
    const element: PptxElement = onlySlide(presentation).elements[0];
    if (element.kind !== "table") throw new Error(`got a ${element.kind}`);
    const parsed: PptxTableElement = element;

    expect([parsed.x, parsed.y, parsed.width, parsed.height]).toEqual([
      100, 100, 400, 120,
    ]);
    expect(parsed.colWidthsPx).toEqual([200, 200]);
    expect(parsed.rows.map((row) => row.heightPx)).toEqual([40, 40, 40]);

    const [headerCell, mergedCell] = parsed.rows[0].cells;
    expect(headerCell).toMatchObject({
      colSpan: 2,
      rowSpan: 1,
      fill: { kind: "solid", color: "#ffff00" },
    });
    expect(headerCell.borders.bottom).toMatchObject({ color: "#ff0000" });
    expect(headerCell.borders.bottom?.widthPx).toBeCloseTo(12_700 / 9_525);
    expect(headerCell.borders.top).toBeNull();
    expect(headerCell.textBody?.paragraphs[0].runs[0].text).toBe("Header");
    expect(mergedCell.hMerge).toBe(true);

    expect(parsed.rows[1].cells[0]).toMatchObject({
      rowSpan: 2,
      vMerge: false,
    });
    expect(parsed.rows[2].cells[0].vMerge).toBe(true);
    expect(parsed.rows[2].cells[1].textBody?.paragraphs[0].runs[0].text).toBe(
      "B2",
    );
  });
});

describe("groups", () => {
  it("keeps the group box and the child offset and extent that map its children", async () => {
    const child = textShape(3, plainParagraph("child"), "");
    const group = `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="2" name="Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="1905000" y="1905000"/><a:ext cx="1905000" cy="1905000"/><a:chOff x="952500" y="0"/><a:chExt cx="3810000" cy="3810000"/></a:xfrm></p:grpSpPr>${child}</p:grpSp>`;

    const presentation = await parseDeck(
      slideOf({ ...BASE_SLIDE, shapes: group }),
    );
    const element = onlySlide(presentation).elements[0];
    if (element.kind !== "group") throw new Error(`got a ${element.kind}`);

    expect(element).toMatchObject({
      x: 200,
      y: 200,
      width: 200,
      height: 200,
      childOffsetX: 100,
      childOffsetY: 0,
      childExtentX: 400,
      childExtentY: 400,
    });
    expect(element.children).toHaveLength(1);
    expect(element.children[0]).toMatchObject({ kind: "shape", x: 96, y: 96 });
  });
});

describe("geometry", () => {
  it("keeps a preset's name and numeric adjustments", async () => {
    const shape = shapeXml({
      id: 2,
      box: BOX,
      preset: "rightArrow",
      spPrExtra: "",
      cNvPrChildren: "",
      bodyPrAttrs: "",
      paragraphs: "",
    }).replace(
      "<a:avLst/>",
      '<a:avLst><a:gd name="adj1" fmla="val 60000"/></a:avLst>',
    );

    const presentation = await parseDeck(
      slideOf({ ...BASE_SLIDE, shapes: shape }),
    );

    expect(shapeAt(onlySlide(presentation), 0).geometry).toEqual({
      kind: "preset",
      name: "rightArrow",
      adjustments: { adj1: 60000 },
    });
  });

  it("turns a:custGeom into SVG path data in the path's own coordinate space", async () => {
    const custom = `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="100" h="100"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="100" y="0"/></a:lnTo><a:cubicBezTo><a:pt x="80" y="40"/><a:pt x="60" y="80"/><a:pt x="50" y="100"/></a:cubicBezTo><a:close/></a:path></a:pathLst></a:custGeom>`;
    const shape = `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Custom"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${BOX}${custom}<a:solidFill><a:srgbClr val="000000"/></a:solidFill></p:spPr></p:sp>`;

    const presentation = await parseDeck(
      slideOf({ ...BASE_SLIDE, shapes: shape }),
    );
    const geometry = shapeAt(onlySlide(presentation), 0).geometry;

    expect(geometry).toEqual({
      kind: "custom",
      paths: [
        {
          width: 100,
          height: 100,
          d: "M 0 0 L 100 0 C 80 40 60 80 50 100 Z",
          fill: true,
          stroke: true,
        },
      ],
    });
    expect(geometryToSvgPaths(geometry, 192, 96)).toEqual([
      {
        viewBoxWidth: 100,
        viewBoxHeight: 100,
        d: "M 0 0 L 100 0 C 80 40 60 80 50 100 Z",
        fill: true,
        stroke: true,
      },
    ]);
  });

  it("draws named presets differently from a rectangle and falls back to the rectangle for an unknown one", () => {
    const rect = buildPresetPath("rect", {}, 200, 100);

    expect(buildPresetPath("rightArrow", {}, 200, 100)).not.toBe(rect);
    expect(buildPresetPath("roundRect", {}, 200, 100)).not.toBe(rect);
    expect(buildPresetPath("noSuchPresetShape", {}, 200, 100)).toBe(rect);
  });

  it("draws an open line preset unfilled", () => {
    expect(
      geometryToSvgPaths(
        { kind: "preset", name: "line", adjustments: {} },
        100,
        50,
      ),
    ).toEqual([
      expect.objectContaining({
        d: "M 0 0 L 100 50",
        fill: false,
        stroke: true,
      }),
    ]);
  });

  it("falls back to an open line for unsupported connector presets", () => {
    expect(buildConnectorPath("bentConnector4", {}, 100, 50)).toBe(
      "M 0 0 L 100 50",
    );
    expect(buildConnectorPath("bentConnector3", {}, 100, 50)).toBe(
      "M 0 0 H 50 V 50 H 100",
    );
  });

  it("splits a 360-degree arcTo into two SVG half-arcs and restores subpath start after close", async () => {
    const custom = `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="100" h="100"><a:moveTo><a:pt x="20" y="10"/></a:moveTo><a:arcTo wR="10" hR="10" stAng="0" swAng="21600000"/></a:path><a:path w="100" h="100"><a:moveTo><a:pt x="10" y="10"/></a:moveTo><a:lnTo><a:pt x="20" y="10"/></a:lnTo><a:close/><a:arcTo wR="5" hR="5" stAng="0" swAng="5400000"/></a:path></a:pathLst></a:custGeom>`;
    const shape = `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Arcs"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${BOX}${custom}<a:solidFill><a:srgbClr val="000000"/></a:solidFill></p:spPr></p:sp>`;

    const presentation = await parseDeck(
      slideOf({ ...BASE_SLIDE, shapes: shape }),
    );
    const geometry = shapeAt(onlySlide(presentation), 0).geometry;

    expect(geometry).toEqual({
      kind: "custom",
      paths: [
        expect.objectContaining({
          d: "M 20 10 A 10 10 0 0 1 0.00 10.00 A 10 10 0 0 1 20.00 10.00",
        }),
        expect.objectContaining({
          d: "M 10 10 L 20 10 Z A 5 5 0 0 1 5.00 15.00",
        }),
      ],
    });
  });
});

describe("unsupported graphics and external media", () => {
  function frame(graphicData: string): string {
    return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Frame"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="952500" y="952500"/><a:ext cx="1905000" cy="952500"/></p:xfrm><a:graphic>${graphicData}</a:graphic></p:graphicFrame>`;
  }

  it.each([
    [
      "Chart",
      '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId9"/></a:graphicData>',
    ],
    [
      "SmartArt diagram",
      '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" r:dm="rId1"/></a:graphicData>',
    ],
  ])(
    "labels a %s honestly instead of drawing something",
    async (label, graphicData) => {
      const presentation = await parseDeck(
        slideOf({ ...BASE_SLIDE, shapes: frame(graphicData) }),
      );

      expect(onlySlide(presentation).elements).toEqual([
        {
          kind: "placeholder",
          x: 100,
          y: 100,
          width: 200,
          height: 100,
          rotationDeg: 0,
          flipH: false,
          flipV: false,
          label,
        },
      ]);
    },
  );

  it("labels embedded video as media", async () => {
    const video = `<p:pic><p:nvPicPr><p:cNvPr id="5" name="Clip"/><p:cNvPicPr/><p:nvPr><a:videoFile r:link="rId8"/></p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="rId7"/></p:blipFill><p:spPr>${BOX}</p:spPr></p:pic>`;

    const presentation = await parseDeck(
      slideOf({ ...BASE_SLIDE, shapes: video }),
    );

    expect(onlySlide(presentation).elements).toEqual([
      expect.objectContaining({ kind: "placeholder", label: "Embedded media" }),
    ]);
  });

  it("never turns an External relationship into an image or fill asset path", async () => {
    const externalImage = relationship({
      id: "rIdExt",
      type: "image",
      target: "https://evil.example/pixel.png",
      external: true,
    });
    const picture = `<p:pic><p:nvPicPr><p:cNvPr id="5" name="Remote"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdExt"/></p:blipFill><p:spPr>${BOX}</p:spPr></p:pic>`;
    const blipShape = textShape(
      6,
      "",
      '<a:blipFill><a:blip r:embed="rIdExt"/></a:blipFill>',
    );

    const presentation = await parseDeck(
      slideOf({
        ...BASE_SLIDE,
        shapes: picture + blipShape,
        rels: [externalImage],
      }),
    );
    const slide = onlySlide(presentation);

    expect(slide.elements[0]).toMatchObject({
      kind: "picture",
      mediaPath: null,
    });
    expect(shapeAt(slide, 1).fill).toEqual({ kind: "none" });
  });

  it("resolves an internal r:embed to its archive path", async () => {
    const picture = `<p:pic><p:nvPicPr><p:cNvPr id="5" name="Logo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdImg"/><a:srcRect l="10000" r="10000"/></p:blipFill><p:spPr>${BOX}</p:spPr></p:pic>`;

    const presentation = await parseDeck(
      slideOf({
        ...BASE_SLIDE,
        shapes: picture,
        rels: [
          relationship({
            id: "rIdImg",
            type: "image",
            target: "../media/logo.png",
            external: false,
          }),
        ],
      }),
    );

    expect(onlySlide(presentation).elements[0]).toMatchObject({
      kind: "picture",
      mediaPath: "ppt/media/logo.png",
      alt: "Logo",
      crop: { left: 0.1, right: 0.1, top: 0, bottom: 0 },
    });
  });
});

describe("hyperlinks", () => {
  function linkedRun(hlink: string): string {
    return paragraphXml("", runXml("link", hlink));
  }

  it("resolves an external http(s) run link, underlines it and colours it with the theme hyperlink colour", async () => {
    const presentation = await parseDeck(
      slideOf({
        ...BASE_SLIDE,
        shapes: textShape(2, linkedRun('<a:hlinkClick r:id="rIdLink"/>'), ""),
        rels: [
          relationship({
            id: "rIdLink",
            type: "hyperlink",
            target: "https://example.com/report",
            external: true,
          }),
        ],
      }),
    );

    expect(firstRunOf(shapeAt(onlySlide(presentation), 0))).toMatchObject({
      link: { kind: "external", href: "https://example.com/report" },
      underline: true,
      color: "#0563c1",
    });
  });

  it("drops an external link whose scheme is not http, https or mailto", async () => {
    const presentation = await parseDeck(
      slideOf({
        ...BASE_SLIDE,
        shapes: textShape(2, linkedRun('<a:hlinkClick r:id="rIdBad"/>'), ""),
        rels: [
          relationship({
            id: "rIdBad",
            type: "hyperlink",
            target: "javascript:alert(1)",
            external: true,
          }),
        ],
      }),
    );

    expect(firstRunOf(shapeAt(onlySlide(presentation), 0)).link).toBeNull();
  });

  it("resolves slide jumps by relationship and by jump keyword, on runs and on whole shapes", async () => {
    const jumpRel = relationship({
      id: "rIdJump",
      type: "slide",
      target: "slide3.xml",
      external: false,
    });
    const shapes =
      textShape(
        2,
        linkedRun(
          '<a:hlinkClick r:id="rIdJump" action="ppaction://hlinksldjump"/>',
        ),
        "",
      ) +
      shapeXml({
        id: 3,
        box: BOX,
        preset: "rect",
        spPrExtra: "",
        cNvPrChildren:
          '<a:hlinkClick r:id="" action="ppaction://hlinkshowjump?jump=nextslide"/>',
        bodyPrAttrs: "",
        paragraphs: "",
      }) +
      shapeXml({
        id: 4,
        box: BOX,
        preset: "rect",
        spPrExtra: "",
        cNvPrChildren:
          '<a:hlinkClick r:id="" action="ppaction://hlinkshowjump?jump=lastslide"/>',
        bodyPrAttrs: "",
        paragraphs: "",
      });

    const presentation = await parseDeck({
      ...BASE_DECK,
      slides: [
        { ...BASE_SLIDE, shapes, rels: [jumpRel] },
        BASE_SLIDE,
        BASE_SLIDE,
      ],
    });
    const slide = presentation.slides[0];

    expect(firstRunOf(shapeAt(slide, 0)).link).toEqual({
      kind: "slide",
      slideNumber: 3,
    });
    expect(shapeAt(slide, 1).link).toEqual({ kind: "slide", slideNumber: 2 });
    expect(shapeAt(slide, 2).link).toEqual({ kind: "slide", slideNumber: 3 });
  });
});
