import { JSDOM, VirtualConsole, type DOMWindow } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildDocument, type ArtifactPageRole } from "../sandbox-document";

// The loader is a classic script with no exports (`vite/sandbox-assets.ts`
// inlines it on its own), so it is run for its effect: importing it starts it,
// and it then waits, in a jsdom window that is its own parent, for the app to
// post it a resource. A variable specifier keeps the type-checker from
// treating the script as a module.
const LOADER = "../sandbox-loader";

function resourceMessage(kind: "page" | "app", appliesToRoot: boolean) {
  return {
    jsonrpc: "2.0",
    method: "ui/notifications/sandbox-resource-ready",
    params: {
      html: "<p>hi</p>",
      kind,
      csp: null,
      nonce: "n-1",
      bootstrap: {
        theme: {
          appliesToRoot,
          colorScheme: "dark",
          background: "rgb(1, 2, 3)",
          variables: { "--color-text-primary": "red" },
        },
        forwardedShortcuts: [],
      },
    },
  };
}

/** The document the loader writes for a resource, as one string. */
function writtenDocument(message: unknown): string {
  const written: string[] = [];
  vi.spyOn(document, "open").mockImplementation(() => window);
  vi.spyOn(document, "close").mockImplementation(() => undefined);
  vi.spyOn(document, "write").mockImplementation((...chunks: string[]) => {
    written.push(...chunks);
  });
  window.dispatchEvent(
    new MessageEvent("message", { data: message, source: window.parent }),
  );
  return written.join("");
}

function between(text: string, open: string, close: string): string {
  const start = text.indexOf(open);
  const end = text.indexOf(close, start + open.length);
  if (start === -1 || end === -1) throw new Error(`no ${open} in the document`);
  return text.slice(start + open.length, end);
}

afterEach(() => {
  vi.restoreAllMocks();
});

// Each loader accepts one resource, so each test loads a fresh copy.
async function deliver(kind: "page" | "app", appliesToRoot: boolean) {
  vi.resetModules();
  vi.spyOn(window, "postMessage").mockImplementation(() => undefined);
  await import(LOADER);
  return writtenDocument(resourceMessage(kind, appliesToRoot));
}

describe("sandbox loader theme", () => {
  it("writes a page's color scheme, background and variables onto the root", async () => {
    const style = between(await deliver("page", true), "<style>", "</style>");
    expect(style).toContain(
      ":root{color-scheme:dark;background:rgb(1, 2, 3);--color-text-primary:red}",
    );
  });

  it("gives an app only the Canvas floor, leaving its color scheme to the app", async () => {
    const style = between(await deliver("app", false), "<style>", "</style>");
    expect(style).not.toContain("color-scheme");
    expect(style).not.toContain("--color-text-primary");
    expect(style).toContain(":where(:root){background-color:Canvas}");
  });
});

/**
 * Runs the written document's bootstrap in a window of its own, closed
 * afterwards, so no listener it registers outlives the test. `posted` holds
 * what the bootstrap sent to its parent, each with its target origin.
 */
async function inBootstrapWindow<T>(
  run: (page: DOMWindow, posted: unknown[]) => T,
): Promise<T> {
  const bootstrap = between(
    await deliver("page", true),
    "<script>",
    "</script>",
  );
  const { window: page } = new JSDOM(
    "<!doctype html><html><body></body></html>",
    { runScripts: "dangerously", virtualConsole: new VirtualConsole() },
  );
  const posted: unknown[] = [];
  page.postMessage = (message: unknown, targetOrigin: unknown) => {
    posted.push([message, targetOrigin]);
  };
  try {
    // The bootstrap runs inside the written document; here it runs in this one.
    page.eval(bootstrap);
    return run(page, posted);
  } finally {
    page.close();
  }
}

describe("sandbox loader wheel", () => {
  it("hands a wheel the page cannot use to the app, and leaves one it can scroll", async () => {
    await inBootstrapWindow((page, posted) => {
      const { document } = page;
      const wheel = (target: Element, init: WheelEventInit): WheelEvent => {
        const event = new page.WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          ...init,
        });
        target.dispatchEvent(event);
        return event;
      };
      const unscrollable = document.body.appendChild(
        document.createElement("p"),
      );
      const panel = document.body.appendChild(document.createElement("div"));
      panel.style.overflowY = "auto";
      Object.defineProperty(panel, "scrollHeight", { value: 900 });
      Object.defineProperty(panel, "clientHeight", { value: 300 });
      const inPanel = panel.appendChild(document.createElement("span"));

      const given = wheel(unscrollable, { deltaY: 40, deltaMode: 0 });
      expect(given.defaultPrevented).toBe(true);
      expect(posted).toEqual([
        [
          {
            jsonrpc: "2.0",
            method: "traycer/notifications/wheel",
            params: {
              deltaX: 0,
              deltaY: 40,
              deltaMode: 0,
              cancelable: true,
              ownsBack: false,
              ownsForward: false,
            },
          },
          "*",
        ],
      ]);

      posted.length = 0;
      expect(wheel(inPanel, { deltaY: 40 }).defaultPrevented).toBe(false);
      expect(
        wheel(unscrollable, { deltaY: 40, ctrlKey: true }).defaultPrevented,
      ).toBe(false);
      expect(posted).toEqual([]);
    });
  });
});

