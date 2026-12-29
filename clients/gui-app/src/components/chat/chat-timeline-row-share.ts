import {
  type SyntheticEvent,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ChatMessageActions } from "@/components/chat/chat-message";
import type { NextStepActionHandler } from "@/components/chat/segments/next-steps-action-group";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";

/** What the timeline hands every row. */
export interface ChatTimelineRowSharedState {
  readonly taskTitle: string;
  readonly backgroundToolBlockIds: ReadonlySet<string>;
  readonly canActOnRow?: ((id: string) => boolean) | undefined;
  readonly getMessageActions: (
    message: ChatMessageModel,
  ) => ChatMessageActions | null;
  readonly nextStepActions: NextStepActionHandler | null;
  readonly onRowMount:
    | ((messageId: string, row: HTMLElement | null) => void)
    | undefined;
}

/**
 * The shared state, held where each row subscribes to its own share of it. A
 * send, an acknowledgement or a delivery update makes a new
 * `getMessageActions` for the whole transcript, and most rows' actions stay
 * what they were: a row re-renders only when what it draws changes.
 */
export interface ChatTimelineRowSharedStore {
  readonly get: () => ChatTimelineRowSharedState;
  readonly subscribe: (listener: () => void) => () => void;
}

/** What one row draws from the shared state. */
export interface ChatTimelineRowShare {
  readonly guardAction?: ((event: SyntheticEvent) => void) | undefined;
  readonly actions: ChatMessageActions | null;
  readonly backgroundToolBlockIds: ReadonlySet<string>;
  readonly nextStepActions: NextStepActionHandler | null;
  readonly onRowMount:
    | ((messageId: string, row: HTMLElement | null) => void)
    | undefined;
}

/**
 * The store for `state`, set to each new value in the layout phase of the
 * commit that made it, when subscribed rows hear of it and re-render, before
 * paint, only if their share changed. A row rendered in that commit read the
 * previous value: one already subscribed hears of the new one with the rest,
 * and one mounted in that commit is corrected by `useSyncExternalStore`'s
 * check after the commit, which a commit not run synchronously makes after
 * paint.
 */
export function useChatTimelineRowSharedStore(
  state: ChatTimelineRowSharedState,
): ChatTimelineRowSharedStore {
  const [store] = useState(() => {
    let current = state;
    const listeners = new Set<() => void>();
    return {
      get: () => current,
      set: (next: ChatTimelineRowSharedState) => {
        if (next === current) return;
        current = next;
        for (const listener of [...listeners]) listener();
      },
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
  });
  useLayoutEffect(() => {
    store.set(state);
  }, [store, state]);
  return store;
}

/**
 * A row's share, kept the same object while its data is the same. Its
 * handlers always call the latest ones the shared state gave, so a kept share
 * never runs a handler that closed over older state.
 */
interface KeptShare {
  readonly share: ChatTimelineRowShare;
  /** What the share was last read from; the same pair reads the same share. */
  readonly sources: {
    state: ChatTimelineRowSharedState;
    message: ChatMessageModel;
    actions: ChatMessageActions | null;
    nextStepActions: NextStepActionHandler | null;
  };
}

export function useChatTimelineRowShare(
  store: ChatTimelineRowSharedStore,
  message: ChatMessageModel,
): ChatTimelineRowShare {
  const kept = useRef<KeptShare | null>(null);
  const getSnapshot = useCallback(() => {
    const next = shareOf(store.get(), message, kept.current);
    kept.current = next;
    return next.share;
  }, [store, message]);
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}

function shareOf(
  state: ChatTimelineRowSharedState,
  message: ChatMessageModel,
  previous: KeptShare | null,
): KeptShare {
  if (
    previous !== null &&
    previous.sources.state === state &&
    previous.sources.message === message
  )
    return previous;
  const actions = state.getMessageActions(message);
  const { nextStepActions, backgroundToolBlockIds, onRowMount } = state;
  if (
    previous !== null &&
    previous.sources.state.canActOnRow === state.canActOnRow &&
    sameActions(previous.sources.actions, actions, message) &&
    sameData(previous.sources.nextStepActions, nextStepActions) &&
    sameSet(previous.share.backgroundToolBlockIds, backgroundToolBlockIds) &&
    previous.share.onRowMount === onRowMount
  ) {
    previous.sources.state = state;
    previous.sources.message = message;
    previous.sources.actions = actions;
    previous.sources.nextStepActions = nextStepActions;
    return previous;
  }
  const sources = { state, message, actions, nextStepActions };
  const allowed = () => sources.state.canActOnRow?.(sources.message.id) ?? true;
  // React dispatch reaches the owning row even from a portal. Suppress the
  // control's own response as well as its callback while proof is missing.
  function guardAction(event: SyntheticEvent) {
    if ("key" in event && event.key !== "Enter" && event.key !== " ") return;
    if (allowed()) return;
    event.preventDefault();
    event.stopPropagation();
  }
  return {
    sources,
    share: {
      guardAction: state.canActOnRow ? guardAction : undefined,
      actions: callingLatest(actions, () => sources.actions, allowed),
      nextStepActions: callingLatest(
        nextStepActions,
        () => sources.nextStepActions,
        allowed,
      ),
      backgroundToolBlockIds:
        previous !== null &&
        sameSet(previous.share.backgroundToolBlockIds, backgroundToolBlockIds)
          ? previous.share.backgroundToolBlockIds
          : backgroundToolBlockIds,
      onRowMount,
    },
  };
}

/**
 * Actions are the same when their data is: their handlers are called through
 * the latest actions anyway. An interview card asks the retry action during
 * render whether a retry is pending, an answer that is not data, so a row
 * showing an interview takes every new value while it has a retry action. The
 * action rides every assistant row; only an interview segment reads it.
 */
function sameActions(
  a: ChatMessageActions | null,
  b: ChatMessageActions | null,
  message: ChatMessageModel,
): boolean {
  if (a === b) return true;
  if (showsInterview(message) && (hasRetry(a) || hasRetry(b))) return false;
  return sameData(a, b);
}

function showsInterview(message: ChatMessageModel): boolean {
  return message.segments.some((segment) => segment.kind === "interview");
}

function hasRetry(actions: ChatMessageActions | null): boolean {
  return (
    actions?.type === "assistant" &&
    actions.interviewDeliveryRetry !== null &&
    actions.interviewDeliveryRetry !== undefined
  );
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const item of a) if (!b.has(item)) return false;
  return true;
}

