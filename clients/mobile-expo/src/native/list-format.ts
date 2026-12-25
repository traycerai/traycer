/**
 * The part of `Intl.ListFormat` the shared `@/…` modules use, for an engine
 * that has none. Every one of them writes English.
 */
export class EnglishListFormat {
  private readonly word: "and" | "or";
  private readonly comma: string;

  constructor(
    locale: string | readonly string[] | undefined,
    options: { readonly type?: string } | undefined,
  ) {
    this.word = options?.type === "disjunction" ? "or" : "and";
    // American English writes a comma before the last item, British does not.
    this.comma = String(locale) === "en-GB" ? "" : ",";
  }

  format(items: Iterable<string>): string {
    const list = [...items];
    const last = list.pop();
    if (last === undefined) return "";
    if (list.length === 0) return last;
    if (list.length === 1) return `${list[0]} ${this.word} ${last}`;
    return `${list.join(", ")}${this.comma} ${this.word} ${last}`;
  }
}
