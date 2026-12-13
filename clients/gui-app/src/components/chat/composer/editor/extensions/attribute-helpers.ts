import type { Attribute } from "@tiptap/core";

function htmlDataAttributeValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return String(value);
  }
  return null;
}

export function dataAttributeMap(
  names: ReadonlyArray<string>,
): Record<string, Attribute> {
  return Object.fromEntries(
    names.map((name) => [
      name,
      {
        default: null,
        parseHTML: (element: HTMLElement) =>
          element.getAttribute(`data-${name}`),
        renderHTML: (attributes: Record<string, unknown>) => {
          const value = htmlDataAttributeValue(attributes[name]);
          if (value === null) return {};
          return { [`data-${name}`]: value };
        },
      },
    ]),
  );
}
