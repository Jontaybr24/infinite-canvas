# Free roam and Spaces: design

Status: approved by the owner on December 31, 2026.
"Owner" is the owner of the site. Points marked **(call)** are proposals the owner has not commented on.

## 1. Why

- The owner wants to fly through the volume freely again.
- Spaces as they are (v1.5.0) reserve a part of the shared faces, so they stay mixed with everybody's drawings. A space should be separate, so that it costs nobody else anything.
- Storage goes to the people who use the site most, and one canvas with all its spaces stays within 1 GB on the owner's computer.

**Must not happen:** drawings lost because of a limit; a space that hides somebody's drawing; one person using up the room of others; a server that slows down or runs out of memory because many spaces exist.

**Not part of this:** selling room, chat, private spaces that others cannot see, moving drawings from a canvas into a space.

## 2. Free roam ("Fly")

The corner switch becomes `Face | Free | Fly`.

- **Fly** detaches the camera: it goes anywhere, through the volume and out the other side, and looks any way. Free keeps turning around the middle.
- **Mouse and keys:** drag looks around; `W A S D` or arrows fly; `E` / `Q` up and down; wheel flies forward and back; `Shift` is faster; `F` lands on the nearest face; `0` returns to the middle.
- **Touch:** one finger looks, two fingers move, pinch flies forward and back.
- With the 3D brush on, dragging paints, and `Shift` and `Ctrl` choose its axes as everywhere else. The right button looks around.
- It uses the picture and perspective of v1.6.0, so drawings sit at the same depth as in Free. Share links keep the camera.
- Reduced motion: no gliding after a key is let go.

## 3. Spaces

### What a space is
A small working copy of a shape, with canvases of its own: every face, and its own air for the 3D brush. Inside it has its own X, Y, Z from 0, 0, 0 and the whole zoom range. All tools and views work as on the main shapes.

### Placing
- "My Spaces" in the menu shows the spaces a person has and the next unlock. Placing shows the shape under the pointer, green where it fits and red where it does not. "Next Free Spot" stays.
- A space sits on one face, at X, Y and a zoom of 0 or more. In Free and Fly it floats at the depth of that zoom.
- It fits when no drawing of about its own size or smaller touches it. Paint drawn more than 3 zoom steps further out counts as background **(call)**; otherwise one huge stroke would block everything under it.
- The middle of every face stays free for everybody, as today.
- Afterward nobody can draw across a space from outside.
- Its owner can move it at any time. Only the place changes, not the drawings.

### Going in and out
- Click it, or zoom into it: it grows until it surrounds the person. Zooming out past the end leaves it.
- The top bar shows the way back: `Canvas > Jon's Cube > Mia's Flat`.
- From outside it is a small shape with the largest drawings on its faces. Under 40 px it is only an outline. At most 12 are painted in detail at once.
- Share links open the space directly.

### Who may do what
| | Look | Draw | Erase | Place a space inside |
|---|---|---|---|---|
| Owner of the space | yes | yes | everything | yes |
| Whitelist | yes | yes | everything **(call: as today)** | yes |
| Everybody, space is public | yes | yes | only their own, 10 minutes | yes, with an account |
| Everybody else | yes | no | no | no |

- A space inside another belongs only to its own owner. The outer owner cannot draw in it or erase there, but can send it out. It then goes back to its owner's list with everything in it.
- Making a space private again, or taking somebody off the whitelist, keeps what is there and stops new drawings.
- Spaces can lie inside each other up to 5 deep **(call)**.
- Safe Mode, reports and moderators work inside spaces as everywhere. Moderators can enter every space.
- When the canvas closes, its spaces close with it and stay visible in the Gallery.

## 4. Unlocks