describe("sandbox loader wheel in a shadow root", () => {
  it("leaves a wheel to a scroller there until that scroller is at its end", async () => {
    await inBootstrapWindow((page, posted) => {
      const { document } = page;
      const host = document.body.appendChild(document.createElement("div"));
      const root = host.attachShadow({ mode: "open" });
      const panel = root.appendChild(document.createElement("div"));
      panel.style.overflowY = "auto";
      Object.defineProperty(panel, "scrollHeight", { value: 900 });
      Object.defineProperty(panel, "clientHeight", { value: 300 });
      const inPanel = panel.appendChild(document.createElement("span"));
      const wheel = (): WheelEvent => {
        const event = new page.WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          composed: true,
          deltaY: 40,
        });
        inPanel.dispatchEvent(event);
        return event;
      };

      expect(wheel().defaultPrevented).toBe(false);
      expect(posted).toEqual([]);

      panel.scrollTop = 600;
      expect(wheel().defaultPrevented).toBe(true);
      expect(posted).toHaveLength(1);
    });
  });
});

describe("sandbox loader swipe ownership", () => {
  function wheelParams(posted: unknown[]): unknown {
    const [[message]] = posted as [[{ params: unknown }, string]];
    return message.params;
  }

  it.each([
    { scrollLeft: 0, deltaX: -40, ownsBack: false, ownsForward: true },
    { scrollLeft: 300, deltaX: 40, ownsBack: true, ownsForward: false },
  ])(
    "reports an inner scroller at scrollLeft $scrollLeft as owning back $ownsBack and forward $ownsForward",
    async ({ scrollLeft, deltaX, ownsBack, ownsForward }) => {
      await inBootstrapWindow((page, posted) => {
        const rail = page.document.body.appendChild(
          page.document.createElement("div"),
        );
        rail.style.overflowX = "auto";
        Object.defineProperty(rail, "scrollWidth", { value: 600 });
        Object.defineProperty(rail, "clientWidth", { value: 300 });
        rail.scrollLeft = scrollLeft;
        const inRail = rail.appendChild(page.document.createElement("span"));

        // The wheel pulls toward the edge the rail has already reached, so the
        // page gives it up while the rail still owns the other direction.
        inRail.dispatchEvent(
          new page.WheelEvent("wheel", {
            bubbles: true,
            cancelable: true,
            deltaX,
          }),
        );

        expect(wheelParams(posted)).toMatchObject({ ownsBack, ownsForward });
      });
    },
  );

  it("cancels every wheel while the app holds the page still, and relays again once released", async () => {
    await inBootstrapWindow((page, posted) => {
      const { document } = page;
      const panel = document.body.appendChild(document.createElement("div"));
      panel.style.overflowY = "auto";
      Object.defineProperty(panel, "scrollHeight", { value: 900 });
      Object.defineProperty(panel, "clientHeight", { value: 300 });
      const inPanel = panel.appendChild(document.createElement("span"));
      const unscrollable = document.body.appendChild(
        document.createElement("p"),
      );
      const hold = (held: boolean): void => {
        page.dispatchEvent(
          new page.MessageEvent("message", {
            data: { method: "traycer/history-gesture/hold", params: { held } },
            // A top-level window is its own parent, which is what the
            // bootstrap takes the app to be.
            source: page.parent,
          }),
        );
      };
      const wheel = (target: Element): WheelEvent => {
        const event = new page.WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          deltaY: 40,
        });
        target.dispatchEvent(event);
        return event;
      };

      hold(true);
      expect(wheel(inPanel).defaultPrevented).toBe(true);
      expect(wheel(unscrollable).defaultPrevented).toBe(true);
      expect(posted).toEqual([]);

      hold(false);
      expect(wheel(inPanel).defaultPrevented).toBe(false);
      expect(wheel(unscrollable).defaultPrevented).toBe(true);
      expect(posted).toHaveLength(1);
    });
  });
});

