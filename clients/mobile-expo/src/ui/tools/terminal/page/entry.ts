import { CanvasAddon } from "@xterm/addon-canvas";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { UnicodeGraphemesAddon } from "@xterm/addon-unicode-graphemes";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";
import { translateLineEditChord } from "@/lib/terminal-line-edit";
import { encodeTerminalKeyBarKey } from "@/lib/terminals/terminal-key-sequences";
import type {
  Command,
  Grid,
  Look,
  Output,
  PageEvent,
  PageOptions,
} from "./protocol";
import { trackTouches } from "./touch";
import { terminalWordAtPoint } from "@/components/epic-canvas/renderers/terminal-touch/terminal-touch-selection";

declare global {
  interface Window {
    terminalOptions: PageOptions;
    receive: (command: Command) => void;
    ReactNativeWebView: { postMessage: (message: string) => void };
  }
}

const RESIZE_DEBOUNCE_MS = 50;
// A box mid-layout measures a tiny grid. Reporting it would shrink the shared
// grid of every computer that shows this terminal.
const MIN_BOX_PX = 48;
// Fits that change nothing while the grid is still wrong mean the host never
// answered the last report, so it is sent again.
const UNANSWERED_FITS = 5;
const COLOR_REPORT =
  // oxlint-disable-next-line no-control-regex -- terminal escape sequence
  /\x1b\](?:10|11);rgb:[0-9a-fA-F]{1,4}\/[0-9a-fA-F]{1,4}\/[0-9a-fA-F]{1,4}(?:\x07|\x1b\\)/g;

function post(event: PageEvent) {
  window.ReactNativeWebView.postMessage(JSON.stringify(event));
}

function inactiveCursor(style: Look["cursorStyle"]) {
  return style === "block" ? "outline" : style;
}

