# Motion plans — Poshtiban PC (commit 9dc01af)

| # | Title | Severity | Status |
| --- | --- | --- | --- |
| 001 | Close the reduced-motion gaps (smooth scroll, pulsing dots) | HIGH | DONE (171cbb5) |
| 002 | Gate hover lifts and add press feedback | MEDIUM | DONE (e41bbe3) |
| 003 | FAQ accordion easing and mid-motion re-open | MEDIUM | DONE (63ca82d) |
| 004 | Toast timer bug and `transition: all` | MEDIUM | DONE (ed14e80, d212378) |
| 005 | AI drawer scrim fade and drawer curve | MEDIUM | DONE (809e3ee) |
| 006 | Soft entrance for modals and mobile menu | LOW | DONE (4253a40) |
| 007 | Easing token and cheaper online-dot pulse | LOW | DONE (7ee6e52, 5d20d94) |
| 008 | Portal: stop fading every card | LOW | DONE (87fded4) |

All eight are finished; the files are kept as a record. Line numbers in them are those of commit 9dc01af and have moved since.

Order used: 001, 004, 003, 002, 005, 006, 007, 008. 007 touches the same CSS lines as 002 and 005 (assets/site.css:1181, :84), so run 007 last. 001 and 002 both edit the reduced-motion block near assets/site.css:735: apply them one after the other, not in parallel.

Locked and out of scope: Persian font, blue gradient backgrounds, orange primary buttons, RTL, Persian digits; the get-help cards, remote steps and #slow-pc sections.
