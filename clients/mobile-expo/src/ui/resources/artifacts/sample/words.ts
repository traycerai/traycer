import type { Slide } from "./office";
import type { PdfPage } from "./media";

const many = (count: number, line: (index: number) => string): string =>
  Array.from({ length: count }, (_, index) => line(index + 1)).join("\n");

export const PLAN_BEFORE = `# Checkout plan

Use the address typed at checkout.

## Steps

1. Ask for the address.
2. Ask for the card.
3. Show the total.
`;

/** The passage \`QUOTED\` stands in it once, for the sample's comment. */
export const PLAN = `# Checkout plan

Use a saved address when there is one, so a returning customer pays in **two taps**. The details are in [Small screen checks](small-screen-checks/index.md), and the style guide is on [the web](https://example.com/style).

## What changes

- The address book opens *before* the form.
- The total stays in view:
  - above the keyboard
  - also with a discount
- ~~A separate page for the discount code.~~

> Ask before replacing an address the person typed.

## Steps

- [x] Read the address book
- [ ] Show the saved address first
- [ ] Let the person change it
- [ ] Keep the payment button above the keyboard

## Cases

| Case | What shows | Who checks |
| --- | --- | --- |
| One address | It is picked | Sam |
| Several addresses | The one used last, and a list of the others | Alex |
| No address | An empty form | Sam |
| An address in another country | A notice about the delivery time and the cost | Alex |

## How an address is picked

\`\`\`mermaid
flowchart TD
  A[Open checkout] --> B{Saved address?}
  B -- Yes --> C[Pick the last one]
  B -- No --> D[Show the form]
  C --> E[Pay]
  D --> E
\`\`\`

## The code

\`\`\`ts
export function pickAddress(book: readonly Address[]): Address | null {
  const used = book.filter((address) => address.usedAt !== null);
  return used.toSorted((a, b) => b.usedAt - a.usedAt).at(0) ?? book.at(0) ?? null;
}
\`\`\`

Call \`pickAddress\` once, when the page opens.

## The form

\`\`\`wireframe
<div style="padding:16px;font-family:system-ui">
  <h3 style="margin:0 0 12px">Delivery</h3>
  <label>Name<br><input style="width:100%" value="Alex Example"></label>
  <label>Address<br><input style="width:100%" value="1 Sample Street, Apartment 12"></label>
  <button style="margin-top:12px;width:100%;padding:12px">Pay 24.00</button>
</div>
\`\`\`

## Small screens

The picture below is the page on a small phone. Tap it to see it whole.

## Texts

${many(6, (index) => `### Text ${index}\n\nThis paragraph is long enough to wrap onto several lines on a phone, so that the document scrolls and the Contents menu has somewhere to go. It ends here.`).replace(/\n###/g, "\n\n###")}

## Questions

1. What happens when the saved address is out of the delivery area?
2. Do we keep the discount after a change of address?

---

The end.
`;

export const QUOTED = "saved address first";
/** The picture goes below this paragraph. */
export const ABOVE_PICTURE = "The picture below";

export const CHECKS = `# Small screen checks

## Payment

- [x] Open the keyboard
- [ ] The total still fits
- [ ] The payment button stays above the keyboard

Back to [the plan](../index.md).
`;

export const STORY = `# Pay with a saved card

As a returning customer I want to pay with the card I used last, so that I don’t type its number again.
`;

export const REVIEW = `# Review of the address form

The form reads well at the largest text size. Two labels wrap onto a second line.
`;

export const REMOVED = `# Old checkout notes

These notes were replaced by the checkout plan.

- Ask for the address on its own page.
- Ask for the card on the next one.
`;

export const LEDGER_BEFORE = `export const total = 24;
`;
export const LEDGER = `interface Line {
  readonly name: string;
  readonly cents: number;
}

const lines: readonly Line[] = [
${many(40, (index) => `  { name: "Item ${index}", cents: ${index * 25} },`)}
];

/** What the order costs, with ${"`"}discount${"`"} as a share of the whole. */
export function total(discount: number): number {
  const sum = lines.reduce((all, { cents }) => all + cents, 0);
  return Math.round(sum * (1 - discount));
}
`;

const reportPages = [
  ["Summary", "Payment took 41 seconds on average, 12 less than in spring."],
  ["Method", "Twelve people paid for the same order on their own phone."],
  ["Addresses", "Nine people had a saved address, and eight of them used it."],
  ["Keyboard", "The keyboard covered the payment button on four phones."],
  ["Discounts", "Nobody saw that the discount code was applied twice."],
  ["Errors", "Three people typed a card number that had expired."],
  ["Texts", "The word Continue was read as the end of the order."],
  ["Next steps", "Test the order with a saved address on a small phone."],
] as const;

export const REPORT: readonly PdfPage[] = reportPages.map(([title, first]) => ({
  title,
  lines: [
    first,
    "",
    ...Array.from(
      { length: 18 },
      (_, index) =>
        `${index + 1}. A line about ${title.toLowerCase()} that Find can search for.`,
    ),
  ],
}));

export const LETTER: readonly string[] = [
  "# Release notes",
  "Checkout now starts with the saved address.",
  "The payment button stays above the keyboard.",
  "The total includes the discount before the order is sent.",
];

export const DECK: readonly Slide[] = [
  { title: "Checkout in two taps", lines: ["What changes this month"] },
  {
    title: "Where people stop",
    lines: ["The address form", "The keyboard over the button"],
  },
  {
    title: "The saved address",
    lines: ["Picked when there is one", "One tap to change it"],
  },
  { title: "The total", lines: ["Always in view", "Discount included"] },
  { title: "What we measured", lines: ["41 seconds, 12 less than in spring"] },
  { title: "Next", lines: ["A small phone", "A slow connection"] },
];
