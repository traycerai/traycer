import { describe, expect, it } from "vitest";
import {
  matchFolders,
  parseBrowseInput,
  readAddState,
  shownInput,
  upPath,
  type Listing,
} from "../browse-path";

function folder(name: string, hidden: boolean) {
  return {
    name,
    path: `/srv/${name}`,
    hidden,
    isGitRepo: false,
    isSymlink: false,
  };
}

const listing: Listing = {
  directoryPath: "/srv",
  parentPath: "/",
  entries: [
    folder("app", false),
    folder(".config", false),
    folder("secret", true),
  ],
};

function parsed(directoryPath: string | null, filter: string) {
  return { valid: true, directoryPath, filter };
}

describe("parseBrowseInput", () => {
  it.each([
    ["/", "/", ""],
    ["/srv", "/", "srv"],
    ["  /srv/app/", "/srv/app", ""],
    ["/srv/name ", "/srv", "name "],
    ["/srv/name /", "/srv/name ", ""],
    ["/srv/foo\\", "/srv", "foo\\"],
    ["/srv/foo\\/", "/srv/foo\\", ""],
    ["C:\\", "C:\\", ""],
    ["C:\\Users", "C:\\", "Users"],
    ["C:\\Users\\", "C:\\Users", ""],
    ["\\\\server\\share", "\\\\server\\share", ""],
    ["\\\\server\\share\\dir", "\\\\server\\share", "dir"],
    ["\\\\server\\share\\dir\\", "\\\\server\\share\\dir", ""],
  ])("splits %j", (input, directoryPath, filter) => {
    expect(parseBrowseInput(input, null)).toEqual(
      parsed(directoryPath, filter),
    );
  });

  it.each([null, "", "  ", "~", "~/", "~\\"])("lists home for %j", (input) => {
    expect(parseBrowseInput(input, "/home/me")).toEqual(parsed(null, ""));
  });

  it("lists home for `~/…` until home is known, then expands it", () => {
    expect(parseBrowseInput("~/code/app", null)).toEqual(parsed(null, ""));
    expect(parseBrowseInput("~/code/app", "/home/me")).toEqual(
      parsed("/home/me/code", "app"),
    );
  });

  it("rejects a relative path", () => {
    expect(parseBrowseInput("srv/app", null)).toEqual({
      valid: false,
      directoryPath: null,
      filter: "",
    });
  });
});

describe("shownInput", () => {
  it("shows the typed text, else the listing, else home", () => {
    expect(shownInput("/s", listing, "/home/me")).toBe("/s");
    expect(shownInput(null, listing, "/home/me")).toBe("/srv/");
    expect(shownInput(null, null, "C:\\Users\\me")).toBe("C:\\Users\\me\\");
    expect(shownInput(null, null, null)).toBe("");
  });
});

describe("upPath", () => {
  it("takes the listing's parent, null at its root", () => {
    expect(upPath(listing, parsed("/srv", ""))).toBe("/");
    expect(
      upPath({ ...listing, parentPath: null }, parsed("/", "")),
    ).toBeNull();
  });

  it.each([
    ["/srv/gone", "/srv"],
    ["/srv", "/"],
    ["C:\\Users", "C:\\"],
    ["\\\\server\\share\\dir", "\\\\server\\share"],
    ["/", null],
    ["C:\\", null],
    ["\\\\server\\share", null],
  ])("goes up from an unlisted %j", (directoryPath, parent) => {
    expect(upPath(null, parsed(directoryPath, ""))).toBe(parent);
  });

  it("has nowhere to go from home or an invalid path", () => {
    expect(upPath(null, parsed(null, ""))).toBeNull();
    expect(
      upPath(null, { valid: false, directoryPath: null, filter: "" }),
    ).toBeNull();
  });
});

describe("matchFolders", () => {
  function names(filter: string, showHidden: boolean) {
    return matchFolders(listing, filter, showHidden).map((m) => m.item.name);
  }

  it("hides hidden and dot folders unless asked", () => {
    expect(names("", false)).toEqual(["app"]);
    expect(names("", true)).toEqual(["app", ".config", "secret"]);
    expect(names(".", false)).toEqual([".config"]);
  });

  it("has no matches without a listing", () => {
    expect(matchFolders(null, "", true)).toEqual([]);
  });
});

describe("readAddState", () => {
  function state(
    input: string | null,
    shown: Listing | null,
    home: string | null,
    canCreate: boolean,
  ) {
    return readAddState({
      input,
      parsed: parseBrowseInput(input, home),
      listing: shown,
      home,
      canCreate,
    });
  }

  it.each([
    ["/srv/app", listing, true, "/srv/app", false],
    ["/srv/new", listing, true, "/srv/new", true],
    ["/srv/app ", listing, true, "/srv/app ", true],
    ["/srv/new", null, true, "/srv/new", false],
    ["/srv/new", listing, false, null, false],
    ["/srv/app", listing, false, "/srv/app", false],
    ["/srv/..", listing, true, "/srv/..", false],
    ["/srv/", listing, true, "/srv", false],
    ["/srv/foo\\/", null, true, "/srv/foo\\", false],
    ["/", null, true, "/", false],
    ["C:\\", null, true, "C:\\", false],
    ["C:\\Users\\", null, true, "C:\\Users", false],
    ["\\\\server\\share\\", null, true, "\\\\server\\share", false],
    ["srv", listing, true, null, false],
    ["  ", listing, true, null, false],
  ])("reads %j (listing %#)", (input, shown, canCreate, target, creates) => {
    expect(state(input, shown, null, canCreate)).toEqual({
      target,
      creates,
    });
  });

  it("adds the listed folder, else home, before anything is typed", () => {
    expect(state(null, listing, "/home/me", true).target).toBe("/srv");
    expect(state(null, null, "/home/me", true).target).toBe("/home/me");
  });

  it("resolves `~` only once home is known or listed", () => {
    expect(state("~/code", null, null, true).target).toBeNull();
    expect(state("~/code", null, "/home/me", true).target).toBe(
      "/home/me/code",
    );
    expect(state("~", listing, "/home/me", true).target).toBe("/home/me");
    expect(state("~", null, null, true).target).toBeNull();
  });
});
