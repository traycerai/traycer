import { describe, expect, it } from "vitest";
import {
  followContents,
  pressPart,
  UNREAD_LIST,
  type ListAttempt,
  type ListContents,
  type OpenPart,
} from "../connector-list-parts";

/** A read list with these rows. */
function holding(rows: readonly string[]): ListContents {
  return {
    read: true,
    rows: new Set(rows),
    attempts: new Map(),
    saved: 0,
    returns: 0,
  };
}

/** A read list with these rows and attempts. */
function attempting(
  rows: readonly string[],
  attempts: Readonly<Record<string, ListAttempt>>,
): ListContents {
  return {
    ...holding(rows),
    attempts: new Map(Object.entries(attempts)),
  };
}

/** The list after each of these in turn. */
function follow(open: OpenPart, ...steps: readonly ListContents[]): OpenPart {
  return steps.reduce(followContents, open);
}

const listed = (...steps: readonly ListContents[]): OpenPart =>
  follow(UNREAD_LIST, ...steps);

describe("the part the list opens on", () => {
  it("is not decided before the list is read", () => {
    const unread = { ...holding(["github"]), read: false };

    expect(listed(unread).part).toBeNull();
    expect(listed(unread, holding(["github"])).part).toBe("yours");
  });

  it("is the connectors there are, or those to add where there are none", () => {
    expect(listed(holding(["notion"])).part).toBe("yours");
    expect(listed(holding([])).part).toBe("add");
  });

  it("stays on those to add when a connector appears by itself", () => {
    expect(listed(holding([]), holding(["notion"])).part).toBe("add");
  });

  it("is left as it is by a list that holds the same", () => {
    const same = {
      ...attempting(["notion"], { notion: "waiting" }),
      saved: 1,
    };
    const open = listed(same);

    expect(followContents(open, { ...same })).toBe(open);
  });
});

describe("a connector that must be seen", () => {
  it("opens the connectors there are when an attempt begins", () => {
    const open = listed(
      holding([]),
      attempting(["sentry"], { sentry: "opening" }),
    );

    expect(open.part).toBe("yours");
  });

  it("opens them again when a second attempt begins", () => {
    const busy = listed(attempting(["sentry"], { sentry: "waiting" }));

    const open = follow(
      pressPart(busy, "add"),
      attempting(["sentry", "linear"], {
        sentry: "waiting",
        linear: "opening",
      }),
    );

    expect(open.part).toBe("yours");
  });

  it("opens them when one of the page's forms saves a connector", () => {
    const open = listed(holding([]), { ...holding(["server"]), saved: 1 });

    expect(open.part).toBe("yours");
  });
});

describe("an attempt that ends", () => {
  it.each(["failed", "cancelling", "opening", "adding", "accounts"] as const)(
    "opens those to add when it was %s and left no row",
    (at) => {
      const open = listed(attempting(["sentry"], { sentry: at }), holding([]));

      expect(open.part).toBe("add");
    },
  );

  it.each(["waiting", "connecting", "checking", "choosing"] as const)(
    "keeps the person where they are when it was %s and its row is read later",
    (at) => {
      const ended = listed(attempting(["sentry"], { sentry: at }), holding([]));

      expect(ended.part).toBe("yours");
      expect(follow(ended, holding(["sentry"])).part).toBe("yours");
    },
  );

  it.each(["opening", "adding"] as const)(
    "goes back to the row of a connector read after it was %s",
    (at) => {
      const ended = listed(attempting(["sentry"], { sentry: at }), holding([]));

      expect(follow(ended, holding(["sentry"])).part).toBe("yours");
    },
  );

  it("stays when a service just added is first told by its server", () => {
    const added = listed(
      attempting(["hugging-face"], { "hugging-face": "adding" }),
      holding(["server:1"]),
    );

    expect(added.part).toBe("yours");
  });

  it("stays on those to add when a failed one's connector appears later", () => {
    const ended = listed(
      attempting(["sentry"], { sentry: "failed" }),
      holding([]),
    );

    expect(follow(ended, holding(["sentry"])).part).toBe("add");
  });

  it("opens those to add for one of two while the other goes on", () => {
    const one = listed(
      attempting(["sentry", "linear"], {
        sentry: "cancelling",
        linear: "waiting",
      }),
      attempting(["linear"], { linear: "waiting" }),
    );

    expect(one.part).toBe("add");
    expect(follow(one, holding(["linear"])).part).toBe("add");
  });
});

describe("the person's press on the switch", () => {
  it("is not undone by a Connect that goes through", () => {
    const busy = listed(attempting(["sentry"], { sentry: "waiting" }));

    const open = follow(pressPart(busy, "add"), holding(["sentry"]));

    expect(open.part).toBe("add");
  });

  it("is not undone by a cancel already on its way", () => {
    const busy = listed(
      attempting(["notion", "sentry"], { sentry: "cancelling" }),
    );

    const open = follow(pressPart(busy, "yours"), holding(["notion"]));

    expect(open.part).toBe("yours");
  });

  it("is not remembered once the cancel has failed", () => {
    const busy = listed(attempting(["sentry"], { sentry: "cancelling" }));

    const open = follow(
      pressPart(busy, "yours"),
      attempting(["sentry"], { sentry: "cancel-failed" }),
      attempting(["sentry"], { sentry: "failed" }),
      holding([]),
    );

    expect(open.part).toBe("add");
  });

  it("is not undone by the row of a Connect that ended before it", () => {
    const ended = listed(
      attempting(["sentry"], { sentry: "opening" }),
      holding([]),
    );

    const open = follow(pressPart(ended, "add"), holding(["sentry"]));

    expect(open.part).toBe("add");
  });
});

describe("a return from GitHub", () => {
  const returnedTimes = (returns: number): ListContents => ({
    ...holding(["notion"]),
    returns,
  });

  it("opens the connectors there are, over the part the person pressed", () => {
    const pressed = pressPart(listed(holding(["notion"])), "add");

    expect(follow(pressed, returnedTimes(1)).part).toBe("yours");
  });

  it("is not one where a new sign-in counts them from the start", () => {
    const pressed = pressPart(listed(returnedTimes(2)), "add");

    expect(follow(pressed, returnedTimes(0)).part).toBe("add");
  });

  it("decides nothing before the list is read", () => {
    const unread = { ...holding([]), read: false, returns: 1 };

    expect(listed(unread).part).toBeNull();
    expect(listed(unread, { ...holding([]), returns: 1 }).part).toBe("add");
  });
});

describe("a connector that is removed", () => {
  it("keeps the person on the others", () => {
    const open = listed(holding(["notion", "figma"]), holding(["figma"]));

    expect(open.part).toBe("yours");
  });

  it("opens those to add when it was the last", () => {
    expect(listed(holding(["notion"]), holding([])).part).toBe("add");
  });
});
