import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InputAnswers } from "../input-answers";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

/**
 * Answers over documents the test answers one by one. There is one, which
 * answers its next document, unless `page.documents` says otherwise.
 */
function inputAnswers() {
  const rounds = new Array<PromiseWithResolvers<void>[]>();
  const page = { documents: [{ nextAwaited: false }] };
  const askDocuments = vi.fn(() => {
    const asked = page.documents.map((document) => ({
      document,
      reply: Promise.withResolvers<void>(),
    }));
    rounds.push(asked.map(({ reply }) => reply));
    return asked.map(({ document, reply }) => ({
      answered: reply.promise,
      nextAwaited: () => document.nextAwaited,
    }));
  });
  const roundAt = (index: number): PromiseWithResolvers<void>[] => {
    const round = rounds[index];
    if (round === undefined) throw new Error("that round was not asked");
    return round;
  };
  /** Every document answers the question asked `index` questions in. */
  const answerRound = (index: number): void => {
    for (const reply of roundAt(index)) reply.resolve();
  };
  /** Only the document at `position` answers that question. */
  const answerDocument = (index: number, position: number): void => {
    const reply = roundAt(index)[position];
    if (reply === undefined) throw new Error("that document was not asked");
    reply.resolve();
  };
  const answers = new InputAnswers({
    now: () => Date.now(),
    setTimer: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    askDocuments,
  });
  return { answers, answerRound, answerDocument, askDocuments, page };
}

/** A command sent now, unanswered so far. */
function sendThrough(answers: InputAnswers) {
  const command = Promise.withResolvers<unknown>();
  const delivered = answers.settled(command.promise);
  const settled = vi.fn();
  void delivered.then(settled, () => {});
  return { command, delivered, settled };
}

/** Sends one command through `answers` and answers it `ms` later. */
async function answerAfter(answers: InputAnswers, ms: number): Promise<void> {
  const { command, delivered } = sendThrough(answers);
  await vi.advanceTimersByTimeAsync(ms);
  command.resolve({});
  await delivered;
}

/** A command under way on a page that has answered before. */
async function commandSent() {
  const under = inputAnswers();
  await answerAfter(under.answers, 10);
  return { ...under, ...sendThrough(under.answers) };
}

