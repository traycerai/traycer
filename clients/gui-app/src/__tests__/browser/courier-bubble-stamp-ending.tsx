import { Fragment, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { CourierStampedBubble } from "@/components/courier/courier-bubble-stamp";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * One stamped bubble for each kind of ending `courier-bubble-stamp.css` names,
 * and for those just past its rules, under the app's real styles.
 * `data-case` names the ending; `browser-tests/courier-bubble-stamp-ending.spec.ts`
 * drives it.
 */

const TIME = { at: Date.UTC(2026, 0, 5, 10, 42), label: "10:42 AM" };

const LINE = "A line of text";

/** `ending` at `depth` under the bubble's body. */
function nested(depth: number, ending: ReactNode): ReactNode {
  if (depth === 1) return ending;
  return <div>{nested(depth - 1, ending)}</div>;
}

const CASES: ReadonlyArray<readonly [string, ReactNode]> = [
  ["paragraph", <p key="p">{LINE}</p>],
  ["heading 1", <h1 key="h">{LINE}</h1>],
  ["heading 3", <h3 key="h">{LINE}</h3>],
  ["heading 6", <h6 key="h">{LINE}</h6>],
  [
    "plain text",
    <div key="d" data-courier-stamp-text="">
      {LINE}
    </div>,
  ],
  [
    "paragraph before Show more",
    <Fragment key="show">
      <p>{LINE}</p>
      <button type="button" data-courier-stamp-skip="">
        Show more
      </button>
    </Fragment>,
  ],
  ["wrapped paragraph", nested(2, <p>{LINE}</p>)],
  [
    "quote",
    <blockquote key="q">
      <p>{LINE}</p>
    </blockquote>,
  ],
  [
    "quote ending on code",
    <blockquote key="q">
      <pre>code</pre>
    </blockquote>,
  ],
  [
    "quote ending on a list",
    <blockquote key="q">
      <ul>
        <li>{LINE}</li>
      </ul>
    </blockquote>,
  ],
  [
    "quote in a quote",
    <blockquote key="q">
      <blockquote>
        <p>{LINE}</p>
      </blockquote>
    </blockquote>,
  ],
  [
    "list item",
    <ul key="u">
      <li>{LINE}</li>
    </ul>,
  ],
  [
    "list item ending on a paragraph",
    <ul key="u">
      <li>
        <p>{LINE}</p>
      </li>
    </ul>,
  ],
  [
    "list item ending on code",
    <ul key="u">
      <li>
        {LINE}
        <pre>code</pre>
      </li>
    </ul>,
  ],
  [
    "list item ending on a quote",
    <ul key="u">
      <li>
        <blockquote>
          <p>{LINE}</p>
        </blockquote>
      </li>
    </ul>,
  ],
  [
    "nested list",
    <ul key="u">
      <li>
        {LINE}
        <ul>
          <li>{LINE}</li>
        </ul>
      </li>
    </ul>,
  ],
  ["code", <pre key="c">code</pre>],
  [
    "table",
    <table key="t">
      <tbody>
        <tr>
          <td>cell</td>
        </tr>
      </tbody>
    </table>,
  ],
  ["image", <img key="i" alt="" src="data:," />],
  ["paragraph 9 deep", nested(9, <p>{LINE}</p>)],
  ["paragraph 10 deep", nested(10, <p>{LINE}</p>)],
  [
    "list item 9 deep",
    nested(
      8,
      <ul>
        <li>{LINE}</li>
      </ul>,
    ),
  ],
  [
    "list item 10 deep",
    nested(
      9,
      <ul>
        <li>{LINE}</li>
      </ul>,
    ),
  ],
  ["quote 9 deep", nested(9, <blockquote>{LINE}</blockquote>)],
  ["quote 10 deep", nested(10, <blockquote>{LINE}</blockquote>)],
];

export function Page(): ReactNode {
  return CASES.map(([name, ending]) => (
    <div key={name} data-case={name} className="w-full max-w-md p-2">
      <CourierStampedBubble side="bot" time={TIME} faded={false} waiting={null}>
        {ending}
      </CourierStampedBubble>
    </div>
  ));
}

const container = document.getElementById("root");
if (container === null) throw new Error("no #root");
createRoot(container).render(<Page />);
