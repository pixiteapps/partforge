# The forging animation: goo that turns into forges while you wait

Date: 2026-12-26. Status: approved by Scott, 2026-12-26.

Items marked **(my call)** were not discussed with Scott. Everything under
"What the person sees" that is not marked was chosen by Scott, on the live demo.

## Intent

After someone describes their first forge, the 3D stage is blank until the agent has
written the part and it has built. That is the longest wait in the product, at the
moment a new person is deciding whether it works. We fill it with a ball of goo in the
middle of the stage that keeps growing into real forges and melting back. It shows that
something is being made, and what kind of thing PartForge makes. When the person's own
first model is ready, the goo grows into it.

## Goals

- The stage is never blank while a new forge waits for its first model.
- Each shape ends as the exact forge, in its real colors, with no visible jump.
- The goo ends by becoming the person's own first model (Scott).
- The examples are random featured forges, so curating the featured shelf is all it takes
  to change them (Scott).

## Non-goals

- Animating agent edits, slider previews or the front page. See "Later work".
- Running once a forge has a model. Later builds keep today's "forging" pill.
- Dragging or clicking the goo.

## Anti-goals (a failure even if it technically works)

- Someone thinks an example is the model they asked for.
- The build itself runs slower because of the goo, or the ending feels like one more wait.
- A half-made shape reaches an export, a measurement or a picture the agent sees.

## What the person sees

One cycle, with the timings from the demo:

| Step | Seconds | What happens |
|---|---|---|
| Rest | 0.7 | A grey-blue ball, wobbling gently |
| Grow | 1.3 | Goo flows outwards along the forge, slightly too thick |
| Color | 0.9 | It slims to its true shape while the real colors fade in |
| Hold | 1.2 | The finished forge |
| Return | 2.2 | The same in reverse, back to the ball |

The model turns slowly throughout (0.25 radians a second). Shapes always pass through
the ball; going straight from one forge to another looked like floating shards.

**The forges (Scott):** a random order of the forges on the featured shelf, new each time,
with no repeats until all have shown. A forge is skipped if it has no saved preview, or if
its preview is over 1 MB or 200,000 triangles **(my call)**. On 2026-12-26 that left 21 of 24.

