# Use the same end for the scroll and its report

**Fix the End key first.** Chrome 153, main `bbd7ffc639`, windowed chat at 900 × 700 without a dock. Trials used real wheel input, synthetic height changes and fixture streaming.

## What a reader can encounter

**Press End while older messages load.** After a 510 px scroll up, End landed correctly but missed the next 88 px of text in 4/50 runs. Forcing End during temporary padding reproduced this 5/5 times. The gap reached 484 px during streaming. End after padding removal and the jump button during padding each worked 5/5 times. The button and hide/show also worked in 50/50 ordinary trials each.

**Roll up 20 px during a resize.** A 30 px growth and 60 px shrink preserved the gesture 50/50 times. Forcing both measurements inside wheel capture lost it in 4/5 runs. The row moved 50 px away from the wheel position, then another 72 px with streaming. Chrome produced this order 0/50 times. The fixture kept a pending jump alive after input, unlike the tile. The bare list’s 900 px jump never appeared.

**Other orders.** Chrome reported a shortened end after regrowth in 11/50 runs. Follow survived all 50. Appending a turn in scroll capture preserved all 200 px of upward travel in 3/3 forced runs. No natural run of 50 committed the append between live movement and list handling.

## Cause and smallest repair

The writer and the observer decide independently who owns the view and where its end is. End writes the unpadded content end (`chat-messages.tsx` 6296–6297, `chat-timeline-follow-latch.ts` 163–187). The key step and follow candidate use raw height (2184–2185 and 2313 respectively). With padding, the observer expected 7,019 px of travel, saw the correct 510 px, and discarded the request as short (5380–5398, 5444–5449).

Use the button’s owned end navigation for in-slice End too, with instant placement. Carry the same logical target through validation. A reader moving away cancels that request. Never infer arrival from a hidden viewport.

For the list, resolve ownership once before any size, data or scroll pass writes. Record the actual landing and content limit for that command beside the separate reading-row position. Attribute a clamp to the range that caused it. Yield any unexplained live motion to the reader, even before a report. Consume the displacement before writing. Retire command ownership on completion, replacement or cancellation. Release an expired lock after settling its outstanding size change once. This replaces the reviewed patch’s live-end guess in `deferredEndPass` and its separate early report clamp. The forced wheel case had no anchor lock, so changing only that lock cannot cover it.