describe("InputAnswers", () => {
  it("gives a command up 50 ms after the page's document went, asking no document", async () => {
    const { answers, askDocuments, settled } = await commandSent();
    answers.documentWent("page");

    await vi.advanceTimersByTimeAsync(49);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(settled).toHaveBeenCalledTimes(1);
    expect(askDocuments).not.toHaveBeenCalled();
  });

  it("gives a command up once every document answered three rounds, 50 ms apart, after an embedded one went", async () => {
    const { answers, answerRound, askDocuments, settled } = await commandSent();
    answers.documentWent("embedded");
    await vi.advanceTimersByTimeAsync(50);
    answerRound(0);

    await vi.advanceTimersByTimeAsync(49);
    expect(askDocuments).toHaveBeenCalledTimes(1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    answerRound(1);
    await vi.advanceTimersByTimeAsync(49);
    expect(askDocuments).toHaveBeenCalledTimes(2);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    answerRound(2);
    await vi.advanceTimersByTimeAsync(0);

    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("waits for a document that is busy in the third round, and gives the command up once it answered", async () => {
    const { answers, answerRound, settled } = await commandSent();
    answers.documentWent("embedded");
    await vi.advanceTimersByTimeAsync(50);
    answerRound(0);
    await vi.advanceTimersByTimeAsync(50);
    answerRound(1);
    await vi.advanceTimersByTimeAsync(50);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(settled).not.toHaveBeenCalled();
    answerRound(2);
    await vi.advanceTimersByTimeAsync(0);

    expect(settled).toHaveBeenCalledTimes(1);
  });

  it.each(["first", "second"] as const)(
    "waits on while a document is still busy in the %s round",
    async (busy) => {
      const { answers, answerRound, settled } = await commandSent();
      answers.documentWent("embedded");
      await vi.advanceTimersByTimeAsync(50);
      if (busy === "second") {
        answerRound(0);
        await vi.advanceTimersByTimeAsync(50);
      }

      await vi.advanceTimersByTimeAsync(10_000);

      expect(settled).not.toHaveBeenCalled();
    },
  );

  // In the second and third rounds the look is a zero timer, each run a
  // millisecond on.
  it("gives a command up after 1,000 ms of a question to a silent document that waits for its next, and 100 ms more", async () => {
    const { answers, askDocuments, page, settled } = await commandSent();
    page.documents = [{ nextAwaited: true }];
    answers.documentWent("embedded");

    await vi.advanceTimersByTimeAsync(1_099);
    expect(askDocuments).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(50);
    expect(askDocuments).toHaveBeenCalledTimes(2);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3);

    expect(askDocuments).toHaveBeenCalledTimes(3);
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("lets a document go at the next look, 1,000 ms apart, after its frame began to wait", async () => {
    const { answers, page, settled } = await commandSent();
    const document = { nextAwaited: false };
    page.documents = [document];
    answers.documentWent("embedded");
    await vi.advanceTimersByTimeAsync(50 + 1_200);
    document.nextAwaited = true;

    await vi.advanceTimersByTimeAsync(899);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3);

    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("waits for a busy document through all three rounds, however long, next to a silent one that waits", async () => {
    const { answers, answerDocument, page, settled } = await commandSent();
    page.documents = [{ nextAwaited: true }, { nextAwaited: false }];
    answers.documentWent("embedded");

    await vi.advanceTimersByTimeAsync(3_000);
    expect(settled).not.toHaveBeenCalled();
    answerDocument(0, 1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(settled).not.toHaveBeenCalled();
    answerDocument(1, 1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(settled).not.toHaveBeenCalled();
    answerDocument(2, 1);
    await vi.advanceTimersByTimeAsync(0);

    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("gives a command up 100 ms after a busy document's late answer, asking the silent one that waits no longer", async () => {
    const { answers, answerDocument, askDocuments, page, settled } =
      await commandSent();
    page.documents = [{ nextAwaited: true }, { nextAwaited: false }];
    answers.documentWent("embedded");
    await vi.advanceTimersByTimeAsync(3_000);
    answerDocument(0, 1);

    await vi.advanceTimersByTimeAsync(49);
    expect(askDocuments).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    answerDocument(1, 1);
    await vi.advanceTimersByTimeAsync(50);
    expect(askDocuments).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    answerDocument(2, 1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("waits on when a frame's wait is over before the question looks", async () => {
    const { answers, page, settled } = await commandSent();
    const document = { nextAwaited: true };
    page.documents = [document];
    answers.documentWent("embedded");
    await vi.advanceTimersByTimeAsync(500);
    document.nextAwaited = false;

    await vi.advanceTimersByTimeAsync(10_000);

    expect(settled).not.toHaveBeenCalled();
  });

  it("leaves no timer running once every document answered", async () => {
    const { answers, answerRound, settled } = await commandSent();
    answers.documentWent("embedded");
    await vi.advanceTimersByTimeAsync(50);
    answerRound(0);
    await vi.advanceTimersByTimeAsync(50);
    answerRound(1);
    await vi.advanceTimersByTimeAsync(50);
    answerRound(2);
    await vi.advanceTimersByTimeAsync(0);

    expect(settled).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    { between: "first and second", answeredRounds: 1 },
    { between: "second and third", answeredRounds: 2 },
  ])(
    "settles with an answer between the $between rounds, and asks no further round",
    async ({ answeredRounds }) => {
      const { answers, answerRound, askDocuments, command, delivered } =
        await commandSent();
      answers.documentWent("embedded");
      for (let round = 0; round < answeredRounds; round += 1) {
        await vi.advanceTimersByTimeAsync(50);
        answerRound(round);
      }
      await vi.advanceTimersByTimeAsync(20);

      command.resolve({});
      await expect(delivered).resolves.toBeUndefined();
      await vi.advanceTimersByTimeAsync(10_000);

      expect(askDocuments).toHaveBeenCalledTimes(answeredRounds);
    },
  );

  it("keeps asking for a second command when the first is answered between the rounds", async () => {
    const { answers, answerRound, askDocuments } = inputAnswers();
    await answerAfter(answers, 10);
    const first = sendThrough(answers);
    const second = sendThrough(answers);
    answers.documentWent("embedded");
    await vi.advanceTimersByTimeAsync(50);
    answerRound(0);
    await vi.advanceTimersByTimeAsync(20);

    first.command.resolve({});
    await first.delivered;
    await vi.advanceTimersByTimeAsync(30);
    answerRound(1);
    await vi.advanceTimersByTimeAsync(49);
    expect(second.settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    answerRound(2);
    await vi.advanceTimersByTimeAsync(0);

    expect(askDocuments).toHaveBeenCalledTimes(3);
    expect(second.settled).toHaveBeenCalledTimes(1);
  });

  it("asks three fresh rounds for a command whose patience outlasts an earlier stopped question", async () => {
    const { answers, answerRound, askDocuments } = inputAnswers();
    await answerAfter(answers, 10);
    const slow = sendThrough(answers);
    await vi.advanceTimersByTimeAsync(90);
    const first = sendThrough(answers);
    answers.documentWent("embedded");
    await vi.advanceTimersByTimeAsync(10);
    slow.command.resolve({});
    await slow.delivered;
    const second = sendThrough(answers);

    await vi.advanceTimersByTimeAsync(40);
    answerRound(0);
    await vi.advanceTimersByTimeAsync(10);
    first.command.resolve({});
    await first.delivered;

    await vi.advanceTimersByTimeAsync(150);
    expect(second.settled).not.toHaveBeenCalled();
    expect(askDocuments).toHaveBeenCalledTimes(2);
    answerRound(1);
    await vi.advanceTimersByTimeAsync(50);
    expect(second.settled).not.toHaveBeenCalled();
    answerRound(2);
    await vi.advanceTimersByTimeAsync(50);
    expect(second.settled).not.toHaveBeenCalled();
    answerRound(3);
    await vi.advanceTimersByTimeAsync(0);

    expect(askDocuments).toHaveBeenCalledTimes(4);
    expect(second.settled).toHaveBeenCalledTimes(1);
  });

  it("rejects with the command's own error for a refusal between the two rounds", async () => {
    const { answers, answerRound, command, delivered } = await commandSent();
    answers.documentWent("embedded");
    await vi.advanceTimersByTimeAsync(50);
    answerRound(0);
    await vi.advanceTimersByTimeAsync(20);
    const refusal = new Error("the input was refused");

    command.reject(refusal);

    await expect(delivered).rejects.toBe(refusal);
  });

  it("rejects with the command's own error for a refusal while the third question is open", async () => {
    const { answers, answerRound, askDocuments, command, delivered } =
      await commandSent();
    answers.documentWent("embedded");
    await vi.advanceTimersByTimeAsync(50);
    answerRound(0);
    await vi.advanceTimersByTimeAsync(50);
    answerRound(1);
    await vi.advanceTimersByTimeAsync(50);
    expect(askDocuments).toHaveBeenCalledTimes(3);
    const refusal = new Error("the input was refused");

    command.reject(refusal);

    await expect(delivered).rejects.toBe(refusal);
  });

  it("asks one question for two commands that wait on the same change", async () => {
    const { answers, answerRound, askDocuments } = inputAnswers();
    await answerAfter(answers, 10);
    const first = sendThrough(answers);
    const second = sendThrough(answers);
    answers.documentWent("embedded");

    await vi.advanceTimersByTimeAsync(50);
    answerRound(0);
    await vi.advanceTimersByTimeAsync(50);
    answerRound(1);
    await vi.advanceTimersByTimeAsync(50);
    answerRound(2);
    await vi.advanceTimersByTimeAsync(0);

    expect(askDocuments).toHaveBeenCalledTimes(3);
    expect(first.settled).toHaveBeenCalledTimes(1);
    expect(second.settled).toHaveBeenCalledTimes(1);
  });

  it("asks anew for a change that came after a question began, which the older answers do not settle", async () => {
    const { answers, answerRound, askDocuments } = inputAnswers();
    await answerAfter(answers, 10);
    const older = sendThrough(answers);
    answers.documentWent("embedded");
    await vi.advanceTimersByTimeAsync(55);
    const newer = sendThrough(answers);
    await vi.advanceTimersByTimeAsync(5);
    answers.documentWent("embedded");
    await vi.advanceTimersByTimeAsync(50);
    expect(askDocuments).toHaveBeenCalledTimes(2);

    answerRound(0);
    await vi.advanceTimersByTimeAsync(50);
    answerRound(2);
    await vi.advanceTimersByTimeAsync(50);
    answerRound(3);
    await vi.advanceTimersByTimeAsync(0);

    expect(older.settled).toHaveBeenCalledTimes(1);
    expect(newer.settled).not.toHaveBeenCalled();
  });

  it("asks no document when the answer comes within 50 ms of an embedded one going", async () => {
    const { answers, askDocuments, command, delivered } = await commandSent();
    answers.documentWent("embedded");
    await vi.advanceTimersByTimeAsync(49);

    command.resolve({});
    await delivered;
    await vi.advanceTimersByTimeAsync(1);

    expect(askDocuments).not.toHaveBeenCalled();
  });

  it("counts the 50 ms from the first time the page's document went", async () => {
    const { answers, settled } = await commandSent();
    answers.documentWent("page");
    await vi.advanceTimersByTimeAsync(30);
    answers.documentWent("page");

    await vi.advanceTimersByTimeAsync(19);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("asks once, 50 ms after the first embedded document went, however many follow", async () => {
    const { answers, askDocuments } = await commandSent();
    answers.documentWent("embedded");
    await vi.advanceTimersByTimeAsync(30);
    answers.documentWent("embedded");

    await vi.advanceTimersByTimeAsync(19);
    expect(askDocuments).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(askDocuments).toHaveBeenCalledTimes(1);
    for (let gone = 0; gone < 3; gone += 1) {
      answers.documentWent("embedded");
      await vi.advanceTimersByTimeAsync(30);
    }

    expect(askDocuments).toHaveBeenCalledTimes(1);
  });

  it("gives up 50 ms after the page's document went, while the documents asked for an embedded one stay silent", async () => {
    const { answers, settled } = await commandSent();
    answers.documentWent("embedded");
    await vi.advanceTimersByTimeAsync(30);
    answers.documentWent("page");

    await vi.advanceTimersByTimeAsync(49);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("gives up a command sent 49 ms after a document went, 50 ms after it was sent", async () => {
    const { answers } = inputAnswers();
    answers.documentWent("page");
    await vi.advanceTimersByTimeAsync(49);
    const { settled } = sendThrough(answers);

    await vi.advanceTimersByTimeAsync(49);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("gives up a command sent just after both kinds of document went, 50 ms after it was sent, though the documents stay silent", async () => {
    const { answers } = inputAnswers();
    answers.documentWent("page");
    await vi.advanceTimersByTimeAsync(1);
    answers.documentWent("embedded");
    const { settled } = sendThrough(answers);

    await vi.advanceTimersByTimeAsync(49);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("waits for the answer to a command sent 50 ms after a document went", async () => {
    const { answers } = inputAnswers();
    answers.documentWent("page");
    await vi.advanceTimersByTimeAsync(50);
    const { settled } = sendThrough(answers);

    await vi.advanceTimersByTimeAsync(10_000);

    expect(settled).not.toHaveBeenCalled();
  });

  it("starts nothing when a document goes after the command was answered", async () => {
    const { answers, command, delivered } = await commandSent();
    command.resolve({});
    await delivered;

    answers.documentWent("page");

    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects with the command's own error for a refusal within the 50 ms", async () => {
    const { answers, command, delivered } = await commandSent();
    answers.documentWent("page");
    await vi.advanceTimersByTimeAsync(49);
    const refusal = new Error("the input was refused");

    command.reject(refusal);

    await expect(delivered).rejects.toBe(refusal);
  });

  it.each(["answer", "error"] as const)(
    "stays settled through an %s that comes after the command was given up",
    async (late) => {
      const { answers, command, delivered } = await commandSent();
      answers.documentWent("page");
      await vi.advanceTimersByTimeAsync(50);

      if (late === "answer") command.resolve({});
      else command.reject(new Error("the input was refused"));
      // An unhandled rejection would be raised by now, and fail the run.
      await vi.advanceTimersByTimeAsync(0);

      await expect(delivered).resolves.toBeUndefined();
    },
  );

  it("waits 1,000 ms on a page that has answered nothing, and 50 ms once it gave a quick first answer", async () => {
    const { answers, answerRound, askDocuments } = inputAnswers();
    sendThrough(answers);
    answers.documentWent("embedded");
    await vi.advanceTimersByTimeAsync(999);
    expect(askDocuments).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(askDocuments).toHaveBeenCalledTimes(1);
    answerRound(0);
    await vi.advanceTimersByTimeAsync(50);
    answerRound(1);
    await vi.advanceTimersByTimeAsync(50);
    answerRound(2);
    await vi.advanceTimersByTimeAsync(0);

    await answerAfter(answers, 10);
    sendThrough(answers);
    answers.documentWent("embedded");
    await vi.advanceTimersByTimeAsync(49);
    expect(askDocuments).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);

    expect(askDocuments).toHaveBeenCalledTimes(4);
  });

  it.each([
    {
      wait: "twice a 200 ms answer",
      tookMs: 200,
      outcome: "answer",
      asksAtMs: 400,
    },
    {
      wait: "at least 50 ms after a 10 ms answer",
      tookMs: 10,
      outcome: "answer",
      asksAtMs: 50,
    },
    {
      wait: "at most 1,000 ms after a 5 s answer",
      tookMs: 5_000,
      outcome: "answer",
      asksAtMs: 1_000,
    },
    {
      wait: "twice a 200 ms refusal",
      tookMs: 200,
      outcome: "refusal",
      asksAtMs: 400,
    },
  ] as const)(
    "asks the first question after $wait",
    async ({ tookMs, outcome, asksAtMs }) => {
      const { answers, askDocuments } = inputAnswers();
      if (outcome === "answer") {
        await answerAfter(answers, tookMs);
      } else {
        const { command, delivered } = sendThrough(answers);
        await vi.advanceTimersByTimeAsync(tookMs);
        command.reject(new Error("the input was refused"));
        await delivered.catch(() => {});
      }

      sendThrough(answers);
      answers.documentWent("embedded");
      await vi.advanceTimersByTimeAsync(asksAtMs - 1);
      expect(askDocuments).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      expect(askDocuments).toHaveBeenCalledTimes(1);
    },
  );

  it("asks after 50 ms again once ten quick answers follow a slow one", async () => {
    const { answers, askDocuments } = inputAnswers();
    await answerAfter(answers, 200);
    for (let quick = 0; quick < 10; quick += 1) await answerAfter(answers, 10);

    sendThrough(answers);
    answers.documentWent("embedded");
    await vi.advanceTimersByTimeAsync(49);
    expect(askDocuments).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(askDocuments).toHaveBeenCalledTimes(1);
  });

  it("waits 1,000 ms again on a new page document after a quick answer", async () => {
    const { answers, askDocuments } = inputAnswers();
    await answerAfter(answers, 10);
    answers.documentWent("page");
    await vi.advanceTimersByTimeAsync(60);

    const { settled } = sendThrough(answers);
    answers.documentWent("embedded");
    await vi.advanceTimersByTimeAsync(999);
    expect(askDocuments).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(askDocuments).toHaveBeenCalledTimes(1);
    expect(settled).not.toHaveBeenCalled();
  });

  it("still gives up 50 ms after the page's document went following a slow answer", async () => {
    const { answers, askDocuments } = inputAnswers();
    await answerAfter(answers, 200);
    const { settled } = sendThrough(answers);

    answers.documentWent("page");
    await vi.advanceTimersByTimeAsync(49);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(settled).toHaveBeenCalledTimes(1);
    expect(askDocuments).not.toHaveBeenCalled();
  });
});