**The caption (my call):** a small line under the shape. It reads "Forging…" while the
ball or goo shows, and "Example: Planetary gear fidget" (the
forge's own title) from the start of Color to the end of
Hold. The word "Example" is there to meet the first anti-goal.

**When it starts:** the forge has no model yet and the agent is working on a turn. Before
the first message is sent the stage stays blank, as today.

**When it ends (my call):**

- *The part's code arrives.* The current shape melts back to the ball within 0.4 s and
  the ball keeps wobbling while the part builds. No new shape starts.
- *The whole first model is built.* The goo grows into it: the same Grow and Color steps,
  shortened to 0.9 s and 0.7 s, in the real viewer's own camera position. It then
  cross-fades to the real viewer over 0.2 s, when edge lines appear and the model can be
  used. That is about 2 seconds from built to usable, preparation included. No caption
  shows, because this one is theirs.
- *Skipping.* Any click, tap, scroll or key press on the stage cuts straight to the real
  model.
- *When it would be slow.* It uses a plain 0.3 s fade instead if the model is over 200,000
  triangles, if splitting its large ones makes over 350,000, if preparing it takes over
  0.7 s, or if the device is on the ball-only fallback below. It also fades if some pieces
  have been ready for 3 s while others are still building, so a large model is not kept
  hidden.
- *This is the first model that builds, not the end of the agent's turn.* The agent often
  keeps refining after that, and those updates appear as they do today.
- *The turn ends with no model, or the agent is waiting for an answer.* Melt to the ball
  within 0.4 s, then fade out over 0.3 s to today's blank stage. It starts again if the
  agent resumes and there is still no model.
- *A build fails while the agent is still working.* The usual case is that it tries again,
  so the goo starts cycling again and covers the broken attempt. The chat reports the
  failure, as today. If the turn then ends with no model, the goo fades and shows whatever
  today's viewer shows for that failure.
- *A failure or recovery panel appears.* The goo fades out over 0.3 s at once.

**Reduced motion:** a still ball with the "Forging…" caption. No shapes, wobble or turning,
and a plain fade to the finished model.

**Theme:** the goo sits on the stage's own light or dark background color. That background
is solid until the ending, so a broken attempt or empty toolbars never show
through the goo.

## Constraints from the code today

All partforge-cloud paths were read at `origin/main`, `dd7e54fec`.

- The 3D stage is a sandboxed iframe with an opaque origin. Before a model exists
  `mountManager.showEmpty()` leaves one empty `<div class="empty">`. Opening a forge whose
  saved code fails to build lands there too, so the sandbox cannot decide alone when to
  animate: the app must tell it.
- A build that fails **during a chat turn** is different: no panel is raised
  (`EditorScreen.jsx`, the `onApplyResult` comment), and the broken part stays mounted.
- An apply answers `ok` with `timedOut` after 45 seconds even if nothing has been drawn, so
  "the apply succeeded" does not mean "there is a model on screen".
- The app mounts with `progressiveBuild: true`, so finished pieces show before the rest.
- `apply()` replaces everything inside `#viewer` before it builds. The animation has to
  survive that, so it cannot live inside `#viewer`.
- When the scaffold appears, the settings rail takes the right side and the stage gets
  narrower. On a phone the chat sheet covers the lower part.
- The "forging" pill is centred on the stage, exactly where the goo is.
- The viewer is parked when it is covered or the tab is hidden, and must then do no work.
- partforge parts can already use helpers called `goo`, `gooWeb` and so on
  (`partforge/organic`). This feature is named **morph** in code to stay clear of them.

## Approaches considered

**A. Goo field, then the real mesh (chosen by Scott on the demo).** The browser measures
each forge into a small grid of distances to its surface. It blends a ball into a slightly
fattened version of the forge, then hands over to the real mesh puffed out to the same
thickness, which slims down. Looks like something being formed, and works for any shape.
Costs a little preparation per forge and some processing each frame.

**B. Unfold.** The finished mesh starts folded inside the ball and pushes out. No
preparation and almost no processing. Scott preferred the look of A.

**C. A pre-recorded video.** Cheapest to run. Rejected: it needs a version per theme, and
it could never grow into the person's own model.

For where the code lives, the engine goes in **partforge** and the decision of when to
play it in **partforge-cloud**. Building it all in the cloud would be quicker once, but
the later work needs the same engine beside partforge's own viewer.

## Design

### 1. partforge: preparing a shape

This runs in a web worker, in the browser, from an ordinary mesh. Nothing is baked ahead
of time and no new kind of file is stored.

- Centre the model on its bounding box and scale it so the longest half-side is 1.
- Measure signed distance to the surface (negative inside any of the pieces) on a 64³ grid
  spanning ±1.15 on each axis, clamped to ±0.4. It is exact within 0.09 of the surface and
  approximate beyond, which is all the goo needs.

The spike's `morph-spike/fast-field.mjs` does this. Measured in Node on Scott's Mac:

| Forges | Time |
|---|---|
| The four in the demo | 0.11–0.26 s typical, 0.8 s worst first run |
| 21 featured forges within the limits | 0.07–0.59 s, most under 0.3 s |
| The one over the limits (614,000 triangles) | 1.7 s |

It matches the slow version the demo was made with: at most 0.01% of the points near the
surface fell on the wrong side. These times cover only the distance grid, not the sealing
and puffing below, and phones will be slower. Timing the whole preparation, on a phone too,
is the first task of the build, along with checking by eye that the goo looks the same on
this grid as in the demo. The 0.7 s cut-off protects people either way.

### 2. partforge: the player

New entry point `partforge/morph`:

```js
const morph = mountMorph(element, {
  nextShape(),                // resolves to { name, glb }, or null when there are no more
  onShape(name | null) {},    // a name from Color to the end of Hold, else null
});
morph.setActive(bool);        // false: stop all work, keep the pose
morph.settle();               // melt to the ball within 0.4 s, start no more shapes
morph.resume();               // start cycling again
morph.become(target);         // grow into the person's model, then dispose; resolves when done
morph.finish();               // plain fade over 0.3 s, dispose; resolves when done
morph.dispose();
```

`target` is a snapshot the live viewer hands out: the posed meshes and colors on screen,
its camera and projection, and the stage area. The main viewer needs one new read-only
call for that. While becoming, the goo draws in that camera, so the last frame and the
real viewer line up. `become` falls back to `finish` by the rules above.

**The person's view** (asked for by Scott after the first build). While the goo plays, a
drag turns it, a pinch or the wheel zooms it (half to twice the distance), and two fingers
or the right button move it, with its middle always in the area. It turns and zooms about
the shape itself, moved or not. They are the main viewer's own gestures.
The slow turn waits while a pointer is down. The view stays through every shape and
`settle()`. `become()` takes the gestures away, and its Grow step goes from the person's
view to the live viewer's camera, so the hand-over is as exact as without one. Under
reduced motion the gestures work on the still ball, with no gliding.

The player owns its canvas and draws nothing else. It is a separate module from the main
viewer and never changes one, which is what keeps half-made shapes out of exports, measuring and
captures. Text, layout and the choice of forges belong to the host. It reads
`prefers-reduced-motion` itself and then draws only a still ball, loading no shapes.

**How a frame is made** (`k` runs 0 to 1 over Grow; distances are in model units):

1. *Prepare each shape once.*
   - `FAT = 0.05`. The goo grows the forge this much too thick. It must stay
     above half a grid cell's diagonal (0.032 at 64³), so no wall is too thin for the grid
     to hold; a different grid size needs a different value.
   - A *sealed* copy of the field: openings narrower than 0.3 are closed and hollows are
     filled with their true depth from the outside. Without it a half-grown box shows its
     empty inside through slits. A blurred copy of that is used for the melting ball.
   - For every point of the grid, its *way*: how far the goo goes from the middle to get
     there. It is the plain distance wherever a ball growing from the middle gets to the
     point through the sealed forge. In a thin box or a crate, whose middle is empty air,
     such a ball would meet each wall at a spot of its own, as separate islands. There a
     point waits for the goo to come through the forge from the wall nearest the middle.
     Where that wall is within the ball, as in a pot, the goo starts on all of the wall
     about as near, so it grows evenly all round. Each separate piece of a forge starts at
     its own nearest point. No way is longer than 1.8, so all of the forge shows by the end.
   - For every vertex of the real mesh, its *puffed* position and normal: move `FAT` along
     the vertex's averaged normal, then step along the field onto the fattened surface.
     Vertices that share a position move together so no cracks open. Large triangles are
     split first (longest edge 0.14). A forge that would end with over 350,000 is refused
     before any other work: an example is skipped, and the ending is a plain fade. Handing
     that many to the graphics card holds up the page for about 40 ms on Scott's Mac, and
     the featured forges reach 240,000.
   - The forge's middle is the area-weighted centre of its surface, not its bounding box.
     The ball sits on that point, and the model slides so the ball starts mid-stage.
2. *Grow.* The surface is the smooth union of two fields: the ball melting into the
   blurred forge, and the sealed forge as far as the ways are shorter than a reach that
   grows from 0.4 to 1.9. This is what makes thin blades flow outwards instead of popping in
   late. Goo that is one piece at the end is one piece all along: the ball also moves from
   the middle to a far nearest wall, or half of the way to a near one, by `k = 0.6`, so it
   does not lose touch as it melts, and the melting may not show a thick part far ahead of
   the reach. Where no piece is over half of the forge, the ball stays in the middle if any
   piece is well within it there, and else goes to the nearest one. One exception is
   accepted: a drop of a few cells can form between the ball and a wall just before they
   meet, one grid point off, for a few frames (seen in made-up tubes, pots and cubes of
   thin bars, in no real forge).
   The sealed field eases to the true one as `k⁵`, so real openings are back before the
   hand-over. The wobble must fade out smoothly away from the ball's surface or it leaves
   pits.
3. *Color.* The real mesh appears in its puffed position, in the goo's color, exactly under
   the goo. It slims to true size while its colors blend in evenly over the whole step. The
   goo keeps shrinking with it and fades off over the first 45%, so small holes open softly.
4. *Return* is steps 3 and 2 backwards.

The spike's `morph-spike/main.js` is a working reference for all of this, including the
constants (it reads a baked grid where the product measures one). It is a reference, not a starting point to copy: it has no tests, holds every
shape in memory and rebuilds its page from embedded data.

**Look:** the ball is `0x7fa0bd`, as in the demo Scott approved. partforge's default part
color is a little lighter (`0x9fb4cc`); keeping the approved one is **my call**. Forges use the colors in their preview file. No edge lines, as in the demo.

**Loading.** The ball needs no files and shows first. Shapes load one at a time, the next
during the current one's Hold. If one is late, the ball keeps wobbling; if one fails, it is
skipped. At most two prepared shapes are held at once.

**Speed.** On Scott's Mac the demo took about 2–7 ms a frame and held 60 frames a second.
Phones are untested. So:

- Preparing a shape must not block the page for more than 50 ms at a time. It must also
  not compete with the build: no example is prepared once the part's code has arrived.
- If Grow frames average over 12 ms of processing on a device, finish the current shape
  and show only the wobbling ball from then on **(my call)**.
- No goo processing during Rest and Hold beyond what those steps need.
- If WebGL is unavailable, `mountMorph` throws and the host carries on without it.

### 3. partforge-cloud: the shapes

- The list is the featured shelf the app already reads (`GET /api/parts?scope=featured`),
  shuffled in the browser.
- Each shape is that forge's existing public preview (`GET /api/part-mesh`). Those are
  mostly 20–600 KB. They load one at a time, so a 30-second wait downloads about five.
- The sandbox asks for the next shape and the app answers with its name and bytes, the way
  the font picker already works. The sandbox has no sign-in and should not fetch them itself.
- If the list or a preview fails to load, the ball keeps wobbling and the next is tried.

### 4. partforge-cloud: when it plays

The app sends one new sticky message, `setWaiting(active)`, alongside `setHostForging`.
`active` is true when all of these hold:

- the forge had no code when it was opened (its tree is null or the old starter part), and
  no geometry has been drawn since. "Drawn" comes from the sandbox, not from an apply's
  `ok`, so a build past 45 seconds keeps its goo;
- an agent's turn is running, including tool calls, and is not parked on a question. A turn
  running on the server or in another tab counts too **(my call)**: that is what someone
  sees after switching away on a phone and coming back. `ChatPane` reports this tab's turn
  as `turnLive` and a followed one through `locked`; an archived chat is also `locked` and
  must not count;
- no build-failure or recovery panel is up.

The app knows nothing about shapes or timing beyond delivering the files. The sandbox does
the rest:

- `setWaiting(true)` mounts the morph in a layer that is a sibling of `#viewer`, drawn over
  it. Only the player's canvas takes the pointer, to turn the goo, until the ending. The
  caption is part of this layer.
- The layer follows the visible stage: the area left of the rail and above the phone
  sheet. When that area changes, the shape glides to the new centre in 0.2 s.
- An `apply()` that gets past loading the source calls `settle()`. Once every piece is
  drawn underneath it calls `become()` and reports "drawn" to the app.
- If the apply fails with nothing drawn and `active` is still true, it calls `resume()`.
- If the apply times out with nothing drawn, the ball stays, wobbling, until the
  model is drawn or the build reports an error.
- `setWaiting(false)` with no build still running settles, then finishes. With one running,
  the ball stays until that build draws or fails.
- Reporting "drawn" turns `active` false. A `setWaiting(false)` that arrives during
  `become()` is ignored, so it never cuts the ending short.
- A click, tap, scroll or key press during the ending disposes it and reaches the viewer.
  Gestures that were already moving the goo do neither: a scroll until it pauses for
  0.2 s, and drags or pinches that follow one another within 0.6 s.
- Switching to another forge disposes it at once.
- Parking the viewer calls `setActive(false)`.
- The "forging" pill is hidden while the layer is up. If the morph cannot start, the pill
  behaves as it does today.
- The layer is hidden from screen readers. The chat already announces progress.

The module and files load only on the first `setWaiting(true)`, so opening an existing
forge costs nothing.

## Testing

**partforge:** the same meshes always give the same grid; the grid is right on simple solids
with known distances, on overlapping pieces and on hollow parts; the puffed mesh sits
within half a grid cell of the goo surface at hand-over, on the four demo forges, except
in inside corners and openings the goo closes, where it lies deeper and stays hidden; the last
Color frame equals the real mesh; the last `become` frame lines up with the live viewer to
within a pixel; every fallback rule leads to a plain fade; `settle` from every step reaches
the ball within 0.4 s; `dispose` at any moment leaves no canvas, worker, timer or WebGL
context.

**partforge-cloud:** the start and stop rules above, one test each, including a failed
first build that is retried, a build past 45 seconds, a model that arrives in pieces, a
turn followed from another tab, a question from the agent, switching forges mid-shape and a
parked viewer. A
browser test that the goo is gone and the pill is back to normal after the first build,
and that the agent's first screenshot contains only the real model.

**By eye, before release:** contact sheets of every featured forge through Grow and Color, in
light and dark, and a run on a real iPhone and a mid-range Android phone.

## Done when

- A new forge shows the goo from the first message to the first model, on desktop and phone.
- The first model builds as fast as before, and is usable within 2.5 seconds of being
  built. Today's timing sample (`useFirstGeometryBeacon`) only
  covers reopening a forge that already has code, so nothing measures this yet. A small
  pull request first adds a sample from "first code sent to the viewer" to "model
  built" on a new forge, and collects a week before the goo ships.
- Scott has watched it on his phone and is happy with it.

## Order of work

1. partforge-cloud: the timing sample, so a baseline builds up while step 2 is made.
2. partforge: shape preparation, player, the viewer snapshot, types, a section in the README, version bump. It publishes on
   merge.
3. partforge-cloud: dependency bump, featured shapes, the message, the layer.

Each is one pull request. There is no experiment or flag **(my call)**; removing the
`setWaiting` call turns it off.

## Later work, not designed here

Each gets its own design. The findings are from the spike.

- **Slider previews and the front page.** These slide each vertex from start to end. 10 of
  19 settings tested matched every vertex exactly; twists need a few positions in between;
  changes in count, such as blades, need whole meshes. Files were about 5 to 7 times
  smaller than storing nine meshes.
- **Agent edits.** Piece by piece: unchanged pieces stay, moved ones glide, changed ones
  dissolve. Every edit rebuilds the whole viewer today, so the old meshes must be carried
  across.

These will share this design's rule that animation is a separate layer that ends on the
exact mesh. A common player for all of them should be drawn out when the second one is
built, not guessed at now.

## Left to the builder

Module layout, the exact form of the viewer snapshot, message validation and caption styling
(within the app's existing type and colors).
