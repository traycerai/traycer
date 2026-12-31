import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  type RowSaved,
  useRowSwitches,
} from "@/components/settings/environment/use-row-switches";

const ROW = "claude:work";

interface Sent {
  readonly enabled: boolean;
  /** What the run's save before it left. */
  readonly left: number | null;
  readonly answer: PromiseWithResolvers<number | null>;
}

interface OpenedRow {
  readonly sent: Sent[];
  readonly rereads: PromiseWithResolvers<number>[];
  readonly draw: (list: { signIn: string; listAt: number }) => void;
  readonly press: (enabled: boolean) => void;
  /** What the row shows, what its run saved last, and whether it is at work. */
  readonly row: () => {
    readonly shown: boolean | null;
    readonly saved: RowSaved<number> | null;
    readonly saving: boolean;
  };
}

/**
 * One row of a list. A save leaves a number, or null when it is refused. A
 * re-read answers how new the list must be, and `listAt` is how new it is.
 */
function openRow(): OpenedRow {
  const sent: Sent[] = [];
  const rereads: PromiseWithResolvers<number>[] = [];
  const hook = renderHook(
    ({ signIn, listAt }) =>
      useRowSwitches<number, number>(signIn, (mark) => listAt >= mark),
    { initialProps: { signIn: "ada", listAt: 0 } },
  );
  return {
    sent,
    rereads,
    draw: hook.rerender,
    press: (enabled: boolean) =>
      act(() =>
        hook.result.current.press(ROW, {
          enabled,
          send: (left) => {
            const answer = Promise.withResolvers<number | null>();
            sent.push({ enabled, left, answer });
            return answer.promise;
          },
          reread: () => {
            const read = Promise.withResolvers<number>();
            rereads.push(read);
            return read.promise;
          },
        }),
      ),
    row: () => ({
      shown: hook.result.current.shown(ROW),
      saved: hook.result.current.saved(ROW),
      saving: hook.result.current.saving(ROW),
    }),
  };
}

/** Answers the row's save number `index`, and waits for the re-read after it. */
async function answerToReread(
  { sent, rereads }: OpenedRow,
  index: number,
  left: number | null,
): Promise<void> {
  const before = rereads.length;
  sent[index].answer.resolve(left);
  await waitFor(() => expect(rereads).toHaveLength(before + 1));
}

describe("a press before the save is answered", () => {
  it("goes out alone after the answer, over what that save left", async () => {
    const page = openRow();
    page.press(false);
    page.press(true);
    page.press(false);
    page.press(true);
    expect(page.row()).toEqual({ shown: true, saved: null, saving: true });

    page.sent[0].answer.resolve(5);
    await waitFor(() => expect(page.sent).toHaveLength(2));
    await answerToReread(page, 1, 6);

    expect(page.sent).toMatchObject([
      { enabled: false, left: null },
      { enabled: true, left: 5 },
    ]);
  });

  it("is not sent when it asks for what was just saved", async () => {
    const page = openRow();
    page.press(false);
    page.press(true);
    page.press(false);

    await answerToReread(page, 0, 5);

    expect(page.sent).toHaveLength(1);
    expect(page.row()).toMatchObject({ shown: false, saving: true });
  });

  it("is dropped when that save is refused, unlike one made after the answer", async () => {
    const page = openRow();
    page.press(false);
    page.press(true);
    await answerToReread(page, 0, null);
    expect(page.sent).toHaveLength(1);
    await waitFor(() => expect(page.row().shown).toBeNull());

    page.press(false);
    page.rereads[0].resolve(1);

    await waitFor(() => expect(page.sent).toHaveLength(2));
    expect(page.sent[1]).toMatchObject({ enabled: false, left: null });
  });
});

describe("a press during the re-read", () => {
  it("shows at once and goes out once that read has ended", async () => {
    const page = openRow();
    page.press(false);
    await answerToReread(page, 0, 5);

    page.press(true);
    expect(page.row()).toMatchObject({ shown: true, saving: true });
    expect(page.sent).toHaveLength(1);
    page.rereads[0].resolve(1);
    await waitFor(() => expect(page.sent).toHaveLength(2));

    expect(page.sent[1]).toMatchObject({ enabled: true, left: 5 });
    expect(page.row()).toMatchObject({ shown: true, saving: true });
    await answerToReread(page, 1, 6);
    page.rereads[1].resolve(2);
    await waitFor(() => expect(page.row().saving).toBe(false));
    expect(page.row().saved).toEqual({ enabled: true, left: 6 });
  });

  it("goes out though it asks for the last save's value, which another person may have changed", async () => {
    const page = openRow();
    page.press(false);
    await answerToReread(page, 0, 5);
    page.press(true);
    page.press(false);
    page.rereads[0].resolve(1);

    await waitFor(() => expect(page.sent).toHaveLength(2));
    expect(page.sent[1]).toMatchObject({ enabled: false, left: 5 });
  });

  it("leaves the row on the accepted value when it is refused", async () => {
    const page = openRow();
    page.press(false);
    await answerToReread(page, 0, 5);
    page.press(true);
    page.rereads[0].resolve(1);
    await waitFor(() => expect(page.sent).toHaveLength(2));

    await answerToReread(page, 1, null);

    await waitFor(() => expect(page.row().shown).toBe(false));
    page.rereads[1].resolve(2);
    await waitFor(() => expect(page.row().saving).toBe(false));
    expect(page.row()).toMatchObject({ shown: false });
  });
});

describe("the end of a run", () => {
  it("rests on the last save when the re-read brought no newer list", async () => {
    const page = openRow();
    page.press(false);
    await answerToReread(page, 0, 5);
    page.rereads[0].resolve(1);
    await waitFor(() =>
      expect(page.row()).toEqual({
        shown: false,
        saved: { enabled: false, left: 5 },
        saving: false,
      }),
    );

    page.press(true);

    expect(page.sent[1]).toMatchObject({ enabled: true, left: 5 });
    expect(page.row().saving).toBe(true);
  });

  it("comes with the newer list, and the next press starts from nothing", async () => {
    const page = openRow();
    page.press(false);
    await answerToReread(page, 0, 5);
    page.rereads[0].resolve(1);
    await waitFor(() => expect(page.row().saving).toBe(false));

    page.draw({ signIn: "ada", listAt: 1 });

    expect(page.row()).toEqual({ shown: null, saved: null, saving: false });
    page.press(true);
    expect(page.sent[1]).toMatchObject({ enabled: true, left: null });
  });
});

it("keeps one person's run from the next one to sign in", async () => {
  const page = openRow();
  page.press(false);

  page.draw({ signIn: "grace", listAt: 0 });
  expect(page.row()).toEqual({ shown: null, saved: null, saving: false });
  page.press(false);
  expect(page.sent).toMatchObject([
    { enabled: false, left: null },
    { enabled: false, left: null },
  ]);

  // Ada's save and re-read end while Grace's save is still out.
  await answerToReread(page, 0, 5);
  await act(async () => {
    page.rereads[0].resolve(0);
    await page.rereads[0].promise;
  });
  expect(page.row()).toEqual({ shown: false, saved: null, saving: true });
  page.press(true);
  expect(page.sent).toHaveLength(2);
  page.sent[1].answer.resolve(9);
  await waitFor(() => expect(page.sent).toHaveLength(3));
  expect(page.sent[2]).toMatchObject({ enabled: true, left: 9 });
});
