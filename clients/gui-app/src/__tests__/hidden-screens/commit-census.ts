/**
 * A stand-in for the React DevTools hook, installed before React loads: it
 * records which function components performed work in each commit, and in which
 * screen. A screen is a top-level surface or a hosted chat body. Only renders
 * are seen: a selector that runs and returns the same value leaves no trace.
 */

import * as React from "react";

/** The fields of a fiber this reads. */
interface Fiber {
  readonly tag: number;
  readonly flags: number;
  readonly type: unknown;
  readonly memoizedProps: unknown;
  readonly child: Fiber | null;
  readonly sibling: Fiber | null;
  readonly alternate: Fiber | null;
  readonly memoizedState: unknown;
  readonly dependencies: { readonly firstContext: ContextLink | null } | null;
}

interface ContextLink {
  readonly context: { readonly displayName?: string };
  readonly memoizedValue: unknown;
  readonly next: ContextLink | null;
}

interface HookLink {
  readonly memoizedState: unknown;
  readonly queue: unknown;
  readonly next: HookLink | null;
}

/** What woke a component: a state hook or a context whose value changed. */
export interface RenderCause {
  /** The `use…` functions between React and the component, innermost first. */
  readonly hooks: readonly string[];
  /** A shared snapshot has many callers. Its stack names only the last one. */
  readonly getSnapshot?: unknown;
  readonly label: string;
}

/** A component that rendered inside a screen. */
export interface ScreenRender {
  readonly component: string;
  /** Props whose values changed from the previous commit, or `null` if its parent did not render it. */
  readonly newProps: readonly string[] | null;
  /** Empty when it only followed its parent. */
  readonly causes: readonly RenderCause[];
  /** Its parent rendered it, whatever else changed in it. */
  readonly followedItsParent: boolean;
  /** Nothing above it in its screen rendered, so the work began with it. */
  readonly beganHere: boolean;
  readonly label: string;
}

type ScreenWork = Map<string, Map<string, ScreenRender>>;

// The setup file that installs the hook and the test that reads it are separate
// instances of this module. The first installs, and the record is shared.
const holder = globalThis as { __screenWork?: ScreenWork };
const installed = holder.__screenWork !== undefined;
const work: ScreenWork = (holder.__screenWork ??= new Map());

// Where each state hook and context read was called from, so that a report
// names the hook and not its position. An `Error` formats its stack only when
// it is read, so only the reported ones cost that.
const calledFrom = new WeakMap<object, Error>();

type HookFunction = (...args: unknown[]) => unknown;
type Dispatcher = Record<string, HookFunction | undefined>;
const patched = new WeakSet<Dispatcher>();

/** What React keeps for a hook, from what the call got or returned. */
const KEY_OF_CALL: Record<
  string,
  (args: unknown[], result: unknown) => unknown
> = {
  useState: (_args, result) => (result as unknown[])[1],
  useReducer: (_args, result) => (result as unknown[])[1],
  useSyncExternalStore: (args) => args[1],
  useContext: (args) => args[0],
  use: (args) => args[0],
};

function patch(dispatcher: Dispatcher): void {
  if (patched.has(dispatcher)) return;
  patched.add(dispatcher);
  for (const [name, keyOf] of Object.entries(KEY_OF_CALL)) {
    const hook = dispatcher[name];
    if (hook === undefined) continue;
    dispatcher[name] = (...args) => {
      const result = hook(...args);
      const key = keyOf(args, result);
      if (
        (typeof key === "function" || typeof key === "object") &&
        key !== null
      ) {
        calledFrom.set(key, new Error());
      }
      return result;
    };
  }
}

function hooksOf(key: unknown): string[] {
  if ((typeof key !== "function" && typeof key !== "object") || key === null) {
    return [];
  }
  const stack = calledFrom.get(key)?.stack ?? "";
  return [...stack.matchAll(/^\s+at (?:\S+\.)?(use[A-Z]\w*) \((.*)\)$/gm)]
    .map(([, name]) => name)
    .filter((name) => !(name in KEY_OF_CALL));
}

function shape(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (value instanceof Element) return "element";
  if (typeof value !== "object") return typeof value;
  return `{${Object.keys(value).slice(0, 6).join(",")}}`;
}

function cause(hooks: string[], fallback: string, value: unknown): RenderCause {
  const names = hooks.length > 0 ? hooks : [fallback];
  return { hooks: names, label: `${names.join(" < ")} ${shape(value)}` };
}

function causesOf(fiber: Fiber, previous: Fiber): RenderCause[] {
  const causes: RenderCause[] = [];
  let next = fiber.memoizedState as HookLink | null;
  let old = previous.memoizedState as HookLink | null;
  for (let index = 0; next !== null && old !== null; index += 1) {
    if (typeof next !== "object" || !("next" in next)) break;
    if (next.queue && !Object.is(next.memoizedState, old.memoizedState)) {
      const queue = next.queue as {
        readonly dispatch?: unknown;
        readonly getSnapshot?: unknown;
      };
      const hooks = hooksOf(queue.getSnapshot ?? queue.dispatch);
      causes.push({
        ...cause(hooks, `hook ${String(index)}`, next.memoizedState),
        getSnapshot: queue.getSnapshot,
      });
    }
    next = next.next;
    old = old.next;
  }
  let context = fiber.dependencies?.firstContext ?? null;
  let oldContext = previous.dependencies?.firstContext ?? null;
  while (context !== null && oldContext !== null) {
    if (!Object.is(context.memoizedValue, oldContext.memoizedValue)) {
      const name = context.context.displayName ?? "context";
      causes.push(cause(hooksOf(context.context), name, context.memoizedValue));
    }
    context = context.next;
    oldContext = oldContext.next;
  }
  return causes;
}