/** Equal plain data, any function counting as equal to any other. */
function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "function" && typeof b === "function") return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return (
      a.length === b.length &&
      a.every((item: unknown, index) => sameData(item, b[index]))
    );
  }
  if (!isPlainRecord(a) || !isPlainRecord(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.hasOwn(b, key) && sameData(a[key], b[key]));
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function containsFunction(value: unknown): boolean {
  if (typeof value === "function") return true;
  if (Array.isArray(value)) return value.some(containsFunction);
  if (!isPlainRecord(value)) return false;
  return Object.values(value).some(containsFunction);
}

/**
 * `value` with each function replaced by one calling the function at the
 * same place in `latest()`. Data, and every part holding no function, is
 * kept as it is, so a document or a list keeps its identity.
 */
function callingLatest<T>(
  value: T,
  latest: () => unknown,
  allowed: () => boolean,
): T {
  return rebuilt(value, latest, [], allowed) as T;
}

function rebuilt(
  value: unknown,
  latest: () => unknown,
  path: ReadonlyArray<string | number>,
  allowed: () => boolean,
): unknown {
  if (typeof value === "function") {
    return (...args: unknown[]): unknown => {
      // Pending is a render-time query. Every mutation, including next
      // steps and actions retained by a dialog, checks the current owner.
      const name = path.at(-1);
      if (name !== "isPending" && !allowed())
        return name === "onSend" ? false : undefined;
      const current = valueAt(latest(), path);
      return typeof current === "function"
        ? Reflect.apply(current, undefined, args)
        : undefined;
    };
  }
  if (!containsFunction(value)) return value;
  if (Array.isArray(value)) {
    return value.map((item: unknown, index) =>
      rebuilt(item, latest, [...path, index], allowed),
    );
  }
  if (!isPlainRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      rebuilt(item, latest, [...path, key], allowed),
    ]),
  );
}

function valueAt(
  value: unknown,
  path: ReadonlyArray<string | number>,
): unknown {
  let current = value;
  for (const step of path) {
    if (typeof current !== "object" || current === null) return undefined;
    current = Reflect.get(current, step);
  }
  return current;
}
