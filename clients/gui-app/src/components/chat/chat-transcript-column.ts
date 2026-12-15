/**
 * The box every transcript row draws its column in (`chat-transcript-column`
 * in `index.css`): the reading width centred inside a 1rem gutter, the message
 * box's, so the two share both edges at any width. While the turn minimap's
 * rail draws, the gutter on the rail's side is at least the rail's room
 * (`CHAT_TRANSCRIPT_RAIL_ROOM_CLASS`): in a pane narrow enough that the column
 * fills it, that side steps in and the other edge stays in line with the box.
 */
export const CHAT_TRANSCRIPT_COLUMN_CLASS = "chat-transcript-column";

/**
 * The rail's room beside the column: its edge inset, its 1rem tick and 0.5rem
 * clear of the column. The classes below write it as a literal for Tailwind.
 */
export const CHAT_TRANSCRIPT_RAIL_ROOM_REM = 2.25;

/**
 * Set on the transcript while its minimap's rail draws turns (the rail reports
 * it, `ChatTurnMinimap`'s `onRailDrawsChange`), by the side the rail is on.
 * The `md` and fine-pointer halves repeat the rail's own CSS gate.
 */
export const CHAT_TRANSCRIPT_RAIL_ROOM_CLASS = {
  left: "md:pointer-fine:[--chat-rail-room-left:2.25rem]",
  right: "md:pointer-fine:[--chat-rail-room-right:2.25rem]",
} as const;
