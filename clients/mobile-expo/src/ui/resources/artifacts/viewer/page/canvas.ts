import { resolveCanvasBoardLink } from "@/components/canvas-artifact/canvas-links";
import {
  boardFrame,
  boardName,
  selectLiveBoards,
} from "@/components/canvas-artifact/canvas-model";
import type { ArtifactManifest } from "@/lib/sandbox/artifact-serving/artifact-manifest";
import type { SandboxTheme } from "@/lib/sandbox/theme-map";
import type {
  CanvasBoard,
  CanvasBoardFrame,
} from "@traycer/protocol/persistence/epic/canvas-layout";
import type {
  BoardDestination,
  CanvasItems,
  CanvasScene,
  CanvasView,
  ToViewer,
} from "../protocol";
import { tell } from "./app";
import { mountFiles } from "./files";
import { filesChanged, openFrame, type Frame } from "./frame";
import { drawNote, noteFrame } from "./notes";
import { button, drawing, make } from "./view";

/** What today's phone app keeps live, so a pinch cannot exhaust the page. */
const LIVE_SLOTS = 8;
const LOADING_AT_ONCE = 3;
/** Empty canvas around what is drawn, so its edges can be brought to the middle. */
const MARGIN = 480;
const LANDING_ZOOM = 0.6;
const LANDING_SPOT = { x: 60, y: 150 };
/** The most a board's name takes above it. */
const HEADER_ROOM = 100;

interface LiveBoard {
  frame: Frame;
  /** Takes over from `frame` once it is ready. */
  next: Frame | null;
  loading: boolean;
  moved: boolean;
}

interface BoardView {
  readonly root: HTMLElement;
  readonly body: HTMLElement;
  readonly name: HTMLElement;
  readonly play: HTMLButtonElement;
}

function icon(path: string): SVGElement {
  const svg = drawing("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" });
  svg.append(drawing("path", { d: path }));
  return svg;
}
const PLAY = "M7 4.5v15l12-7.5z";
const STOP = "M6 6h12v12H6z";
const OPEN =
  "M4 4h6v2H6v4H4zM14 4h6v6h-2V6h-4zM4 14h2v4h4v2H4zM18 14h2v6h-6v-2h4z";

/** Another board's document cannot be read by this one; a shared file can. */
export function boardReads(board: string): (path: string) => boolean {
  return (path) =>
    path === board ||
    !(
      path === "canvas.json" ||
      (path.startsWith("boards/") && /\.html?$/i.test(path))
    );
}

export function setViewport(content: string): void {
  let meta = document.querySelector<HTMLMetaElement>("meta[name=viewport]");
  if (meta === null) {
    meta = document.createElement("meta");
    meta.name = "viewport";
    document.head.append(meta);
  }
  meta.content = content;
}

function titleOf(path: string, board: CanvasBoard): string {
  return board.title || boardName(path);
}

