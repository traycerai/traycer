/**
 * The JSX runtime of the reference app's own files in this app. Metro gives it
 * to `clients/gui-app/src` only: a page's plain tags become native views, and
 * everything else is React's own.
 */
import { Fragment as ReactFragment, useContext, type ReactNode } from "react";
import * as runtime from "react/jsx-runtime";
import { InTextContext, RowContext } from "./context";
import { Content } from "./content";
import { elementFor } from "./elements";

/** A fragment's words need a text view where the box around it cannot see them. */
function NativeFragment({ children }: { children?: ReactNode }) {
  const inText = useContext(InTextContext);
  const inRow = useContext(RowContext);
  if (inText) return <>{children}</>;
  return (
    <Content row={inRow} textual={false} lines={undefined} divided={false}>
      {children}
    </Content>
  );
}
NativeFragment.fragment = true;

const isWords = (node: unknown): node is string | number =>
  typeof node === "string" || typeof node === "number";

/** `drawn`, with any bare words in it given a text view. */
function worded(drawn: unknown): unknown {
  if (Array.isArray(drawn))
    return drawn.some(isWords)
      ? runtime.jsxs(NativeFragment, { children: drawn })
      : drawn;
  return isWords(drawn)
    ? runtime.jsx(NativeFragment, { children: drawn })
    : drawn;
}

const wrapped = new WeakMap<object, unknown>();

/** A component may answer with bare words, which a native view cannot hold. */
function wordsSafe(type: unknown): unknown {
  if (typeof type !== "function" || "tag" in type || "fragment" in type)
    return type;
  if ("native" in type || type.prototype?.isReactComponent !== undefined)
    return type;
  const held = wrapped.get(type);
  if (held !== undefined) return held;
  const Safe = (props: object): unknown =>
    worded(Reflect.apply(type, undefined, [props]));
  const safe = Object.assign(Safe, { displayName: type.name, native: type });
  wrapped.set(type, safe);
  return safe;
}

function typeFor(type: unknown): unknown {
  if (typeof type === "string") return elementFor(type);
  if (type === ReactFragment) return NativeFragment;
  return wordsSafe(type);
}

/** A context or a boundary draws no box, so words in it reach the one above. */
const CONTEXT = Symbol.for("react.context");
const FRAGMENT: unknown = ReactFragment;
const isClear = (type: unknown): boolean =>
  (typeof type === "symbol" && type !== FRAGMENT) ||
  (typeof type === "object" &&
    type !== null &&
    "$$typeof" in type &&
    type.$$typeof === CONTEXT);

function propsFor(type: unknown, props: unknown): unknown {
  if (!isClear(type) || typeof props !== "object" || props === null)
    return props;
  if (!("children" in props)) return props;
  const safe = worded(props.children);
  return safe === props.children ? props : { ...props, children: safe };
}

type Make = (type: never, props: never, key: never) => unknown;

const through = (make: Make) => (type: unknown, props: unknown, key: unknown) =>
  Reflect.apply(make, undefined, [typeFor(type), propsFor(type, props), key]);

export const jsx = through(runtime.jsx);
export const jsxs = through(runtime.jsxs);
/** `many` says the children were written out, so they need no keys. */
export const jsxDEV = (
  type: unknown,
  props: unknown,
  key: unknown,
  many: boolean,
): unknown => (many ? jsxs : jsx)(type, props, key);
export const Fragment = ReactFragment;
