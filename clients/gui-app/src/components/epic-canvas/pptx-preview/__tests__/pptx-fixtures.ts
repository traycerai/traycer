/**
 * Builds real OOXML `.pptx` packages with `fflate`'s `zipSync` for the
 * previewer's tests: a master, one layout, a theme and any number of slides,
 * with every part overridable through `DeckSpec`.
 */
import { strToU8, zipSync } from "fflate";

const A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main";
const R_NS =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const P_NS = "http://schemas.openxmlformats.org/presentationml/2006/main";
const NS_DECL = `xmlns:a="${A_NS}" xmlns:r="${R_NS}" xmlns:p="${P_NS}"`;

/** 9144000 x 5143500 EMU = 960 x 540 CSS px. */
export const SLIDE_WIDTH_PX = 960;
export const SLIDE_HEIGHT_PX = 540;

export interface SlideSpec {
  /** Children of the slide's `p:spTree`. */
  readonly shapes: string;
  /** A `p:bg` element, or an empty string. */
  readonly background: string;
  /** `Relationship` elements added to the slide's `.rels` (see `relationship`). */
  readonly rels: readonly string[];
}

export interface DeckSpec {
  readonly slides: readonly SlideSpec[];
  readonly masterShapes: string;
  /** A `p:txStyles` element, or an empty string. */
  readonly masterTxStyles: string;
  /** Attributes of the master's `p:clrMap`. */
  readonly clrMapAttrs: string;
  readonly layoutShapes: string;
  /** Children of the theme's `a:clrScheme` (see `themeColorsXml`). */
  readonly themeColors: string;
  /** Archive path (e.g. `ppt/media/image1.png`) to bytes. */
  readonly media: Readonly<Record<string, Uint8Array>>;
}

export const DEFAULT_CLR_MAP_ATTRS =
  'bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"';

const DEFAULT_THEME_HEX: Readonly<Record<string, string>> = {
  dk1: "000000",
  lt1: "FFFFFF",
  dk2: "44546A",
  lt2: "E7E6E6",
  accent1: "4472C4",
  accent2: "ED7D31",
  accent3: "A5A5A5",
  accent4: "FFC000",
  accent5: "5B9BD5",
  accent6: "70AD47",
  hlink: "0563C1",
  folHlink: "954F72",
};

export function themeColorsXml(
  overrides: Readonly<Record<string, string>>,
): string {
  const merged = { ...DEFAULT_THEME_HEX, ...overrides };
  return Object.entries(merged)
    .map(([slot, hex]) => `<a:${slot}><a:srgbClr val="${hex}"/></a:${slot}>`)
    .join("");
}

export const BASE_SLIDE: SlideSpec = { shapes: "", background: "", rels: [] };

export const BASE_DECK: DeckSpec = {
  slides: [BASE_SLIDE],
  masterShapes: "",
  masterTxStyles: "",
  clrMapAttrs: DEFAULT_CLR_MAP_ATTRS,
  layoutShapes: "",
  themeColors: themeColorsXml({}),
  media: {},
};

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function relationship(input: {
  readonly id: string;
  /** The last segment of the relationship type URI, e.g. `image` or `hyperlink`. */
  readonly type: string;
  readonly target: string;
  readonly external: boolean;
}): string {
  const mode = input.external ? ' TargetMode="External"' : "";
  return `<Relationship Id="${escapeXmlAttr(input.id)}" Type="${escapeXmlAttr(`${R_NS}/${input.type}`)}" Target="${escapeXmlAttr(input.target)}"${mode}/>`;
}

