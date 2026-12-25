import {
  useCallback,
  useImperativeHandle,
  useMemo,
  useRef,
  type Ref,
} from "react";
import type {
  HostInstance,
  LayoutChangeEvent,
  TextInputInstance,
} from "react-native";

const nothing = (): null => null;
const sizeListeners = new WeakMap<ElementHandle, Set<() => void>>();

/** Calls `listener` whenever the element's size changes, until stopped. */
export function resized(
  element: ElementHandle,
  listener: () => void,
): () => void {
  const listeners = sizeListeners.get(element) ?? new Set();
  sizeListeners.set(element, listeners.add(listener));
  return () => {
    listeners.delete(listener);
  };
}

/**
 * What a page's `ref` holds here. A page moves focus and measures through it;
 * the system does both itself, so a handle only passes on what a field can do.
 */
export class ElementHandle {
  readonly isConnected = true;
  readonly parentElement = null;
  readonly children: readonly never[] = [];
  readonly dataset: Record<string, string | undefined> = {};
  readonly style: Record<string, string> = {};
  scrollTop = 0;
  clientWidth = 0;
  clientHeight = 0;
  /** Keeps the element's size as the system lays it out. */
  readonly onLayout = ({ nativeEvent }: LayoutChangeEvent): void => {
    const { width, height } = nativeEvent.layout;
    if (width === this.clientWidth && height === this.clientHeight) return;
    this.clientWidth = width;
    this.clientHeight = height;
    for (const listener of sizeListeners.get(this) ?? []) listener();
  };
  constructor(
    private readonly node: {
      readonly current: HostInstance | TextInputInstance | null;
    },
    private readonly press: () => void,
    private readonly text: () => string,
  ) {}
  get value(): string {
    return this.text();
  }
  focus(): void {
    const { current } = this.node;
    if (current !== null && "isFocused" in current) current.focus();
  }
  blur(): void {
    const { current } = this.node;
    if (current !== null && "isFocused" in current) current.blur();
  }
  click(): void {
    this.press();
  }
  select(): void {
    this.focus();
  }
  setSelectionRange(): void {}
  scrollIntoView(): void {}
  scrollTo(): void {}
  contains(): boolean {
    return false;
  }
  matches(): boolean {
    return false;
  }
  hasAttribute(): boolean {
    return false;
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  closest = nothing;
  querySelector = nothing;
  getAttribute = nothing;
  querySelectorAll(): readonly never[] {
    return [];
  }
  get offsetWidth(): number {
    return this.clientWidth;
  }
  get offsetHeight(): number {
    return this.clientHeight;
  }
  get scrollWidth(): number {
    return this.clientWidth;
  }
  get scrollHeight(): number {
    return this.clientHeight;
  }
  getBoundingClientRect() {
    const { clientWidth: width, clientHeight: height } = this;
    return {
      top: 0,
      left: 0,
      x: 0,
      y: 0,
      right: width,
      bottom: height,
      width,
      height,
    };
  }
}

/** Fills the page's `ref` for as long as the element is drawn. */
export function useHandle(
  ref: Ref<ElementHandle> | undefined,
  press: (() => void) | undefined,
  text: string,
) {
  const node = useRef<HostInstance | TextInputInstance | null>(null);
  const latest = useRef({ press, text });
  latest.current = { press, text };
  const handle = useMemo(
    () =>
      new ElementHandle(
        node,
        () => latest.current.press?.(),
        () => latest.current.text,
      ),
    [],
  );
  useImperativeHandle(ref, () => handle, [handle]);
  const attach = useCallback(
    (view: HostInstance | TextInputInstance | null) => {
      node.current = view;
    },
    [],
  );
  return { attach, handle };
}

/** An event as a page's handlers read one. */
export interface PageEvent {
  readonly key: string;
  readonly target: { readonly value: string; readonly checked: boolean };
  readonly currentTarget: ElementHandle & { readonly value: string };
  defaultPrevented: boolean;
  preventDefault(): void;
  stopPropagation(): void;
  readonly nativeEvent: { readonly isComposing: boolean };
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly detail: number;
}

export function pageEvent(
  handle: ElementHandle,
  value: string,
  key: string,
): PageEvent {
  const currentTarget = Object.create(handle, { value: { value } });
  return {
    key,
    target: currentTarget,
    currentTarget,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {},
    nativeEvent: { isComposing: false },
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    detail: 1,
  };
}
