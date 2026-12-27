import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserFieldReaderSample } from "@traycer/protocol/host/browser/field-reader";
import { FIELD_SAMPLE } from "../../manager/__tests__/input-event-fixtures";
import { FieldReports } from "../field-reports";
import { caretAfterKeys } from "../typed-word";

/** A report of a field that holds `text`, with the caret behind it. */
function report(sampleSeq: number, text: string): BrowserFieldReaderSample {
  return {
    ...FIELD_SAMPLE,
    sampleSeq,
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  };
}

/** Only the page knows where the typing leaves the caret. */
const unknown = (): null => null;

/** What a caller of `onceTyped` has been given so far. */
function waitingFor(reports: FieldReports) {
  const answers: Array<BrowserFieldReaderSample | null> = [];
  void reports.onceTyped().then((answer) => {
    answers.push(answer);
  });
  return answers;
}

/** Lets the clock reach `ms`, then runs the turn the wait takes after it. */
async function passAndTurn(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await vi.advanceTimersToNextTimerAsync();
}

describe("FieldReports", () => {
  let reports: FieldReports;

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setImmediate"],
    });
    reports = new FieldReports();
    reports.reported(report(1, ""));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits past a report that does not show the typed text, and answers at the one that does", async () => {
    reports.typing("ab", unknown);
    const answers = waitingFor(reports);

    reports.reported(report(2, "a"));
    await vi.advanceTimersByTimeAsync(0);
    expect(answers).toEqual([]);
    reports.reported(report(3, "ab"));
    await vi.advanceTimersByTimeAsync(0);

    expect(answers).toEqual([report(3, "ab")]);
  });

  it("gives what the page made of the typing once 100 ms have passed", async () => {
    reports.typing("ab", unknown);
    const answers = waitingFor(reports);
    reports.reported(report(2, "AB"));

    await vi.advanceTimersByTimeAsync(99);
    expect(answers).toEqual([]);
    await passAndTurn(1);

    expect(answers).toEqual([report(2, "AB")]);
  });

  it("gives nothing when no change came in 100 ms, and does not wait for the same typing again", async () => {
    reports.typing("ab", unknown);
    const first = waitingFor(reports);
    await passAndTurn(100);
    expect(first).toEqual([null]);

    const second = waitingFor(reports);
    await vi.advanceTimersByTimeAsync(0);

    expect(second).toEqual([report(1, "")]);
  });

  it.each([
    { what: "its own report before it", known: true },
    { what: "no report before it", known: false },
  ])(
    "waits past the page selecting what a deletion takes away, with $what",
    async ({ known }) => {
      if (!known) reports.clear();
      else reports.reported(report(2, "ab"));
      reports.typing("", unknown);
      const selected = { ...report(3, "ab"), selectionStart: 1 };
      reports.reported(selected);
      const answers = waitingFor(reports);

      await vi.advanceTimersByTimeAsync(0);
      expect(answers).toEqual([]);
      reports.reported(report(4, "a"));
      await vi.advanceTimersByTimeAsync(0);

      expect(answers).toEqual([report(4, "a")]);
    },
  );

  it.each([
    {
      what: "two deletions",
      from: "kani",
      text: "",
      caret: 2,
      halfway: ["kan"],
      whole: "ka",
    },
    {
      what: "a text put in the place of one that ends alike",
      from: "bxy",
      text: "x",
      caret: 1,
      halfway: ["bx", "b", ""],
      whole: "x",
    },
    {
      what: "a letter typed twice behind its like",
      from: "a",
      text: "aa",
      caret: 3,
      halfway: ["aa"],
      whole: "aaa",
    },
    {
      what: "a text typed over its like",
      from: "bx",
      text: "bx",
      caret: 2,
      halfway: ["b", "", "b"],
      whole: "bx",
    },
  ])(
    "waits past the page's reports halfway through $what",
    async ({ from, text, caret, halfway, whole }) => {
      reports.reported(report(2, from));
      reports.typing(text, () => caret);
      const answers = waitingFor(reports);

      for (const [index, half] of halfway.entries()) {
        reports.reported(report(3 + index, half));
        await vi.advanceTimersByTimeAsync(0);
        expect(answers).toEqual([]);
      }
      reports.reported(report(9, whole));
      await vi.advanceTimersByTimeAsync(0);

      expect(answers).toEqual([report(9, whole)]);
    },
  );

  it("takes a letter that the page completes to the word it showed before", async () => {
    const google = (sampleSeq: number, selectionStart: number) => ({
      ...report(sampleSeq, "google"),
      selectionStart,
    });
    reports.reported(google(2, 1));
    reports.typing("o", ({ selectionStart }) => selectionStart + 1);
    const answers = waitingFor(reports);

    reports.reported(google(3, 2));
    await vi.advanceTimersByTimeAsync(0);

    expect(answers).toEqual([google(3, 2)]);
  });

  it("gives nothing when 100 ms brought only the selection of what a text replaces", async () => {
    reports.reported(report(2, "teh"));
    reports.typing("the", () => 3);
    const answers = waitingFor(reports);
    reports.reported({ ...report(3, "teh"), selectionStart: 0 });

    await passAndTurn(100);

    expect(answers).toEqual([null]);
  });

  it("counts on from typing that the page has not shown yet", async () => {
    reports.reported(report(2, "teh"));
    reports.typing("x", ({ selectionEnd }) => selectionEnd + 1);
    reports.typing("", ({ selectionEnd }) => selectionEnd - 1);
    const answers = waitingFor(reports);

    reports.reported(report(3, "tehx"));
    await vi.advanceTimersByTimeAsync(0);
    expect(answers).toEqual([]);
    reports.reported(report(4, "teh"));
    await vi.advanceTimersByTimeAsync(0);

    expect(answers).toEqual([report(4, "teh")]);
  });

  it("goes by the text alone behind typing whose wait ran out, until a report shows it", async () => {
    reports.typing("ab", () => 2);
    const late = waitingFor(reports);
    await passAndTurn(100);
    expect(late).toEqual([null]);
    const caretAfter = vi.fn(() => 9);
    reports.typing("c", caretAfter);
    const answers = waitingFor(reports);

    reports.reported(report(2, "ab"));
    await vi.advanceTimersByTimeAsync(0);
    expect(answers).toEqual([]);
    reports.reported(report(3, "abc"));
    await vi.advanceTimersByTimeAsync(0);
    expect(answers).toEqual([report(3, "abc")]);
    expect(caretAfter).not.toHaveBeenCalled();

    reports.typing("d", caretAfter);
    expect(caretAfter).toHaveBeenCalledExactlyOnceWith(report(3, "abc"));
  });

  it("knows the caret again once a late report shows the typing", async () => {
    reports.typing("ab", () => 2);
    const late = waitingFor(reports);
    await passAndTurn(100);
    expect(late).toEqual([null]);
    reports.reported(report(2, "ab"));
    const caretAfter = vi.fn(() => 3);

    reports.typing("c", caretAfter);

    expect(caretAfter).toHaveBeenCalledExactlyOnceWith(report(2, "ab"));
  });

  it("goes by the text alone behind typing that only the page knows", async () => {
    const caretAfter = vi.fn(() => 2);
    reports.typing(null, unknown);
    reports.typing("bc", caretAfter);
    const answers = waitingFor(reports);

    reports.reported(report(2, "abc"));
    await vi.advanceTimersByTimeAsync(0);

    expect(answers).toEqual([report(2, "abc")]);
    expect(caretAfter).not.toHaveBeenCalled();
  });

  it("takes a selection as what a key did, which only the page knows", async () => {
    reports.reported(report(2, "ab"));
    reports.typing(null, unknown);
    const answers = waitingFor(reports);
    const selected = { ...report(3, "ab"), selectionStart: 1 };

    reports.reported(selected);
    await vi.advanceTimersByTimeAsync(0);

    expect(answers).toEqual([selected]);
  });

  it("gives nothing for a deletion when 100 ms brought only the page's selection of it", async () => {
    reports.reported(report(2, "ab"));
    reports.typing("", unknown);
    const answers = waitingFor(reports);
    reports.reported({ ...report(3, "ab"), selectionStart: 1 });

    await passAndTurn(100);

    expect(answers).toEqual([null]);
  });

  it("counts a space the editor holds as one that does not break", async () => {
    reports.typing("a ", unknown);
    const answers = waitingFor(reports);

    reports.reported(report(2, "a\u00a0"));
    await vi.advanceTimersByTimeAsync(0);

    expect(answers).toEqual([report(2, "a\u00a0")]);
  });

  it("wakes a waiting caller with nothing when it is cleared", async () => {
    reports.typing("ab", unknown);
    const answers = waitingFor(reports);

    reports.clear();
    await vi.advanceTimersByTimeAsync(0);

    expect(answers).toEqual([null]);
  });

  it.each([
    { what: "an older report of the same document", token: "document-1" },
    { what: "a lower number of another document", token: "document-2" },
  ])("takes $what only if the document is another", ({ token }) => {
    reports.reported(report(5, "new"));
    const older = { ...report(4, "old"), documentToken: token };

    reports.reported(older);

    expect(reports.now()).toEqual(
      token === "document-1" ? report(5, "new") : older,
    );
  });

  it("ends the wait at an answer of the page", async () => {
    reports.typing("ab", unknown);
    const answers = waitingFor(reports);

    reports.answered(report(2, "other"));
    await vi.advanceTimersByTimeAsync(0);

    expect(answers).toEqual([report(2, "other")]);
  });
});

describe("caretAfterKeys", () => {
  const back = [{ type: "rawKeyDown", key: "Backspace" }, { type: "keyUp" }];
  const letter = { type: "char", key: "a", text: "a" };

  it.each([
    { what: "two Backspaces", keys: [...back, ...back], end: 5, caret: 3 },
    {
      what: "a Backspace and a letter",
      keys: [...back, letter],
      end: 5,
      caret: 5,
    },
    { what: "a letter over a selection", keys: [letter], end: 8, caret: 6 },
    {
      what: "two Backspaces, the first over a selection",
      keys: [...back, ...back],
      end: 8,
      caret: 4,
    },
  ])("counts $what", ({ keys, end, caret }) => {
    expect(caretAfterKeys(keys, { selectionStart: 5, selectionEnd: end })).toBe(
      caret,
    );
  });
});
