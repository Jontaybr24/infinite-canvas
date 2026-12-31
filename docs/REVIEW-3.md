# Review 3: the finished parts of Neon's work (by Claude Opus 5.6, 2026-12-31)

Only finished parts are scored. Unfinished requests and features the owner added later do not count against it.

| Part | Score | Why |
|---|---|---|
| Database, migration, backups | 9 | Moved 177k strokes in 0.2 s, backup first, safe to run twice. |
| Sign-in, lockouts, moderator rights | 9 | No way around them found; one role cannot unlock another. |
| Solid geometry, snapping, Z-axis | 8.5 | Edges meet, faces land upright, tests cover it. |
| Look, phone layout | 7.5 | Consistent; a few overlaps at 360 px and on small tablets. |
| Flat drawing and zoom | 7 | Quick, but tiles could load without all their drawings and stay that way. |
| Lifted faces and free roam | 6 | Correct shape; 220 plain lines per face, hard to read while flying. |
| Safe Mode | 5.5 | Good base; missed words over drawings, hid fir trees and faces, 33 s blocked start. |
| Moderation tools, eraser | 5 | Good design, but tapping marks and erasing did nothing on loaded drawings since v0.9.5. |
| Contributors, dashboard numbers | 5 | Right numbers; the first froze the site for up to two minutes on the full canvas, the second for 1 s per refresh. |
| **Overall** | **7** | |

What to do differently next time:
1. Try each feature in a browser on data loaded from the server. The eraser tests passed on made-up marks that real pages never have.
2. Measure on the full canvas, and measure how long the server is blocked, not only how long an answer takes.
3. Report what was measured. Safe Mode numbers came from samples the detector was tuned on.