describe("sandbox loader touch relay", () => {
  // The browser gives a swipe to the scroller that can take its first move,
  // for the whole contact. One the page scrolls never reaches the transcript,
  // so reporting its direction leaves the transcript waiting for a scroll
  // that never comes.
  function swipe(
    target: (page: DOMWindow) => Element,
  ): Promise<readonly unknown[]> {
    return inBootstrapWindow((page, posted) => {
      const element = target(page);
      const touch = (type: string, clientY: number): void => {
        const event = new page.Event(type, { bubbles: true, composed: true });
        Object.defineProperty(event, "touches", {
          value: {
            item: (index: number) => (index === 0 ? { clientY } : null),
          },
        });
        element.dispatchEvent(event);
      };
      touch("touchstart", 300);
      // Fingers moving up: toward the end of the content.
      touch("touchmove", 280);
      touch("touchmove", 250);
      touch("touchmove", 200);
      return posted;
    });
  }

  it("leaves a swipe over content the page can scroll to the page", async () => {
    const posted = await swipe(({ document }) => {
      const panel = document.body.appendChild(document.createElement("div"));
      panel.style.overflowY = "auto";
      Object.defineProperty(panel, "scrollHeight", { value: 900 });
      Object.defineProperty(panel, "clientHeight", { value: 300 });
      return panel.appendChild(document.createElement("span"));
    });

    expect(posted).toEqual([]);
  });

  it("leaves a swipe over a scroll area in a web component to the page", async () => {
    const posted = await swipe(({ document }) => {
      const host = document.body.appendChild(document.createElement("div"));
      const panel = host
        .attachShadow({ mode: "open" })
        .appendChild(document.createElement("div"));
      panel.style.overflowY = "auto";
      Object.defineProperty(panel, "scrollHeight", { value: 900 });
      Object.defineProperty(panel, "clientHeight", { value: 300 });
      return panel;
    });

    expect(posted).toEqual([]);
  });

  it("control: reports each move of a swipe over content nothing can scroll, once", async () => {
    const posted = await swipe(({ document }) =>
      document.body.appendChild(document.createElement("p")),
    );

    const gesture = [
      {
        jsonrpc: "2.0",
        method: "traycer/notifications/scroll-gesture",
        params: { direction: "toward-end" },
      },
      "*",
    ];
    expect(posted).toEqual([gesture, gesture, gesture]);
  });
});

