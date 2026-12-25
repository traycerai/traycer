import mermaid from "../../../../../../../gui-app/node_modules/mermaid";
import { buildMermaidThemeVariables } from "@/editor-core/nodes/mermaid/mermaid-theme";
import type { DiagramAnswer, DiagramColors, DiagramJob } from "./protocol";

declare global {
  interface Window {
    draw: (job: DiagramJob) => void;
    ReactNativeWebView: { postMessage: (message: string) => void };
  }
}

const FONT = '-apple-system, system-ui, "Helvetica Neue", sans-serif';
// A picture's size on the phone is its pixels, however well it compresses.
const MAX_PIXELS = 9_000_000;
const MAX_SIDE = 8192;

function post(answer: DiagramAnswer) {
  window.ReactNativeWebView.postMessage(JSON.stringify(answer));
}

const LIGHT = "#b9d6ff #c7e8c4 #fbdc9b #e3cdfb #f9c9c4 #bde6ec #f6cbe3 #d5dbe3";
const DARK = "#234a7d #2b5a33 #6d5112 #553a78 #77352f #1f5660 #6f3557 #454c57";
const LIGHT_LINES =
  "#2f7de1 #2f9445 #c98a00 #8a4fd3 #d2473b #1590a3 #c2408f #66717f";
const DARK_LINES =
  "#6cb2ff #7cca78 #e9b64f #d59bf6 #ff9691 #5cc8d7 #f29ccb #a7b0bc";

function numbered(name: string, count: number, values: readonly string[]) {
  return Object.fromEntries(
    Array.from({ length: count }, (_, index) => [
      name + index,
      values[index % values.length],
    ]),
  );
}

/** Charts and maps tell their parts apart by colour. */
function parts(colors: DiagramColors) {
  const { dark, text, background, border, line } = colors;
  const fills = (dark ? DARK : LIGHT).split(" ");
  const lines = (dark ? DARK_LINES : LIGHT_LINES).split(" ");
  return {
    ...numbered("pie", 13, [fills[7], ...fills]),
    pieStrokeColor: background,
    pieOuterStrokeColor: border,
    pieOpacity: "1",
    ...numbered("cScale", 12, fills),
    ...numbered("cScaleInv", 12, lines),
    ...numbered("cScalePeer", 12, lines),
    ...numbered("cScaleLabel", 12, [text]),
    ...numbered("fillType", 8, fills),
    ...numbered("git", 8, lines),
    ...numbered("gitBranchLabel", 8, [dark ? "#0a0a0a" : "#ffffff"]),
    taskBkgColor: fills[0],
    taskBorderColor: lines[0],
    activeTaskBkgColor: fills[2],
    activeTaskBorderColor: lines[2],
    doneTaskBkgColor: fills[7],
    doneTaskBorderColor: lines[7],
    critBkgColor: fills[4],
    critBorderColor: lines[4],
    taskTextColor: text,
    taskTextDarkColor: text,
    taskTextLightColor: text,
    taskTextOutsideColor: text,
    xyChart: {
      backgroundColor: background,
      plotColorPalette: lines.join(),
      titleColor: text,
      dataLabelColor: text,
      xAxisTitleColor: text,
      xAxisLabelColor: text,
      xAxisTickColor: line,
      xAxisLineColor: line,
      yAxisTitleColor: text,
      yAxisLabelColor: text,
      yAxisTickColor: line,
      yAxisLineColor: line,
    },
    packet: {
      startByteColor: text,
      endByteColor: text,
      labelColor: text,
      titleColor: text,
      blockStrokeColor: border,
      blockFillColor: fills[0],
    },
  };
}

function useColors(colors: DiagramColors) {
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    theme: "base",
    fontFamily: FONT,
    // WebKit refuses to hand out a canvas that ever held an HTML label.
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    class: { htmlLabels: false },
    journey: { textPlacement: "tspan" },
    // A diagram may set its own options, but not these.
    secure: [
      "secure",
      "securityLevel",
      "startOnLoad",
      "maxTextSize",
      "suppressErrorRendering",
      "maxEdges",
      "htmlLabels",
      "textPlacement",
    ],
    themeCSS: `text.task, text.journey-section { fill: ${colors.text}; }`,
    themeVariables: {
      ...buildMermaidThemeVariables({
        primary: colors.text,
        foreground: colors.text,
        muted: colors.group,
        border: colors.border,
        background: colors.background,
        accent: colors.node,
      }),
      darkMode: colors.dark,
      fontFamily: FONT,
      lineColor: colors.line,
      signalColor: colors.line,
      actorLineColor: colors.border,
      transitionColor: colors.line,
      ...parts(colors),
    },
  });
}

/** The drawing with its own size written on it, as strict XML. */
function measured(markup: string) {
  const holder = document.createElement("div");
  holder.innerHTML = markup;
  const svg = holder.querySelector("svg");
  if (!svg) throw new Error("The diagram is empty.");
  const box = svg.viewBox.baseVal;
  const width = Math.ceil(box?.width || parseFloat(svg.style.maxWidth) || 0);
  const height = Math.ceil(box?.height || 0);
  if (!width || !height) throw new Error("The diagram is empty.");
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.style.maxWidth = "";
  return { text: new XMLSerializer().serializeToString(svg), width, height };
}

async function picture(
  svg: string,
  width: number,
  height: number,
  background: string,
): Promise<string> {
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const scale = Math.min(
    3,
    Math.sqrt(MAX_PIXELS / (width * height)),
    MAX_SIDE / Math.max(width, height),
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("There is no room to draw the diagram.");
  context.fillStyle = background;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const url = canvas.toDataURL("image/png");
  // WebKit frees a canvas's memory late unless it is emptied.
  canvas.width = 0;
  canvas.height = 0;
  return url.slice(url.indexOf(",") + 1);
}

let applied = "";
let queue = Promise.resolve();
window.draw = (job) => {
  queue = queue.then(async () => {
    const { id, source, colors } = job;
    try {
      const wanted = JSON.stringify(colors);
      if (applied !== wanted) useColors(colors);
      applied = wanted;
      const { svg: markup } = await mermaid.render(`diagram-${id}`, source);
      const { text: svg, width, height } = measured(markup);
      const png = await picture(svg, width, height, colors.background);
      post({ type: "drawn", id, width, height, png, svg });
    } catch (error) {
      document.getElementById(`ddiagram-${id}`)?.remove();
      const reason = error instanceof Error ? error.message : String(error);
      post({ type: "failed", id, reason });
    }
  });
};
post({ type: "ready" });
