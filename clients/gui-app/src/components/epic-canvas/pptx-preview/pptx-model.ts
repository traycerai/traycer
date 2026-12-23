/**
 * Typed intermediate representation for a parsed `.pptx` presentation.
 *
 * Top-level element coordinates are converted from OOXML EMU
 * (914400 EMU = 96 CSS px) into CSS pixels relative to the slide's natural
 * size, and every inherited color, font, size, and placeholder position is
 * resolved before the DOM renderer sees it. Two coordinate-space exceptions
 * stay in their own units for the renderer to map:
 * - `PptxCustomPath` commands stay in each path's own `width`×`height` units.
 * - `PptxGroupElement.children` stay in the group's child coordinate space
 *   (`childOffsetX`/`childOffsetY`/`childExtentX`/`childExtentY`) until the
 *   renderer applies the group transform.
 */

export const EMU_PER_PIXEL = 9_525;
export const HUNDREDTH_PT_TO_PX = 96 / 7_200;

export type PptxLink =
  | { readonly kind: "external"; readonly href: string }
  | { readonly kind: "slide"; readonly slideNumber: number };

export interface PptxGradientStop {
  /** Position in `[0, 100]`. */
  readonly positionPercent: number;
  readonly color: string;
}

export type PptxFill =
  | { readonly kind: "none" }
  | { readonly kind: "solid"; readonly color: string }
  | {
      readonly kind: "linearGradient";
      /** Angle in degrees (CSS gradient convention: 0deg = to top, 90deg = to right). */
      readonly angleDeg: number;
      readonly stops: readonly PptxGradientStop[];
    }
  | {
      readonly kind: "radialGradient";
      readonly stops: readonly PptxGradientStop[];
    }
  | {
      readonly kind: "image";
      readonly mediaPath: string;
    };

export type PptxDashStyle =
  | "solid"
  | "dash"
  | "dot"
  | "dashDot"
  | "lgDash"
  | "sysDot"
  | "sysDash";

export interface PptxStroke {
  readonly widthPx: number;
  readonly color: string;
  readonly dash: PptxDashStyle;
}

export interface PptxCustomPath {
  readonly width: number;
  readonly height: number;
  readonly d: string;
  readonly fill: boolean;
  readonly stroke: boolean;
}

export type PptxGeometry =
  | {
      readonly kind: "preset";
      readonly name: string;
      readonly adjustments: Readonly<Record<string, number>>;
    }
  | {
      readonly kind: "custom";
      readonly paths: readonly PptxCustomPath[];
    };

export interface PptxRun {
  readonly text: string;
  readonly fontFamily: string;
  readonly fontSizePx: number;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly strikethrough: boolean;
  readonly color: string;
  readonly baselinePercent: number;
  readonly link: PptxLink | null;
}

export type PptxBullet =
  | { readonly kind: "none" }
  | {
      readonly kind: "char";
      readonly char: string;
      readonly color: string | null;
      readonly fontFamily: string | null;
      readonly sizePx: number | null;
    }
  | {
      readonly kind: "autoNum";
      readonly scheme: string;
      readonly startAt: number;
      readonly color: string | null;
      readonly sizePx: number | null;
    };

export type PptxTextAlign = "left" | "center" | "right" | "justify";

export interface PptxParagraph {
  readonly align: PptxTextAlign;
  readonly level: number;
  readonly marginLeftPx: number;
  readonly indentPx: number;
  readonly spaceBeforePx: number;
  readonly spaceAfterPx: number;
  readonly lineHeight: number | null;
  readonly bullet: PptxBullet;
  readonly runs: readonly PptxRun[];
}

export type PptxVerticalAnchor = "top" | "middle" | "bottom";

export interface PptxTextBody {
  readonly verticalAnchor: PptxVerticalAnchor;
  readonly paddingLeftPx: number;
  readonly paddingRightPx: number;
  readonly paddingTopPx: number;
  readonly paddingBottomPx: number;
  readonly wrap: boolean;
  readonly paragraphs: readonly PptxParagraph[];
}

export interface PptxBoxTransform {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rotationDeg: number;
  readonly flipH: boolean;
  readonly flipV: boolean;
}

export interface PptxShapeElement extends PptxBoxTransform {
  readonly kind: "shape";
  readonly geometry: PptxGeometry;
  readonly fill: PptxFill;
  readonly stroke: PptxStroke | null;
  readonly textBody: PptxTextBody | null;
  readonly link: PptxLink | null;
}

export interface PptxImageCrop {
  /** Fractions in `[0, 1]` trimmed from each edge. */
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface PptxPictureElement extends PptxBoxTransform {
  readonly kind: "picture";
  readonly mediaPath: string | null;
  readonly crop: PptxImageCrop | null;
  readonly alt: string;
  readonly stroke: PptxStroke | null;
  readonly geometry: PptxGeometry | null;
  readonly link: PptxLink | null;
}

export interface PptxConnectorElement extends PptxBoxTransform {
  readonly kind: "connector";
  readonly preset: string;
  readonly stroke: PptxStroke | null;
  readonly headArrow: boolean;
  readonly tailArrow: boolean;
}

export interface PptxTableCellBorders {
  readonly top: PptxStroke | null;
  readonly right: PptxStroke | null;
  readonly bottom: PptxStroke | null;
  readonly left: PptxStroke | null;
}

export interface PptxTableCell {
  readonly colSpan: number;
  readonly rowSpan: number;
  readonly hMerge: boolean;
  readonly vMerge: boolean;
  readonly fill: PptxFill;
  readonly borders: PptxTableCellBorders;
  readonly textBody: PptxTextBody | null;
}

export interface PptxTableRow {
  readonly heightPx: number;
  readonly cells: readonly PptxTableCell[];
}

export interface PptxTableElement extends PptxBoxTransform {
  readonly kind: "table";
  readonly colWidthsPx: readonly number[];
  readonly rows: readonly PptxTableRow[];
}

export interface PptxGroupElement extends PptxBoxTransform {
  readonly kind: "group";
  readonly childOffsetX: number;
  readonly childOffsetY: number;
  readonly childExtentX: number;
  readonly childExtentY: number;
  readonly children: readonly PptxElement[];
}

export interface PptxPlaceholderBox extends PptxBoxTransform {
  readonly kind: "placeholder";
  readonly label: string;
}

export type PptxElement =
  | PptxShapeElement
  | PptxPictureElement
  | PptxConnectorElement
  | PptxTableElement
  | PptxGroupElement
  | PptxPlaceholderBox;

export interface PptxSlide {
  /** 1-based slide number in presentation order. */
  readonly index: number;
  readonly background: PptxFill;
  readonly elements: readonly PptxElement[];
}

export interface PptxPresentation {
  readonly slideWidthPx: number;
  readonly slideHeightPx: number;
  readonly slides: readonly PptxSlide[];
}