// Function, class, forwardRef, memo and simple memo.
const COMPONENT_TAGS = new Set([0, 1, 11, 14, 15]);
const HOST_TAG = 5;
const PERFORMED_WORK = 1;

const SCREEN_PREFIXES = [
  "top-level-surface-",
  "stable-tile-surface-record-",
] as const;

export function isScreenTestId(testId: string): boolean {
  return SCREEN_PREFIXES.some((prefix) => testId.startsWith(prefix));
}

/** The renders of each screen since the last call. */
export function takeScreenWork(): ReadonlyMap<string, ScreenRender[]> {
  const taken = new Map(
    [...work].map(([screen, renders]) => [screen, [...renders.values()]]),
  );
  work.clear();
  return taken;
}

function nameOf(type: unknown): string {
  if (typeof type === "function") {
    return (type as { displayName?: string }).displayName ?? type.name;
  }
  if (typeof type !== "object" || type === null) return "?";
  const wrapper = type as { type?: unknown; render?: unknown };
  return nameOf(wrapper.type ?? wrapper.render);
}

function screenOf(fiber: Fiber, outer: string | null): string | null {
  if (fiber.tag !== HOST_TAG) return outer;
  const props = fiber.memoizedProps as Record<string, unknown>;
  const testId = props["data-testid"];
  return typeof testId === "string" && isScreenTestId(testId) ? testId : outer;
}

/** Which props its parent gave new values, or `null` if it was not rendered. */
function newProps(fiber: Fiber, previous: Fiber): string[] | null {
  const next = fiber.memoizedProps as Record<string, unknown>;
  const old = previous.memoizedProps as Record<string, unknown>;
  if (next === old) return null;
  return Object.keys(next).filter((key) => !Object.is(next[key], old[key]));
}

/** What lies above a fiber: its screen, its component, and whether that rendered. */
interface Above {
  readonly screen: string | null;
  readonly owner: string;
  readonly rendered: boolean;
}

function record(
  fiber: Fiber,
  previous: Fiber | null,
  screen: string,
  above: Above,
): void {
  const component = nameOf(fiber.type);
  const props = previous === null ? null : newProps(fiber, previous);
  const causes = previous === null ? [] : causesOf(fiber, previous);
  const label = [
    component,
    above.owner === "" ? "" : ` (in ${above.owner})`,
    props === null ? "" : ` [new props: ${props.join(",")}]`,
    causes.length === 0 ? "" : " woken by ",
    causes.map((entry) => entry.label).join(" + "),
  ].join("");
  const renders = work.get(screen) ?? new Map<string, ScreenRender>();
  renders.set(label, {
    component,
    newProps: props,
    causes,
    followedItsParent: previous === null || props !== null,
    beganHere: !above.rendered,
    label,
  });
  work.set(screen, renders);
}

function visit(fiber: Fiber, previous: Fiber | null, outer: Above): void {
  const screen = screenOf(fiber, outer.screen);
  const above =
    screen === outer.screen ? outer : { ...outer, screen, rendered: false };
  const component = COMPONENT_TAGS.has(fiber.tag);
  const rendered =
    component && (previous === null || (fiber.flags & PERFORMED_WORK) !== 0);
  if (rendered && screen !== null) record(fiber, previous, screen, above);
  // An unchanged child list is a subtree React did not enter.
  if (previous !== null && fiber.child === previous.child) return;
  const inner = component
    ? {
        screen,
        owner: nameOf(fiber.type),
        rendered: above.rendered || rendered,
      }
    : above;
  for (let child = fiber.child; child !== null; child = child.sibling) {
    visit(child, child.alternate, inner);
  }
}

if (!installed) {
  const internals = Reflect.get(
    React,
    "__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE",
  ) as { H: Dispatcher | null };
  let current: Dispatcher | null = internals.H;
  Object.defineProperty(internals, "H", {
    configurable: true,
    get: () => current,
    set: (next: Dispatcher | null) => {
      if (next !== null) patch(next);
      current = next;
    },
  });
  Error.stackTraceLimit = 40;
  Object.defineProperty(globalThis, "__REACT_DEVTOOLS_GLOBAL_HOOK__", {
    configurable: true,
    value: {
      supportsFiber: true,
      inject: () => 1,
      onCommitFiberRoot: (_id: number, root: { readonly current: Fiber }) => {
        const { current: tree } = root;
        if (tree.alternate === null) return;
        visit(tree, tree.alternate, {
          screen: null,
          owner: "",
          rendered: false,
        });
      },
    },
  });
}