function relsXml(relationships: readonly string[]): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationships.join("")}</Relationships>`;
}

function treeXml(shapes: string): string {
  return `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree>`;
}

function slideRelationships(slide: SlideSpec): readonly string[] {
  return [
    relationship({
      id: "rIdLayout",
      type: "slideLayout",
      target: "../slideLayouts/slideLayout1.xml",
      external: false,
    }),
    ...slide.rels,
  ];
}

export function buildPptx(spec: DeckSpec): Uint8Array {
  const slideIds = spec.slides
    .map(
      (_slide, index) =>
        `<p:sldId id="${256 + index}" r:id="rIdS${index + 1}"/>`,
    )
    .join("");
  const files: Record<string, Uint8Array> = {
    "ppt/presentation.xml": strToU8(
      `<p:presentation ${NS_DECL}><p:sldIdLst>${slideIds}</p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>`,
    ),
    "ppt/_rels/presentation.xml.rels": strToU8(
      relsXml([
        ...spec.slides.map((_slide, index) =>
          relationship({
            id: `rIdS${index + 1}`,
            type: "slide",
            target: `slides/slide${index + 1}.xml`,
            external: false,
          }),
        ),
        relationship({
          id: "rIdTheme",
          type: "theme",
          target: "theme/theme1.xml",
          external: false,
        }),
      ]),
    ),
    "ppt/theme/theme1.xml": strToU8(
      `<a:theme ${NS_DECL} name="Test"><a:themeElements><a:clrScheme name="Test">${spec.themeColors}</a:clrScheme><a:fontScheme name="Test"><a:majorFont><a:latin typeface="MajorFont"/></a:majorFont><a:minorFont><a:latin typeface="MinorFont"/></a:minorFont></a:fontScheme><a:fmtScheme name="Test"/></a:themeElements></a:theme>`,
    ),
    "ppt/slideMasters/slideMaster1.xml": strToU8(
      `<p:sldMaster ${NS_DECL}><p:cSld>${treeXml(spec.masterShapes)}</p:cSld><p:clrMap ${spec.clrMapAttrs}/>${spec.masterTxStyles}</p:sldMaster>`,
    ),
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": strToU8(
      relsXml([
        relationship({
          id: "rIdTheme",
          type: "theme",
          target: "../theme/theme1.xml",
          external: false,
        }),
      ]),
    ),
    "ppt/slideLayouts/slideLayout1.xml": strToU8(
      `<p:sldLayout ${NS_DECL}><p:cSld>${treeXml(spec.layoutShapes)}</p:cSld></p:sldLayout>`,
    ),
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": strToU8(
      relsXml([
        relationship({
          id: "rIdMaster",
          type: "slideMaster",
          target: "../slideMasters/slideMaster1.xml",
          external: false,
        }),
      ]),
    ),
    ...spec.media,
  };
  spec.slides.forEach((slide, index) => {
    const name = `slide${index + 1}.xml`;
    files[`ppt/slides/${name}`] = strToU8(
      `<p:sld ${NS_DECL}><p:cSld>${slide.background}${treeXml(slide.shapes)}</p:cSld></p:sld>`,
    );
    files[`ppt/slides/_rels/${name}.rels`] = strToU8(
      relsXml(slideRelationships(slide)),
    );
  });
  return zipSync(files);
}

export function xfrmXml(input: {
  readonly xPx: number;
  readonly yPx: number;
  readonly widthPx: number;
  readonly heightPx: number;
}): string {
  const emu = (px: number): number => px * 9_525;
  return `<a:xfrm><a:off x="${emu(input.xPx)}" y="${emu(input.yPx)}"/><a:ext cx="${emu(input.widthPx)}" cy="${emu(input.heightPx)}"/></a:xfrm>`;
}

export function runXml(text: string, rPrInner: string): string {
  return `<a:r><a:rPr lang="en-US">${rPrInner}</a:rPr><a:t>${escapeXml(text)}</a:t></a:r>`;
}

export function paragraphXml(pPr: string, runs: string): string {
  return `<a:p>${pPr}${runs}</a:p>`;
}

export function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/** A `p:sp` with an explicit box, a preset geometry and a text body. */
export function shapeXml(input: {
  readonly id: number;
  readonly box: string;
  readonly preset: string;
  /** Extra `p:spPr` children after the geometry (fills, lines). */
  readonly spPrExtra: string;
  /** Extra `p:cNvPr` children (e.g. `a:hlinkClick`). */
  readonly cNvPrChildren: string;
  readonly bodyPrAttrs: string;
  readonly paragraphs: string;
}): string {
  const txBody =
    input.paragraphs === ""
      ? ""
      : `<p:txBody><a:bodyPr ${input.bodyPrAttrs}/><a:lstStyle/>${input.paragraphs}</p:txBody>`;
  return `<p:sp><p:nvSpPr><p:cNvPr id="${input.id}" name="Shape ${input.id}">${input.cNvPrChildren}</p:cNvPr><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${input.box}<a:prstGeom prst="${input.preset}"><a:avLst/></a:prstGeom>${input.spPrExtra}</p:spPr>${txBody}</p:sp>`;
}

/** A placeholder `p:sp` carrying only its `p:ph` and (optionally) a box and text. */
export function placeholderXml(input: {
  readonly id: number;
  readonly phAttrs: string;
  /** An `a:xfrm`, or an empty string to inherit the box. */
  readonly box: string;
  readonly paragraphs: string;
}): string {
  const spPr = input.box === "" ? "<p:spPr/>" : `<p:spPr>${input.box}</p:spPr>`;
  const paragraphs = input.paragraphs === "" ? "<a:p/>" : input.paragraphs;
  return `<p:sp><p:nvSpPr><p:cNvPr id="${input.id}" name="Placeholder ${input.id}"/><p:cNvSpPr/><p:nvPr><p:ph ${input.phAttrs}/></p:nvPr></p:nvSpPr>${spPr}<p:txBody><a:bodyPr/><a:lstStyle/>${paragraphs}</p:txBody></p:sp>`;
}

export function pictureXml(input: {
  readonly id: number;
  readonly relId: string;
  readonly box: string;
  readonly nvPrChildren: string;
}): string {
  return `<p:pic><p:nvPicPr><p:cNvPr id="${input.id}" name="Picture ${input.id}" descr="Picture ${input.id}"/><p:cNvPicPr/><p:nvPr>${input.nvPrChildren}</p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="${input.relId}"/></p:blipFill><p:spPr>${input.box}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
}

function beUint32(value: number): number[] {
  return [
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ];
}

/** A PNG signature plus an IHDR chunk header declaring `width` x `height`. */
export function pngHeader(width: number, height: number): Uint8Array {
  return Uint8Array.from([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...beUint32(13),
    0x49,
    0x48,
    0x44,
    0x52,
    ...beUint32(width),
    ...beUint32(height),
    8,
    6,
    0,
    0,
    0,
  ]);
}
