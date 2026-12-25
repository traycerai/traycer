import { Directory, File, Paths } from "expo-file-system";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
} from "react";
import { StyleSheet, View } from "react-native";
import { WebView } from "react-native-webview";
import { onAccountLeft } from "../../../auth/account-scope";
import { pageHtml } from "./page/document";
import type { DiagramAnswer, DiagramColors, DiagramJob } from "./page/protocol";

/** A diagram drawn before: a picture file, and the drawing it was made from. */
export interface Drawing {
  readonly uri: string;
  /** In points, as the diagram asks to be shown. */
  readonly width: number;
  readonly height: number;
  readonly svg: () => string;
}

export type DrawingState =
  /** Nothing here can draw, so the text is all there is to show. */
  | { readonly status: "unavailable" }
  | { readonly status: "drawing" }
  | { readonly status: "failed"; readonly reason: string }
  | { readonly status: "ready"; readonly drawing: Drawing };

/** What the engine has settled. */
type Settled = Extract<DrawingState, { status: "failed" | "ready" }>;

const DRAWING: DrawingState = { status: "drawing" };
const UNAVAILABLE: DrawingState = { status: "unavailable" };

const START_LIMIT = 20_000;
const DRAW_LIMIT = 15_000;
/** The page holds a good deal of memory, so it goes when nothing needs it. */
const IDLE = 20_000;
const KEPT = 150;

// The number changes when the same source would be drawn differently.
const root = new Directory(Paths.cache, "diagrams-1");
const FOLDER = /^([0-9a-z]+)-(\d+)x(\d+)$/;

let settled: Map<string, Settled> | null = null;
function known(): Map<string, Settled> {
  if (settled) return settled;
  settled = new Map();
  if (!root.exists) return settled;
  const folders = root.list();
  if (folders.length > KEPT) {
    root.delete();
    return settled;
  }
  for (const folder of folders) {
    const parts = FOLDER.exec(folder.name);
    if (parts && folder instanceof Directory)
      settled.set(parts[1], {
        status: "ready",
        drawing: at(folder, Number(parts[2]), Number(parts[3])),
      });
  }
  return settled;
}

function at(folder: Directory, width: number, height: number): Drawing {
  return {
    uri: new File(folder, "Diagram.png").uri,
    width,
    height,
    svg: () => new File(folder, "Diagram.svg").textSync(),
  };
}

async function keep(
  key: string,
  drawn: Extract<DiagramAnswer, { type: "drawn" }>,
): Promise<Drawing> {
  const { width, height, png, svg } = drawn;
  const folder = new Directory(root, `${key}-${width}x${height}`);
  if (folder.exists) folder.delete();
  folder.create({ intermediates: true });
  await new File(folder, "Diagram.svg").write(svg);
  await new File(folder, "Diagram.png").write(png, { encoding: "base64" });
  return at(folder, width, height);
}

/** Two 32-bit halves of a 64-bit FNV-like hash, and the length. */
function keyOf(source: string, colors: DiagramColors): string {
  const text = JSON.stringify(colors) + source;
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x5bd1e995) + (b >>> 13);
  }
  return [a >>> 0, b >>> 0, text.length].map((n) => n.toString(36)).join("");
}

interface Waiting extends DiagramJob {
  readonly key: string;
  readonly listeners: Set<(state: Settled) => void>;
}

const waiting = new Map<string, Waiting>();
const changed = new Set<() => void>();
let page: { readonly send: (job: DiagramJob) => void } | null = null;
let mounted = false;
let awake = false;
let run = 0;
let current: Waiting | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let nextId = 0;
/** Goes up when the account leaves, so its last drawing is not kept. */
let account = 0;

function tell() {
  for (const listener of changed) listener();
}
function subscribe(listener: () => void) {
  changed.add(listener);
  return () => {
    changed.delete(listener);
  };
}
function after(delay: number, action: () => void) {
  clearTimeout(timer);
  timer = setTimeout(action, delay);
}

function settle(job: Waiting, state: Settled, lasting: boolean) {
  if (waiting.get(job.key) === job) waiting.delete(job.key);
  if (current === job) current = null;
  if (lasting) known().set(job.key, state);
  for (const listener of job.listeners) listener(state);
}

/** Ends the page, and starts a new one if there is still work. */
function restart(reason: string) {
  page = null;
  const failed = current ? [current] : [...waiting.values()];
  for (const job of failed) settle(job, { status: "failed", reason }, false);
  run++;
  awake = false;
  tell();
  work();
}

