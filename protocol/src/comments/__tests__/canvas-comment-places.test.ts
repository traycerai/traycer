import { describe, expect, it } from "vitest";
import {
  boardSpot,
  canvasBoardQuote,
  isOnCanvas,
} from "@traycer/protocol/comments/canvas-comment-places";

describe("boardSpot", () => {
  const frame = { x: 100, y: 200, w: 300, h: 150 };

  it.each([
    { where: "inside", boardX: 40, boardY: 50 },
    { where: "on the left edge", boardX: 0, boardY: 50 },
    { where: "on the right edge", boardX: 300, boardY: 50 },
    { where: "on the top edge", boardX: 40, boardY: 0 },
    { where: "on the bottom edge", boardX: 40, boardY: 150 },
  ])(
    "is the offset from the board's corner $where the board",
    ({ boardX, boardY }) => {
      expect(boardSpot(frame, { boardX, boardY })).toEqual({
        x: 100 + boardX,
        y: 200 + boardY,
      });
    },
  );

  it.each([
    { why: "left of the board", on: frame, boardX: -1, boardY: 50 },
    { why: "right of it", on: frame, boardX: 301, boardY: 50 },
    { why: "above it", on: frame, boardX: 40, boardY: -1 },
    { why: "below it", on: frame, boardX: 40, boardY: 151 },
    { why: "on a board that is gone", on: undefined, boardX: 40, boardY: 50 },
    { why: "with no offset across", on: frame, boardY: 50 },
    { why: "with no offset down", on: frame, boardX: 40 },
  ])("is nowhere $why", ({ on, boardX, boardY }) => {
    expect(boardSpot(on, { boardX, boardY })).toBeNull();
  });
});

describe("isOnCanvas", () => {
  const drawn = {
    boards: {
      "boards/sign-in.html": { pos: "a0", x: 100, y: 200, w: 300, h: 150 },
    },
    notes: { "note-1": { pos: "a0", text: "Check this" } },
  };
  const spot = { board: "boards/sign-in.html", boardX: 40, boardY: 50 };

  it.each([
    { what: "a note that is there", data: { noteId: "note-1" }, there: true },
    { what: "a note that is gone", data: { noteId: "note-2" }, there: false },
    { what: "a spot of a board that is there", data: spot, there: true },
    {
      what: "a spot of a board that is gone",
      data: { ...spot, board: "boards/gone.html" },
      there: false,
    },
    {
      what: "a spot the board is too small for",
      data: { ...spot, boardX: 301 },
      there: false,
    },
    { what: "a comment on neither", data: {}, there: true },
  ])("answers $there for $what", ({ data, there }) => {
    expect(isOnCanvas(data, drawn)).toBe(there);
  });
});

describe("canvasBoardQuote", () => {
  it.each([
    { named: "by its title", title: "Sign in", quote: 'board "Sign in"' },
    {
      named: "by its file without one",
      title: undefined,
      quote: 'board "sign-in"',
    },
    {
      named: "by its file for an empty one",
      title: "",
      quote: 'board "sign-in"',
    },
  ])("names a board $named", ({ title, quote }) => {
    expect(canvasBoardQuote("boards/sign-in.html", { title })).toBe(quote);
  });
});
