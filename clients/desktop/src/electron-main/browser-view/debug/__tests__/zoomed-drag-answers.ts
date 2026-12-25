/** The root element of the page asked about, which ends every judgement. */
export const PAGE_ROOT_NODE_ID = 9000;

/**
 * What the script that judges a drag returned, written out as Chromium does
 * under deep serialization. `nodeOf` tells what it says of an element.
 */
export function judgementAnswer(
  returned: readonly unknown[],
  nodeOf: (element: object) => object,
) {
  return {
    result: {
      type: "object",
      deepSerializedValue: {
        type: "array",
        value: returned.map((item) => {
          if (item === null) return { type: "null" };
          return typeof item === "object"
            ? { type: "node", value: nodeOf(item) }
            : { type: typeof item, value: item };
        }),
      },
    },
  };
}

/** The judgement of a page with nothing on the way that could hide a box. */
export function plainJudgement(verdict: "page" | "top" | "outer") {
  return judgementAnswer([verdict, false, null, {}], () => ({
    backendNodeId: PAGE_ROOT_NODE_ID,
    shadowRoot: null,
  }));
}