describe("served artifact page links", () => {
  /**
   * Clicks a link in a page running the composed bootstrap, in a window of
   * its own at a served page's address. `true` when the click was left to the
   * browser, so the frame follows the link itself.
   */
  function clickFollows(
    artifactPage: ArtifactPageRole,
    href: string,
    artifactPageFolders: readonly string[],
  ): boolean {
    return clickLink({
      artifactPage,
      href,
      artifactPageFolders,
      anchorTarget: null,
      baseTarget: null,
      activation: "dispatch",
    }).followed;
  }

  interface LinkClick {
    readonly artifactPage: ArtifactPageRole;
    readonly href: string;
    readonly artifactPageFolders: readonly string[];
    readonly anchorTarget: string | null;
    readonly baseTarget: string | null;
    /** Puts the link in a shadow root, as a web component does. */
    readonly inShadowRoot?: true;
    /** How the click is made: `dispatchEvent`, or the anchor's own `click()`. */
    readonly activation: "dispatch" | "click";
  }

  interface ClickedLink {
    readonly followed: boolean;
    readonly target: string | null;
    /** Where the anchor points once the click has been handled. */
    readonly href: string;
    readonly linkRequests: readonly unknown[];
    readonly artifactLinks: readonly unknown[];
  }

  /** The same click with the anchor's and the document's `target` settable. */
  function clickLink(input: LinkClick): ClickedLink {
    return clickLinkAt(
      "traycer-artifact://artifact-a1--m1/site/index.html",
      input,
    );
  }

  /** The same click on a page served at `pageUrl`. */
  function clickLinkAt(pageUrl: string, input: LinkClick): ClickedLink {
    const composed = buildDocument({
      html: "",
      csp: null,
      nonce: "n-1",
      theme: {
        appliesToRoot: true,
        colorScheme: "dark",
        background: null,
        variables: [],
      },
      shortcuts: [],
      artifactPage: input.artifactPage,
      artifactPageFolders: input.artifactPageFolders,
    });
    const { window } = new JSDOM("<!doctype html><html><body></body></html>", {
      runScripts: "dangerously",
      url: pageUrl,
      // jsdom reports every followed link as an unimplemented navigation.
      virtualConsole: new VirtualConsole(),
    });
    const posted: unknown[] = [];
    window.postMessage = (message: unknown) => {
      posted.push(message);
    };
    window.eval(between(composed, "<script>", "</script>"));
    if (input.baseTarget !== null) {
      const base = window.document.createElement("base");
      base.setAttribute("target", input.baseTarget);
      window.document.head.append(base);
    }
    const anchor = window.document.createElement("a");
    anchor.setAttribute("href", input.href);
    if (input.anchorTarget !== null)
      anchor.setAttribute("target", input.anchorTarget);
    if (input.inShadowRoot) {
      const host = window.document.createElement("div");
      host.attachShadow({ mode: "open" }).append(anchor);
      window.document.body.append(host);
    } else window.document.body.append(anchor);
    let followed = true;
    if (input.activation === "dispatch") {
      followed = anchor.dispatchEvent(
        new window.MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
    } else {
      // `click()` returns nothing: a click that was cancelled is read off the
      // event once the bootstrap's listener on the window has run.
      window.addEventListener("click", (event) => {
        followed = !event.defaultPrevented;
      });
      anchor.click();
    }
    const target = anchor.getAttribute("target");
    const href = anchor.href;
    window.close();
    // The bootstrap posts other notifications too; only link requests matter here.
    const sentWith = (method: string): unknown[] =>
      posted.filter(
        (message) =>
          typeof message === "object" &&
          message !== null &&
          "method" in message &&
          message.method === method,
      );
    return {
      followed,
      target,
      href,
      linkRequests: sentWith("ui/open-link"),
      artifactLinks: sentWith("traycer/notifications/artifact-link"),
    };
  }

  it("asks the app to open a website linked in a web component", () => {
    const clicked = clickLink({
      artifactPage: "found",
      href: "https://example.com/",
      artifactPageFolders: ["/site/"],
      anchorTarget: null,
      baseTarget: null,
      activation: "dispatch",
      inShadowRoot: true,
    });

    expect(clicked.followed).toBe(false);
    expect(clicked.linkRequests).toHaveLength(1);
  });

  it.each([
    ["an explicit target=_blank", "_blank", null],
    ["a target=_blank inherited from <base>", null, "_blank"],
  ])(
    "keeps a link to another page of the artifact in its own frame despite %s",
    (_label, anchorTarget, baseTarget) => {
      const clicked = clickLink({
        artifactPage: "found",
        href: "about.html",
        artifactPageFolders: ["/site/"],
        anchorTarget,
        baseTarget,
        activation: "dispatch",
      });

      // The sandbox has no popup permission, so a blank target would do nothing.
      expect(clicked.followed).toBe(true);
      expect(clicked.target).toBe("_self");
      expect(clicked.linkRequests).toEqual([]);
    },
  );

  it("still hands a link that leaves the artifact to the app, with its blank target untouched", () => {
    const clicked = clickLink({
      artifactPage: "found",
      href: "https://example.com/docs",
      artifactPageFolders: ["/site/"],
      anchorTarget: "_blank",
      baseTarget: null,
      activation: "dispatch",
    });

    expect(clicked.followed).toBe(false);
    expect(clicked.target).toBe("_blank");
    expect(clicked.linkRequests).toEqual([
      expect.objectContaining({
        method: "ui/open-link",
        params: { url: "https://example.com/docs" },
      }),
    ]);
  });

  function clickOnPage(
    href: string,
    activation: "dispatch" | "click",
  ): {
    readonly followed: boolean;
    readonly linkRequests: readonly unknown[];
    readonly artifactLinks: readonly unknown[];
  } {
    return clickLink({
      artifactPage: "found",
      href,
      artifactPageFolders: ["/site/"],
      anchorTarget: null,
      baseTarget: null,
      activation,
    });
  }

  // The prelude reports only a trusted click. jsdom cannot make one, so what
  // it can show is that a click the page's script makes is dropped. A trusted
  // click, by mouse and by Enter, is in the browser spec.
  it.each([
    ["a dispatched click", "dispatch"],
    ["the anchor's own click()", "click"],
  ] as const)(
    "drops %s on a link out of the artifact root: nothing is reported or opened, and the frame does not navigate",
    (_label, activation) => {
      for (const href of [
        "../other/index.html",
        "../../top/",
        "/elsewhere/page.html",
      ]) {
        const clicked = clickOnPage(href, activation);

        expect(clicked.followed).toBe(false);
        expect(clicked.linkRequests).toEqual([]);
        expect(clicked.artifactLinks).toEqual([]);
      }
    },
  );

  it("sends nothing for a link to another page inside the root, which the frame follows", () => {
    const clicked = clickOnPage("about.html", "dispatch");

    expect(clicked.followed).toBe(true);
    expect(clicked.artifactLinks).toEqual([]);
    expect(clicked.linkRequests).toEqual([]);
  });

  it("leaves an https link on ui/open-link and off the artifact-link report", () => {
    const clicked = clickOnPage("https://example.com/docs", "dispatch");

    expect(clicked.linkRequests).toHaveLength(1);
    expect(clicked.artifactLinks).toEqual([]);
  });

  it("leaves a hash link to the browser", () => {
    const clicked = clickOnPage("#section", "dispatch");

    expect(clicked.followed).toBe(true);
    expect(clicked.linkRequests).toEqual([]);
    expect(clicked.artifactLinks).toEqual([]);
  });

  it("follows a link to another page of the artifact only on a served artifact page that knows its page folders", () => {
    expect(clickFollows("found", "about.html", ["/site/"])).toBe(true);
    expect(clickFollows("found", "logo.png", ["/site/"])).toBe(false);
    expect(clickFollows(null, "about.html", ["/site/"])).toBe(false);
    // Without the folders there is nothing to confine the link to, so it is
    // handed to the app rather than followed.
    expect(clickFollows("found", "about.html", [])).toBe(false);
  });

  it("follows a link to a directory of the artifact, which the server answers with its index page", () => {
    const folders = ["/site/", "/site/docs/"];
    expect(clickFollows("found", "docs/", folders)).toBe(true);
    expect(clickFollows("found", "/site/", folders)).toBe(true);
    // A directory link is not an html page by its extension, so the trailing
    // slash is what must carry it.
    expect(clickFollows("found", "docs", folders)).toBe(false);
  });

  it("leaves a link into a folder that holds none of the artifact's pages, as a nested artifact's does, to the app", () => {
    const folders = ["/site/", "/site/docs/"];
    // A page the artifact lacks, in a folder of its pages, is still followed:
    // the server's stand-in is what says it is missing.
    expect(clickFollows("found", "docs/gone.html", folders)).toBe(true);
    for (const href of [
      "2-child/",
      "2-child/index.html",
      "docs/2-child/",
      "/site/2-child/",
    ]) {
      expect(clickFollows("found", href, folders)).toBe(false);
    }
  });

  it("refuses a link that leaves the artifact's own folder, including a sibling that shares its name as a prefix", () => {
    expect(clickFollows("found", "../other/page.htm", ["/site/"])).toBe(false);
    expect(clickFollows("found", "/site-evil/page.html", ["/site/"])).toBe(
      false,
    );
    expect(clickFollows("found", "/site-evil/", ["/site/"])).toBe(false);
  });

  describe("on a desktop site shared by the artifact's mounts", () => {
    const PAGE = "traycer-sandbox://artifact-a1/m/m1/site/index.html";
    const click = (href: string): ClickedLink =>
      clickLinkAt(PAGE, {
        artifactPage: "found",
        href,
        artifactPageFolders: ["/site/"],
        anchorTarget: null,
        baseTarget: null,
        activation: "dispatch",
      });

    it("follows a relative link to another page through the page's own mount", () => {
      const clicked = click("about.html");
      expect(clicked.followed).toBe(true);
      expect(clicked.href).toBe(
        "traycer-sandbox://artifact-a1/m/m1/site/about.html",
      );
    });

    it("puts the mount back on a root-absolute link, which resolves against the site and drops it", () => {
      const clicked = click("/site/about.html");
      expect(clicked.followed).toBe(true);
      expect(clicked.href).toBe(
        "traycer-sandbox://artifact-a1/m/m1/site/about.html",
      );
    });

    it("refuses a link outside the artifact's folder, prefixed or not", () => {
      expect(click("/other/page.html").followed).toBe(false);
      expect(click("../other/page.html").followed).toBe(false);
    });

    it("leaves a link that names another mount as written, even from a page whose folder is the whole mount", () => {
      const clicked = clickLinkAt(
        "traycer-sandbox://artifact-a1/m/m1/index.html",
        {
          artifactPage: "found",
          href: "/m/m2/docs/page.html",
          artifactPageFolders: ["/"],
          anchorTarget: null,
          baseTarget: null,
          activation: "dispatch",
        },
      );
      expect(clicked.followed).toBe(false);
      expect(clicked.href).toBe(
        "traycer-sandbox://artifact-a1/m/m2/docs/page.html",
      );
    });
  });

  it("refuses a link whose path cannot be decoded instead of following it", () => {
    expect(clickFollows("found", "%E0%A4%A.html", ["/site/"])).toBe(false);
  });
});