function work() {
  if (!mounted || current) return;
  // The newest request is the one on screen: older ones have scrolled away.
  const job = [...waiting.values()].at(-1);
  if (!job) {
    if (awake)
      after(IDLE, () => {
        page = null;
        awake = false;
        tell();
      });
    return;
  }
  if (!awake) {
    awake = true;
    tell();
    after(START_LIMIT, () => restart("The diagram could not be drawn."));
  }
  if (!page) return;
  current = job;
  after(DRAW_LIMIT, () => restart("The diagram took too long to draw."));
  page.send({ id: job.id, source: job.source, colors: job.colors });
}

function answer(
  from: number,
  message: DiagramAnswer,
  send: (job: DiagramJob) => void,
) {
  if (!awake || from !== run) return;
  if (message.type === "ready") {
    page = { send };
    work();
    return;
  }
  const job = current;
  if (job?.id !== message.id) return;
  if (message.type === "failed")
    settle(job, { status: "failed", reason: message.reason }, true);
  else {
    const owner = account;
    keep(job.key, message).then(
      (drawing) => {
        if (owner === account) settle(job, { status: "ready", drawing }, true);
      },
      () => {
        if (owner !== account) return;
        const reason = "There is no room to keep the diagram.";
        settle(job, { status: "failed", reason }, false);
      },
    );
  }
  if (current === job) current = null;
  waiting.delete(job.key);
  work();
}

function request(
  key: string,
  source: string,
  colors: DiagramColors,
  listener: (state: Settled) => void,
): () => void {
  let job = waiting.get(key);
  if (!job) {
    job = { id: ++nextId, key, source, colors, listeners: new Set() };
    waiting.set(key, job);
  }
  const asked = job;
  asked.listeners.add(listener);
  work();
  return () => {
    asked.listeners.delete(listener);
    if (asked.listeners.size || current === asked) return;
    if (waiting.get(key) === asked) waiting.delete(key);
  };
}

onAccountLeft(() => {
  try {
    if (root.exists) root.delete();
  } catch {
    // Signing out goes on. The system empties this folder too.
  }
  account++;
  run++;
  clearTimeout(timer);
  waiting.clear();
  settled = null;
  current = null;
  page = null;
  awake = false;
  tell();
});

/**
 * The picture of a diagram. `source` is `null` while it is still arriving.
 * Call `lost` when the file could not be shown, as after the system emptied
 * the cache: it is drawn once more.
 */
export function useDrawing(
  source: string | null,
  colors: DiagramColors,
): { readonly state: DrawingState; readonly lost: () => void } {
  const drawable = useSyncExternalStore(subscribe, () => mounted);
  const key = source === null ? null : keyOf(source, colors);
  const [state, setState] = useState<{
    readonly key: string;
    readonly state: Settled;
  } | null>(null);
  const [redrawn, setRedrawn] = useState(false);
  const found =
    key === null
      ? null
      : (known().get(key) ?? (state?.key === key ? state.state : null));
  const wanted = found === null && drawable;
  useEffect(() => {
    if (!wanted || key === null || source === null) return;
    return request(key, source, colors, (next) =>
      setState({ key, state: next }),
    );
  }, [colors, key, source, wanted]);
  return {
    state: found ?? (drawable || key === null ? DRAWING : UNAVAILABLE),
    lost: () => {
      if (key === null || redrawn) return;
      known().delete(key);
      setState(null);
      setRedrawn(true);
    },
  };
}

/**
 * Draws every diagram of the app in one hidden page, one at a time. Mount it
 * once at the root. It is nothing until a diagram is asked for.
 */
export function DiagramEngine() {
  useEffect(() => {
    mounted = true;
    tell();
    work();
    return () => {
      mounted = false;
      page = null;
      awake = false;
      current = null;
      clearTimeout(timer);
      tell();
    };
  }, []);
  const shown = useSyncExternalStore(subscribe, () => (awake ? run : null));
  if (shown === null) return null;
  return <Page key={shown} id={shown} />;
}

function Page({ id }: { id: number }) {
  const view = useRef<ComponentRef<typeof WebView>>(null);
  const [source] = useState(() => ({ html: pageHtml() }));
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={styles.hidden}
    >
      <WebView
        ref={view}
        source={source}
        incognito
        originWhitelist={["*"]}
        onShouldStartLoadWithRequest={({ url }) => url.startsWith("about:")}
        setSupportMultipleWindows={false}
        onMessage={({ nativeEvent }) =>
          answer(id, JSON.parse(nativeEvent.data) as DiagramAnswer, (job) =>
            view.current?.injectJavaScript(`draw(${JSON.stringify(job)});true`),
          )
        }
        onContentProcessDidTerminate={() => {
          if (id === run) restart("The diagram is too large to draw.");
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // Charts are laid out for this width. It has to be in the window to run.
  hidden: {
    position: "absolute",
    left: -2000,
    top: 0,
    width: 720,
    height: 900,
    opacity: 0,
  },
});
