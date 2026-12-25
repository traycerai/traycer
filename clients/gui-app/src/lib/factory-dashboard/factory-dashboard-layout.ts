/**
 * A widget's share of the row, by its four-column span. The row folds on the
 * dashboard's own width: on a phone a quarter becomes a half and a half the
 * whole row. A row that is not full stretches to fill it.
 */
const SPAN_CLASSES: Readonly<Record<1 | 2 | 4, string>> = {
  1: "basis-[calc(50%-0.75rem)] @min-[40rem]:basis-[calc(25%-0.75rem)]",
  2: "basis-full @min-[40rem]:basis-[calc(50%-0.75rem)]",
  4: "basis-full",
};

export function factoryWidgetSpanClass(span: 1 | 2 | 4): string {
  return SPAN_CLASSES[span];
}