- One space per shape and canvas, in this order: Flat (free), Tetrahedron, Cube, Octahedron, Dodecahedron, Icosahedron.
- A new canvas starts from the beginning **(call)**, because its storage does too.
- **Progress** = ink on the shared canvas + 2 x ink in one's own spaces. Undone and erased marks do not count.
- **Price** = 500,000 x faces of the next shape x (1 + empty faces / all faces of one's spaces). A face counts as empty below 20,000 ink.

| Next shape | All faces used | All faces empty |
|---|---|---|
| Tetrahedron | 2 million | 4 million |
| Cube | 3 million | 6 million |
| Octahedron | 4 million | 8 million |
| Dodecahedron | 6 million | 12 million |
| Icosahedron | 10 million | 20 million |

The price is paid from the progress, so all five cost 25 million in total. An average mark on the live site is about 2,100 ink, so the Tetrahedron takes about 940 marks on the shared canvas, or 470 in one's own space.
An unlock is never taken away. Prices are kept in the config.

## 5. Storage: 1 GB for one canvas with all its spaces

| Part | Room |
|---|---|
| Shared canvas, all shapes | 300 MB |
| Spaces | 700 MB |

- Room means real bytes on the disk, including indexes. Today's limit counts about 40% of them.
- **Guaranteed:** 2 MB per account with a space, for all its spaces together. That is 350 accounts if all of them fill it; most will use far less.
- **Growing:** beyond 2 MB, an account may take its share of half the room that is neither used nor guaranteed, up to 50 MB. The share gets smaller as more people come. Nothing already drawn is touched; one just cannot add more until there is room.
- **Quiet accounts:** after 90 days without a visit, the unused part of the guarantee is lent out. The drawings stay.
- If not even 2 MB are left for one more account, new first spaces and unlocks pause with a clear message, and the owner sees it on the dashboard well before (at 80%).
- **Who pays:** marks by the owner and the whitelist count toward the owner of the space. Marks by strangers in a public space count toward the shared 300 MB, so nobody can fill up somebody else's room. A space inside another counts toward its own owner.
- Giving a space back frees its room after 10 minutes, so that it can still be undone.

**Using it well**
- Leaner marks: old marks are packed 256 at a time. Measured on a copy of the live database: about 57 bytes per mark instead of 340, and every line keeps its exact shape. 1 GB then holds about 18 million marks.
- Marks in spaces need no separate position index: such a sheet is small enough to be read whole.
- A face takes no room until something is drawn on it.

**Memory:** the server keeps only sheets in use, at most 400 MB, and drops the ones not looked at for longest. Many spaces that nobody looks at cost nothing but disk.

**Beyond one canvas:** every finished canvas keeps its own up to 1 GB, and each backup is a full copy. Before a backup the server checks for free disk space, and it keeps the newest 3 **(call)**.

## 6. Ink

- **Shared canvas and public spaces of others:** a fixed amount per hour for all (15 million, ten times one tank of today) is divided by the average number of people drawing per hour over the last 7 days. Everybody gets between 300,000 and 3 million an hour. The limits per day move along with it.
- **Own spaces and whitelist:** no ink and no daily limit. Only the storage of section 5 and the technical limit of 4 marks a second.
- The ink meter shows storage instead of ink there: `1.3 of 4.2 MB`.

## 7. Approaches considered

1. **A tree of sheets of its own for every space (chosen).** Tiles, volume, brush, Safe Mode and moderation already work on such a tree, so they work inside a space unchanged. Costs: every place that asks "which canvas is this?" has to learn about spaces.
2. **Reserved areas on the shared faces (today).** Little work, but it stays mixed with other drawings, and that is what the owner wants to get rid of.
3. **One database file per space.** Cleanly separated and easy to delete, but thousands of files, no changes across files in one step, and harder backups.

For full storage the owner chose the growing allowance (A) over first come, first served (B) and packing away quiet spaces (C).

## 8. How it is built

- New table `spaces`: canvas, owner, shape, the sheet it lies on, x, y, z, public or not, background, used bytes. New table `space_members`. New column `canvases.space_id`; the sheets of a space are `canvases` rows as they are for shapes today. The index for one sheet per face includes `space_id`.
- One function answers "may this person draw here, and who pays?". Every write goes through it: draw, undo, erase, restore, place.
- Ink and used bytes are counted in the same transaction as the mark, and checked against the marks at start-up.
- The claims of v1.5.0 go: table, routes, screens and tests, replaced by those for spaces. The live site has no claims. If there are some at the update, their drawings stay as ordinary ones.
- A backup is taken before the change to the database.

**Tests that must exist:** all rows of the table in section 3, also for nested spaces and after a change of the whitelist; strangers cannot use up an owner's room; the guarantee holds with many accounts drawing at once; limits never delete anything; no space on top of a drawing; memory stays under its limit with 5,000 spaces; a canvas at 1 GB starts, answers and is backed up.

## 9. Order

Each step is a version of its own and can be used by itself.

1. **v1.6.0** (main thread, under way): depth, seamless turns, no walls for the brush
2. **v1.7.0:** 3D brush with X, Y, Z (finished, waits for step 1)
3. **v1.8.0:** Fly
4. **v1.9.0:** leaner marks, memory limit, storage counted in real bytes
5. **v2.0.0:** Spaces, with the free Flat one
6. **v2.1.0:** unlocks, growing allowance, shared ink