function bytes(base64: string) {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function start(mount: HTMLElement, { look }: PageOptions) {
  const openLink = (_: MouseEvent, url: string) => post({ type: "link", url });
  const term = new Terminal({
    allowProposedApi: true,
    scrollback: 5000,
    scrollbar: { width: 4 },
    fontFamily: look.fontFamily,
    fontSize: look.fontSize,
    letterSpacing: 0,
    lineHeight: 1,
    theme: look.theme,
    cursorStyle: look.cursorStyle,
    cursorInactiveStyle: inactiveCursor(look.cursorStyle),
    cursorBlink: look.cursorBlink,
    minimumContrastRatio: 4.5,
    // Binary output makes the parser log every malformed sequence, which costs
    // more than parsing it.
    logLevel: "off",
    vtExtensions: { kittyKeyboard: true },
    macOptionIsMeta: false,
    linkHandler: { activate: openLink },
  });
  // The host lays out its snapshots with these width tables.
  term.loadAddon(new UnicodeGraphemesAddon());
  term.unicode.activeVersion = "15-graphemes";
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon(openLink));
  const search = new SearchAddon();
  term.loadAddon(search);
  term.open(mount);
  const canvas = new CanvasAddon();
  term.loadAddon(canvas);

  let replaying = 0;
  let parsingLive = 0;
  let written = false;
  let hostAnswersColors = false;
  let reported: Grid = { cols: 0, rows: 0 };
  let unanswered = 0;

  // One message per frame, however many chunks were parsed in it.
  let parsed: number[] = [];
  function acknowledge(id: number) {
    parsed.push(id);
    if (parsed.length > 1) return;
    setTimeout(() => {
      post({ type: "parsed", ids: parsed });
      parsed = [];
    }, 8);
  }

  function write({ id, redraw, encoding, data }: Output) {
    const chunk = encoding === "base64" ? bytes(data) : data;
    if (redraw === null) {
      written = true;
      // The parser can drop the callback of an empty write.
      if (chunk.length === 0) return acknowledge(id);
      parsingLive++;
      term.write(chunk, () => {
        parsingLive--;
        acknowledge(id);
      });
      return;
    }
    // A redraw positions every cell for the host's grid, so the grid changes
    // before it is parsed.
    if (redraw.cols > 0 && redraw.rows > 0) resize(redraw);
    reported = { cols: 0, rows: 0 };
    unanswered = 0;
    replaying++;
    // It replaces what is on screen, so a used terminal is reset first.
    if (written) term.write("\x1bc");
    written = true;
    term.write(chunk.length === 0 ? "\x1b[m" : chunk, () => {
      replaying--;
      acknowledge(id);
      refit();
    });
  }

  function resize({ cols, rows }: Grid) {
    if (term.cols !== cols || term.rows !== rows) term.resize(cols, rows);
  }

  function natural(): Grid | null {
    if (mount.clientWidth < MIN_BOX_PX || mount.clientHeight < MIN_BOX_PX)
      return null;
    const grid = fit.proposeDimensions();
    return grid && grid.cols > 0 && grid.rows > 0
      ? { cols: grid.cols, rows: grid.rows }
      : null;
  }
  function report(grid: Grid) {
    reported = grid;
    unanswered = 0;
    post({ type: "fits", grid });
  }
  // Only reports. The host picks the grid that fits every viewer and sends it
  // back as `grid`.
  function refit() {
    const grid = natural();
    if (grid === null) return;
    if (grid.cols !== reported.cols || grid.rows !== reported.rows)
      return report(grid);
    if (grid.cols === term.cols && grid.rows === term.rows) unanswered = 0;
    else if (++unanswered >= UNANSWERED_FITS) report(grid);
  }

  let pending: ReturnType<typeof setTimeout> | undefined;
  new ResizeObserver(() => {
    clearTimeout(pending);
    pending = setTimeout(refit, RESIZE_DEBOUNCE_MS);
  }).observe(mount);
  term.onRender(refit);

  term.onData((data) => {
    if (replaying > 0) return;
    const typed =
      parsingLive > 0 && hostAnswersColors
        ? data.replace(COLOR_REPORT, "")
        : data;
    if (typed) post({ type: "input", data: typed });
  });
  term.parser.registerOscHandler(52, (payload) => {
    const encoded = payload.slice(payload.indexOf(";") + 1);
    if (replaying > 0 || encoded === "?" || !encoded) return true;
    try {
      const text = new TextDecoder().decode(bytes(encoded));
      post({ type: "clipboard", text });
    } catch {
      // Not base64, so there is nothing to copy.
    }
    return true;
  });
  term.attachCustomKeyEventHandler((event) => {
    if (event.type !== "keydown") return true;
    const edit = translateLineEditChord(event, { isMac: true });
    if (edit !== null) {
      event.preventDefault();
      event.stopPropagation();
      term.input(edit, true);
      return false;
    }
    if (event.key === "PageUp" || event.key === "PageDown") {
      if (term.buffer.active.type === "alternate") return true;
      event.preventDefault();
      term.scrollPages(event.key === "PageUp" ? -1 : 1);
      return false;
    }
    if (event.metaKey && !event.ctrlKey && !event.altKey) {
      if (event.code === "KeyA" && !event.shiftKey) {
        event.preventDefault();
        term.selectAll();
      }
      return false;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
    }
    return true;
  });
  search.onDidChangeResults(({ resultIndex, resultCount }) =>
    post({ type: "found", index: resultIndex, total: resultCount }),
  );
  const { textarea } = term;
  textarea?.addEventListener("focus", () =>
    post({ type: "focus", focused: true }),
  );
  textarea?.addEventListener("blur", () =>
    post({ type: "focus", focused: false }),
  );

  let atEnd = true;
  const follow = () => {
    const { viewportY, baseY } = term.buffer.active;
    const next = viewportY >= baseY;
    if (next === atEnd) return;
    atEnd = next;
    post({ type: "scrolled", atEnd });
  };
  term.onScroll(follow);
  term.onRender(follow);

  let word: ReturnType<typeof terminalWordAtPoint> = null;
  trackTouches(mount, term, {
    onStart: () => post({ type: "dismissMenu" }),
    onTap: () => {
      if (term.hasSelection()) term.clearSelection();
      term.focus();
    },
    onMenu: (point) => {
      word = terminalWordAtPoint(term, point);
      post({
        type: "menu",
        ...point,
        word: word !== null,
        selected: term.hasSelection(),
      });
    },
  });

  function applyLook(next: Look) {
    term.options.theme = next.theme;
    term.options.fontFamily = next.fontFamily;
    term.options.fontSize = next.fontSize;
    term.options.cursorStyle = next.cursorStyle;
    term.options.cursorInactiveStyle = inactiveCursor(next.cursorStyle);
    term.options.cursorBlink = next.cursorBlink;
    document.body.style.background = next.theme.background ?? "";
    canvas.clearTextureAtlas();
    term.refresh(0, term.rows - 1);
    refit();
  }

  window.receive = (command) => {
    switch (command.type) {
      case "write":
        return command.output.forEach(write);
      case "grid": {
        resize(command.grid);
        const grid = natural();
        if (
          grid &&
          (grid.cols !== command.grid.cols || grid.rows !== command.grid.rows)
        )
          report(grid);
        return;
      }
      case "look":
        return applyLook(command.look);
      case "key":
        return term.input(
          encodeTerminalKeyBarKey(
            command.key,
            command.modifiers,
            term.modes.applicationCursorKeysMode ? "application" : "normal",
          ),
          true,
        );
      case "paste":
        term.paste(command.text);
        return term.focus();
      case "focus":
        return term.focus();
      case "blur":
        return term.blur();
      case "selectWord":
        if (word) term.select(word.column, word.row, word.length);
        return;
      case "selectAll":
        return term.selectAll();
      case "clearSelection":
        return term.clearSelection();
      case "readSelection":
        return post({
          type: "selection",
          purpose: command.purpose,
          text: term.getSelection(),
        });
      case "find": {
        const options = {
          incremental: command.incremental,
          decorations: {
            matchBackground: "#854d0e",
            matchOverviewRuler: "#f59e0b",
            activeMatchBackground: "#facc15",
            activeMatchColorOverviewRuler: "#facc15",
          },
        };
        if (command.forward) search.findNext(command.query, options);
        else search.findPrevious(command.query, options);
        return;
      }
      case "endFind":
        search.clearDecorations();
        return term.clearSelection();
      case "scrollToEnd":
        return term.scrollToBottom();
      case "hostAnswersColors":
        hostAnswersColors = command.value;
    }
  };
}

const mount = document.getElementById("terminal");
try {
  if (mount) {
    start(mount, window.terminalOptions);
    post({ type: "ready" });
  }
} catch (error) {
  post({ type: "failed", message: String(error) });
}
