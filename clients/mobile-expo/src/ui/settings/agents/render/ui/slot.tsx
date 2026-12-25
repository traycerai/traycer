import {
  Children,
  cloneElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";

type Props = Readonly<Record<string, unknown>>;

function propsOf(element: ReactElement): Props {
  return typeof element.props === "object" && element.props !== null
    ? { ...element.props }
    : {};
}

const callable = (value: unknown): value is (...args: unknown[]) => unknown =>
  typeof value === "function";

/** Both sets of props: handlers run the child's first, classes add up. */
export function mergeProps(outer: Props, inner: Props): Props {
  const merged: Record<string, unknown> = { ...outer };
  for (const [key, value] of Object.entries(inner)) {
    const other = outer[key];
    if (key === "className")
      merged[key] = [other, value].filter(Boolean).join(" ");
    else if (/^on[A-Z]/.test(key) && callable(value) && callable(other))
      merged[key] = (...args: unknown[]) => {
        value(...args);
        other(...args);
      };
    else if (value !== undefined) merged[key] = value;
  }
  return merged;
}

/** The single element inside `children`, or null. */
export function onlyElement(children: ReactNode): ReactElement | null {
  const elements = Children.toArray(children).filter(isValidElement);
  return elements.length === 1 ? (elements[0] ?? null) : null;
}

/** Gives `props` to the one element inside it, which draws itself. */
export function Slot({
  children,
  ...props
}: { readonly children?: ReactNode } & Props) {
  const child = onlyElement(children);
  return child === null
    ? children
    : cloneElement(child, mergeProps(props, propsOf(child)));
}
