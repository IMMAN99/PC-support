# Motion plans — Poshtiban PC (commit 9dc01af)

| # | Title | Severity | Status |
| --- | --- | --- | --- |
| 001 | Close the reduced-motion gaps (smooth scroll, pulsing dots) | HIGH | TODO |
| 002 | Gate hover lifts and add press feedback | MEDIUM | TODO |
| 003 | FAQ accordion easing and mid-motion re-open | MEDIUM | TODO |
| 004 | Toast timer bug and `transition: all` | MEDIUM | TODO |
| 005 | AI drawer scrim fade and drawer curve | MEDIUM | TODO |
| 006 | Soft entrance for modals and mobile menu | LOW | TODO |
| 007 | Easing token and cheaper online-dot pulse | LOW | TODO |
| 008 | Portal: stop fading every card | LOW | TODO |

Order: 001, 004, 003, 002, 005, 006, 007, 008. 007 touches the same CSS lines as 002 and 005 (assets/site.css:1181, :84), so run 007 last. 001 and 002 both edit the reduced-motion block near assets/site.css:735: apply them one after the other, not in parallel.

Locked and out of scope: Persian font, blue gradient backgrounds, orange primary buttons, RTL, Persian digits; the get-help cards, remote steps and #slow-pc sections.
