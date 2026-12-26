import { describe, expect, it } from "vitest";
import { interleaveCommGraphFeeds } from "@/lib/comm-graph/comm-graph-events";

interface Row {
  readonly name: string;
  readonly at: number;
}

function row(name: string, at: number): Row {
  return { name, at };
}

function interleaved(
  feeds: ReadonlyArray<ReadonlyArray<Row>>,
): ReadonlyArray<string> {
  return interleaveCommGraphFeeds(feeds, (item) => item.at).map(
    (item) => item.name,
  );
}

describe("interleaveCommGraphFeeds", () => {
  it("puts feeds together by time, keeping each feed's own order", () => {
    const first = [row("a1", 10), row("a2", 50), row("a3", 20)];
    const second = [row("b1", 30), row("b2", 5), row("b3", 60)];

    expect(interleaved([first, second])).toEqual([
      "a1",
      "b1",
      "b2",
      "a2",
      "a3",
      "b3",
    ]);
  });

  it("gives a tie to the first feed", () => {
    expect(interleaved([[row("a1", 10)], [row("b1", 10)]])).toEqual([
      "a1",
      "b1",
    ]);
  });

  it("puts three feeds in by time", () => {
    expect(
      interleaved([[row("a", 30)], [row("b", 10)], [row("c", 20)]]),
    ).toEqual(["b", "c", "a"]);
  });

  it("leaves out empty feeds, and hands a single feed back as it is", () => {
    const feed = [row("a1", 20), row("a2", 10)];

    expect(interleaved([])).toEqual([]);
    expect(interleaveCommGraphFeeds([[], feed, []], (item) => item.at)).toBe(
      feed,
    );
  });
});
