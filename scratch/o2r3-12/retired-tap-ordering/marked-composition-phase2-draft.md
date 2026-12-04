# Phase 2 tap ordering draft

Target review Dec 11–15 IST. This draft does not enable touch dispatch or change phase-1 source or capability. The original editable, document-start observer and ordered renderer relay gates still apply. Phase 1 is the precondition.

For a qualified primary tap while a word is marked, the phone keeps the ordinary ordered press pair in the mux FIFO without committing or forcing an end beforehand. The page’s focus and editing behavior determines whether the mark stays, finalizes or cancels. A same-scope host end retires only that generation. The phone sends no duplicate finalization and avoids the legacy focus bounce or targetless native `unmarkText` on this path. Native events that genuinely ended before the tap keep their earlier FIFO position. Whether the current mouse-based path can meet the native order, or needs an independently approved dispatch change, remains a probe question.

| Case | Required observable |
| --- | --- |
| Finished-word fixture, original control still visible before tap | Trusted down and up reach Original before `compositionend` and the overlay opens. Neither Original nor Suggestion activates. A deliberate second tap can activate the visible control. |
| Focus-retaining control | One ordinary activation. The existing marked span stays live if the editable and owner are unchanged. |
| Native end already precedes tap, or the browser ends the mark first | Genuine earlier final precedes tap and applies once. Browser-driven end retires the original generation and a late local terminal makes no additional insertion. |
| Arm pending during typing and tap, then granted | One ordered sequence for authorized updates, complete pointer pair and genuine later terminal. Authority changes discard old pending work. |
| Stale end after fresh native start | The newer local word continues. Old updates and terminals stay retired. |
| Older peer, unsupported native route, or old document lacking the early listener | Established committed-text and ordinary press sequence stays in place on either negotiation hop. |

T7 verifies the exact background and desktop-native pair, including the fixture, an unchanged target, an explicit second tap and matched EN/JP compositions. iOS checks only qualified live-tap behavior and keeps older/fallback and already queued native calls in their existing scope.