/** One page of a canvas. The browser's own scrolling and pinch move it. */
export function showCanvas(scene: CanvasScene, root: HTMLElement) {
  let { items, theme } = scene;
  let manifest: ArtifactManifest = scene.source.manifest;
  let playing: string | null = null;
  let recent: readonly string[] = [];
  let origin = { x: 0, y: 0 };
  let settling = 0;
  const live = new Map<string, LiveBoard>();
  const views = new Map<string, BoardView>();
  const world = make("div", "world");
  const boardLayer = make("div", "");
  const noteLayer = make("div", "");
  world.append(boardLayer, noteLayer);
  root.append(world);
  let images = mountFiles(scene.source, theme, { nonce: crypto.randomUUID() });

  function boundsOf(shown: CanvasItems) {
    const frames = [
      ...shown.boards.map(([, board]) => {
        const { x, y, w, h } = boardFrame(board);
        return { x, y: y - HEADER_ROOM, w, h: h + HEADER_ROOM };
      }),
      ...shown.notes.map(([, note]) => noteFrame(note)),
    ];
    const left = Math.min(0, ...frames.map((frame) => frame.x));
    const top = Math.min(0, ...frames.map((frame) => frame.y));
    const right = Math.max(0, ...frames.map((frame) => frame.x + frame.w));
    const bottom = Math.max(0, ...frames.map((frame) => frame.y + frame.h));
    const { width, height } = scene.size;
    return {
      x: left - MARGIN,
      y: top - MARGIN,
      w: Math.max(right - left + 2 * MARGIN, (2 * width) / LANDING_ZOOM),
      h: Math.max(bottom - top + 2 * MARGIN, (2 * height) / LANDING_ZOOM),
    };
  }

  function currentView(): CanvasView {
    const seen = window.visualViewport;
    return {
      x: (seen?.pageLeft ?? window.scrollX) + origin.x,
      y: (seen?.pageTop ?? window.scrollY) + origin.y,
      zoom: seen?.scale ?? 1,
    };
  }

  function moveTo(view: Pick<CanvasView, "x" | "y">, smooth: boolean): void {
    window.scrollTo({
      left: view.x - origin.x,
      top: view.y - origin.y,
      behavior: smooth ? "smooth" : "instant",
    });
  }

  function onScreen(): CanvasBoardFrame {
    const { x, y } = currentView();
    const seen = window.visualViewport;
    return {
      x,
      y,
      w: seen?.width ?? window.innerWidth,
      h: seen?.height ?? window.innerHeight,
    };
  }

  function center(path: string): void {
    const board = items.boards.find(([item]) => item === path)?.[1];
    if (board === undefined) return;
    const frame = boardFrame(board);
    const { w, h } = onScreen();
    moveTo(
      {
        x: frame.x + frame.w / 2 - w / 2,
        y: frame.h > h ? frame.y - HEADER_ROOM : frame.y + frame.h / 2 - h / 2,
      },
      true,
    );
  }

  function follow(from: string, href: string): void {
    const target = resolveCanvasBoardLink(from, href, items.paths);
    if (target === null || playing !== from) return;
    if (target.path === from) {
      navigate(from, target);
      return;
    }
    stop();
    if (items.boards.some(([path]) => path === target.path)) {
      play(target.path, target);
      center(target.path);
    } else tell({ type: "board-link", destination: target });
  }

  function navigate(path: string, to: BoardDestination): void {
    const board = live.get(path);
    if (board === undefined || (to.search === "" && to.hash === "")) return;
    board.moved = true;
    void board.frame.bridge.navigateCanvas(to);
  }

  let arriving: BoardDestination | null = null;
  function ready(path: string): void {
    const board = live.get(path);
    if (board === undefined) return;
    void board.frame.bridge.setMode(playing === path ? "play" : "edit");
    if (arriving?.path === path) {
      const to = arriving;
      arriving = null;
      navigate(path, to);
    }
  }

  function open(path: string): Frame | null {
    const board = items.boards.find(([item]) => item === path)?.[1];
    if (board === undefined) return null;
    const frame: Frame | null = openFrame({
      source: { ...scene.source, manifest },
      theme,
      entryPath: path,
      title: titleOf(path, board),
      displayMode: "inline",
      pages: null,
      events: {
        onStatus(status) {
          tell({ type: "status", board: path, status });
          const current = live.get(path);
          if (current === undefined) return;
          if (status !== "ready" && status !== "crashed") return;
          const settled = current.frame === frame || current.next === frame;
          if (!settled) return;
          current.loading = false;
          if (current.next !== null && current.next === frame)
            takeOver(path, current, current.next);
          else if (status === "ready") ready(path);
          views
            .get(path)
            ?.root.classList.toggle("crashed", status === "crashed");
          selectLive();
        },
        onRelativeLink: (href) => follow(path, href),
        onPageError: (error) => tell({ type: "error", path, error }),
      },
    });
    return frame;
  }

  function takeOver(path: string, board: LiveBoard, next: Frame): void {
    const old = board.frame;
    void old.bridge.scrollPosition().then((position) => {
      if (board.next !== next) return;
      if (position !== null) void next.bridge.scrollTo(position);
      board.next = null;
      board.frame = next;
      board.moved = false;
      next.element.classList.remove("waiting");
      old.dispose();
      ready(path);
    });
  }

  function start(path: string): void {
    const frame = open(path);
    if (frame === null) return;
    const loading = frame.bridge.status === "loading";
    live.set(path, { frame, next: null, loading, moved: false });
    views.get(path)?.body.replaceChildren(frame.element);
  }

  /** Loads the board again behind the one on screen. */
  function reload(path: string): void {
    const board = live.get(path);
    if (board === undefined) return;
    board.next?.dispose();
    const next = open(path);
    board.next = next;
    if (next === null) return;
    board.loading = true;
    next.element.classList.add("waiting");
    views.get(path)?.body.append(next.element);
  }

  function close(path: string): void {
    const board = live.get(path);
    live.delete(path);
    board?.next?.dispose();
    board?.frame.dispose();
    const item = items.boards.find(([shown]) => shown === path);
    if (item !== undefined) drawEmpty(path, item[1]);
  }

  function drawEmpty(path: string, board: CanvasBoard): void {
    const { w, h } = boardFrame(board);
    const name = make("span", "");
    name.textContent = titleOf(path, board);
    const size = make("small", "");
    size.textContent = `${Math.round(w)} × ${Math.round(h)}`;
    const empty = make("div", "empty");
    empty.append(name, size);
    views.get(path)?.body.replaceChildren(empty);
  }

  function selectLive(): void {
    if (document.hidden) return;
    const wanted = selectLiveBoards({
      boards: Object.fromEntries(items.boards),
      pageBoards: items.boards.map(([path]) => path),
      byteLengths: Object.fromEntries(
        Object.entries(manifest.files).map(([path, file]) => [
          path,
          file.byteLength,
        ]),
      ),
      viewport: onScreen(),
      fullscreenBoard: null,
      playingBoard: playing,
      recentBoards: recent,
      slotBudget: LIVE_SLOTS,
    });
    for (const path of live.keys()) if (!wanted.has(path)) close(path);
    let loading = [...live.values()].filter((board) => board.loading).length;
    for (const path of wanted) {
      if (loading >= LOADING_AT_ONCE) return;
      if (live.has(path)) continue;
      start(path);
      loading += 1;
    }
  }

  function showPlaying(): void {
    for (const [path, view] of views) {
      const active = path === playing;
      view.root.classList.toggle("playing", active);
      view.play.replaceChildren(icon(active ? STOP : PLAY));
      view.play.setAttribute(
        "aria-label",
        `${active ? "Stop" : "Play"} ${view.name.textContent}`,
      );
    }
  }

  function stop(): void {
    const path = playing;
    if (path === null) return;
    playing = null;
    const board = live.get(path);
    if (board?.moved === true) reload(path);
    else void board?.frame.bridge.setMode("edit");
    showPlaying();
    tell({ type: "playing", path: null });
  }

  function play(path: string, to: BoardDestination | null): void {
    if (playing !== null && playing !== path) stop();
    playing = path;
    recent = [path, ...recent.filter((item) => item !== path)].slice(
      0,
      LIVE_SLOTS,
    );
    arriving = to;
    selectLive();
    if (live.get(path)?.loading === false) ready(path);
    showPlaying();
    tell({ type: "playing", path });
  }

  function boardView(path: string): BoardView {
    const known = views.get(path);
    if (known !== undefined) return known;
    const element = make("section", "board");
    const header = make("header", "");
    const name = make("span", "name");
    const playButton = button("", "control");
    const openButton = button("", "control");
    openButton.append(icon(OPEN));
    openButton.setAttribute("aria-label", "Open board");
    playButton.addEventListener("click", () => {
      if (playing === path) stop();
      else play(path, null);
    });
    openButton.addEventListener("click", () =>
      tell({ type: "open-board", path }),
    );
    header.append(name, playButton, openButton);
    const body = make("div", "body");
    const retry = button(
      "Couldn't load this page from its host. Retry",
      "retry",
    );
    retry.addEventListener("click", () => {
      close(path);
      element.classList.remove("crashed");
      selectLive();
    });
    element.append(header, body, make("div", "shield"), retry);
    boardLayer.append(element);
    const view = { root: element, body, name, play: playButton };
    views.set(path, view);
    return view;
  }

  function place(element: HTMLElement | SVGElement, frame: CanvasBoardFrame) {
    element.style.left = `${frame.x - origin.x}px`;
    element.style.top = `${frame.y - origin.y}px`;
    element.style.width = `${frame.w}px`;
    element.style.height = `${frame.h}px`;
  }

  function draw(): void {
    const bounds = boundsOf(items);
    origin = { x: bounds.x, y: bounds.y };
    world.style.width = `${bounds.w}px`;
    world.style.height = `${bounds.h}px`;
    const shown = new Set(items.boards.map(([path]) => path));
    for (const [path, view] of views) {
      if (shown.has(path)) continue;
      close(path);
      view.root.remove();
      views.delete(path);
      if (playing === path) stop();
    }
    items.boards.forEach(([path, board], index) => {
      const view = boardView(path);
      place(view.root, boardFrame(board));
      view.root.style.zIndex = String(index);
      view.root.style.setProperty(
        "--radius",
        `${Math.max(0, board.radius ?? 0)}px`,
      );
      view.name.textContent = titleOf(path, board);
      if (!live.has(path)) drawEmpty(path, board);
    });
    noteLayer.replaceChildren(
      ...items.notes.map(([, note]) => {
        const box = make("div", "note");
        place(box, noteFrame(note));
        box.append(drawNote(note, images.address));
        return box;
      }),
    );
    showPlaying();
  }

  function settle(): void {
    window.clearTimeout(settling);
    settling = window.setTimeout(() => {
      selectLive();
      tell({ type: "view", view: currentView() });
    }, 150);
  }
  function zoomed(): void {
    world.style.setProperty("--zoom", String(currentView().zoom));
    settle();
  }

  const bounds = boundsOf(items);
  const first = items.boards.at(0);
  const spot = first === undefined ? { x: 0, y: 0 } : boardFrame(first[1]);
  const landing: CanvasView = scene.view ?? {
    x: spot.x - LANDING_SPOT.x / LANDING_ZOOM,
    y: spot.y - LANDING_SPOT.y / LANDING_ZOOM,
    zoom: LANDING_ZOOM,
  };
  const whole = Math.min(
    scene.size.width / bounds.w,
    scene.size.height / bounds.h,
  );
  setViewport(
    `width=device-width, initial-scale=${landing.zoom}, minimum-scale=${Math.max(0.1, Math.min(whole, landing.zoom))}, maximum-scale=4, user-scalable=yes`,
  );
  world.style.setProperty("--zoom", String(landing.zoom));
  draw();
  // The first layout puts the zoom in place, which can move the page.
  let tries = 0;
  const land = (): void => {
    moveTo(landing, false);
    tries += 1;
    if (tries < 3) {
      requestAnimationFrame(land);
      return;
    }
    if (scene.play !== null) {
      play(scene.play.path, scene.play);
      center(scene.play.path);
    }
    selectLive();
    window.addEventListener("scroll", settle, { passive: true });
    window.visualViewport?.addEventListener("scroll", settle);
    window.visualViewport?.addEventListener("resize", zoomed);
    document.addEventListener("visibilitychange", settle);
  };
  land();

  return {
    receive(message: ToViewer): void {
      switch (message.type) {
        case "stop":
          stop();
          return;
        case "center":
          center(message.path);
          return;
        case "items": {
          const view = currentView();
          const before = origin;
          items = message.items;
          draw();
          if (before.x !== origin.x || before.y !== origin.y)
            moveTo(view, false);
          selectLive();
          return;
        }
        case "manifest": {
          const before = manifest;
          manifest = message.manifest;
          const pictures = new Set(
            items.notes.flatMap(([, note]) =>
              note.src === undefined ? [] : [note.src],
            ),
          );
          if (filesChanged(before, manifest, (path) => pictures.has(path))) {
            images.dispose();
            images = mountFiles({ ...scene.source, manifest }, theme, {
              nonce: crypto.randomUUID(),
            });
            draw();
          } else images.replaceManifest(manifest);
          for (const path of live.keys())
            if (filesChanged(before, manifest, boardReads(path))) reload(path);
            else live.get(path)?.frame.replaceManifest(manifest);
          selectLive();
          return;
        }
      }
    },
    setTheme(next: SandboxTheme): void {
      theme = next;
      for (const board of live.values()) {
        board.frame.setTheme(next);
        board.next?.setTheme(next);
      }
    },
  };
}
