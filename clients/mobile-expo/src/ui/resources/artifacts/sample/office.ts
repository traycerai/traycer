import { writeZip } from "../zip";

const encoder = new TextEncoder();

async function archive(
  files: Readonly<Record<string, string>>,
): Promise<Uint8Array> {
  let bytes = new Uint8Array();
  const out = {
    offset: 0,
    writeBytes(part: Uint8Array) {
      const end = out.offset + part.length;
      if (end > bytes.length) {
        const longer = new Uint8Array(end);
        longer.set(bytes);
        bytes = longer;
      }
      bytes.set(part, out.offset);
      out.offset = end;
      return Promise.resolve();
    },
  };
  await writeZip(
    out,
    Object.entries(files).map(([path, text]) => ({
      path,
      read: (take) => take(encoder.encode(text)),
    })),
  );
  return bytes;
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006";
const PACKAGE = "http://schemas.openxmlformats.org/package/2006";

function types(parts: Readonly<Record<string, string>>): string {
  const overrides = Object.entries(parts)
    .map(
      ([path, type]) =>
        `<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`,
    )
    .join("");
  return `${XML}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides}</Types>`;
}

function relations(
  links: readonly (readonly [type: string, target: string])[],
): string {
  const rows = links
    .map(
      ([type, target], index) =>
        `<Relationship Id="rId${index + 1}" Type="${OFFICE}/relationships/${type}" Target="${target}"/>`,
    )
    .join("");
  return `${XML}<Relationships xmlns="${PACKAGE}/relationships">${rows}</Relationships>`;
}

/** A Word file. A paragraph that starts with `# ` is a heading. */
export function wordFile(paragraphs: readonly string[]): Promise<Uint8Array> {
  const body = paragraphs
    .map((paragraph) =>
      paragraph.startsWith("# ")
        ? `<w:p><w:r><w:rPr><w:b/><w:sz w:val="36"/></w:rPr><w:t>${paragraph.slice(2)}</w:t></w:r></w:p>`
        : `<w:p><w:r><w:t>${paragraph}</w:t></w:r></w:p>`,
    )
    .join("");
  return archive({
    "[Content_Types].xml": types({
      "word/document.xml": "wordprocessingml.document.main",
    }),
    "_rels/.rels": relations([["officeDocument", "word/document.xml"]]),
    "word/document.xml": `${XML}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  });
}

export interface Slide {
  readonly title: string;
  readonly lines: readonly string[];
}

const DRAWING = "http://schemas.openxmlformats.org/drawingml/2006/main";
const SLIDES = "http://schemas.openxmlformats.org/presentationml/2006/main";
const spaces = `xmlns:a="${DRAWING}" xmlns:r="${OFFICE}/relationships" xmlns:p="${SLIDES}"`;
const GROUP =
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

function box(
  id: number,
  name: string,
  [x, y, width, height]: readonly [number, number, number, number],
  size: number,
  color: string,
  lines: readonly string[],
): string {
  const text = lines
    .map(
      (line) =>
        `<a:p><a:r><a:rPr lang="en-US" sz="${size}"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:rPr><a:t>${line}</a:t></a:r></a:p>`,
    )
    .join("");
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${width}" cy="${height}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${text}</p:txBody></p:sp>`;
}

const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
const line = `<a:ln w="6350">${fill}</a:ln>`;
const effect = "<a:effectStyle><a:effectLst/></a:effectStyle>";
const font = (name: string): string =>
  `<a:${name}><a:latin typeface="Helvetica"/><a:ea typeface=""/><a:cs typeface=""/></a:${name}>`;
const colors = Object.entries({
  dk1: "1F2328",
  lt1: "FFFFFF",
  dk2: "3B4252",
  lt2: "F3F4F6",
  accent1: "2563EB",
  accent2: "059669",
  accent3: "D97706",
  accent4: "DC2626",
  accent5: "7C3AED",
  accent6: "0891B2",
  hlink: "2563EB",
  folHlink: "7C3AED",
})
  .map(([name, value]) => `<a:${name}><a:srgbClr val="${value}"/></a:${name}>`)
  .join("");

/** A PowerPoint file of plain slides, the title of each as shape 2. */
export function slideFile(slides: readonly Slide[]): Promise<Uint8Array> {
  const files: Record<string, string> = {};
  const parts: Record<string, string> = {
    "ppt/presentation.xml": "presentationml.presentation.main",
    "ppt/slideMasters/slideMaster1.xml": "presentationml.slideMaster",
    "ppt/slideLayouts/slideLayout1.xml": "presentationml.slideLayout",
    "ppt/theme/theme1.xml": "theme",
  };
  slides.forEach(({ title, lines }, index) => {
    const path = `ppt/slides/slide${index + 1}.xml`;
    parts[path] = "presentationml.slide";
    files[path] =
      `${XML}<p:sld ${spaces}><p:cSld><p:spTree>${GROUP}${box(2, "Title", [609600, 457200, 10972800, 1143000], 4000, "1F2328", [title])}${box(3, "Text", [609600, 1828800, 10972800, 4114800], 2400, "3B4252", lines)}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
    files[`ppt/slides/_rels/slide${index + 1}.xml.rels`] = relations([
      ["slideLayout", "../slideLayouts/slideLayout1.xml"],
    ]);
  });
  const listed = slides
    .map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 2}"/>`)
    .join("");
  return archive({
    "[Content_Types].xml": types(parts),
    "_rels/.rels": relations([["officeDocument", "ppt/presentation.xml"]]),
    "ppt/presentation.xml": `${XML}<p:presentation ${spaces}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${listed}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": relations([
      ["slideMaster", "slideMasters/slideMaster1.xml"],
      ...slides.map(
        (_, index) => ["slide", `slides/slide${index + 1}.xml`] as const,
      ),
      ["theme", "theme/theme1.xml"],
    ]),
    "ppt/slideMasters/slideMaster1.xml": `${XML}<p:sldMaster ${spaces}><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>${GROUP}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`,
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": relations([
      ["slideLayout", "../slideLayouts/slideLayout1.xml"],
      ["theme", "../theme/theme1.xml"],
    ]),
    "ppt/slideLayouts/slideLayout1.xml": `${XML}<p:sldLayout ${spaces} type="blank"><p:cSld name="Blank"><p:spTree>${GROUP}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`,
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": relations([
      ["slideMaster", "../slideMasters/slideMaster1.xml"],
    ]),
    "ppt/theme/theme1.xml": `${XML}<a:theme xmlns:a="${DRAWING}" name="Sample"><a:themeElements><a:clrScheme name="Sample">${colors}</a:clrScheme><a:fontScheme name="Sample">${font("majorFont")}${font("minorFont")}</a:fontScheme><a:fmtScheme name="Sample"><a:fillStyleLst>${fill}${fill}${fill}</a:fillStyleLst><a:lnStyleLst>${line}${line}${line}</a:lnStyleLst><a:effectStyleLst>${effect}${effect}${effect}</a:effectStyleLst><a:bgFillStyleLst>${fill}${fill}${fill}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`,
    ...files,
  });
}
