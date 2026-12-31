# Keep the spark in the whirl

This guide is for operators who need to understand or reproduce the visual check described in [the dashboard guide](WEB.md#verification)

## Play and design

A field of bright neon dots fills a square that is nearly as wide as a phone and up to 400 CSS pixels on larger screens. In its middle some of the dots turn together as a whirl, and a glowing spark lies in it. Once the spark is taken, the whirl wanders off. It gathers speed, slows down and turns about every three quarters of a second, and the spark has to stay in it

- **Inside:** The spark's light grows. A full light needs 12 seconds from where it starts, and a full ring around the spark passes the check
- **Outside:** The light drains more than five times as fast as it grows. With the next answer of the server, which is asked every 400 milliseconds, the ring turns amber, breaks into pieces and shrinks, so its color is not the only sign. A phone that can vibrate gives a short tap. Light that is left can be won back by returning
- **Out:** With no light left the try is over. The field dims, and the edge of the whirl appears where it had gone

The whirl's edge is drawn while the field waits, because its place there is the same for everyone, and it fades in the first moment of a ride. From then on only the motion shows the whirl. The spark's glow and trail lie under the dots, so they never cover the whirl. One sentence before the start says what to do and by what, so reading it takes nothing off the time. After that the page says "Keep the spark in the whirl"

| Input | How it moves the spark |
| --- | --- |
| Mouse | One click takes the spark, and it follows without the button held |
| Finger | The spark moves as the finger moves, wherever that touches the field. A finger set down on the spark first pulls out a leash of 60 CSS pixels, so it covers neither the spark nor the whirl. Touch screens show a grip at the end of the leash |
| Pen | As the mouse, for as long as it touches |
| Arrow keys | Eight directions at 64 grid units per second. The field has the focus from the start |

The field takes the width of a narrow phone and never more height than the screen has, so a zoomed page still shows all of it

## What the page learns

The backend keeps a private 128-bit seed and which field of it was chosen, and draws everything from them in [motionCaptcha.ts](../projects/backend/convex/motionCaptcha.ts). The [browser canvas](../projects/web/src/motion-canvas.tsx) draws the dots it is sent and reports where the spark was. It holds no function that knows or finds the whirl

The page needs to show whether the spark is still inside, and each way to do that gives something away. Three were compared:

| Way | What it gives away |
| --- | --- |
| Send the whirl's place, also hidden or for one moment only | Everything a script needs, without looking at the dots |
| Let the page find the whirl from the dots | Nothing new, but the page would carry a finished solver, and a verdict of its own that can differ from the server's |
| Ask the server while playing | One number for each check |

The last one is used, with this budget:

- The server answers a check only when it covers at least 400 milliseconds of the ride, so at most two and a half times a second
- The answer is the light, rounded to hundredths, and the next piece of motion. It never holds a place, a direction or a distance
- Motion is handed out up to 1.5 seconds past the last checked moment. Where the whirl goes later is not in the browser yet, so a recording cannot be solved ahead of the ride
- When a try ends, the answer also says where the whirl was. Every try has a way of its own, so that helps with nothing that follows

A player without eyes who knows this code can still use the light to feel for the whirl. [The evaluation](#evaluation) measures how far that gets

## No trace in one frame

The field has two layers of dots. The water fills the square with 380 dots on average, each drifting on a small circle of its own at 7 to 20 grid units per second. The whirl is a disc of 34 units radius that covers the water under it and holds dots of its own, about 21 on average, which turn around its middle once in two seconds

Both layers are Poisson fields of the same density, and moving or turning such a field leaves it one. So every single frame is an even Poisson field wherever the whirl is, and a screenshot holds nothing about its place. All dots share their size and palette, a frame's dots are sent sorted by place, and nothing on the canvas trails or blurs except the spark's own path

The waiting field repeats every 120 frames at 30 frames per second without a seam, and a ride goes on from the frame it was taken at

## Server check

Coordinates use a 256-unit square, so one grid unit is 1.3 CSS pixels on a small phone and 1.6 on a larger screen. Every check is decided by where the whirl was at that moment, at least every 25 milliseconds, on the straight line between two samples

| Check | Bound |
| --- | --- |
| Inside | The spark's middle at most 34 grid units from the whirl's, which is anywhere up to its edge |
| Light | Starts at a quarter, which the ring shows once the spark is taken, fills from nothing in 16 seconds inside and empties from full in 2.8 seconds outside |
| Clock | No sample from a moment that has not come yet by the server's clock |
| Pauses | At most 20 seconds behind the server's clock over the whole ride, for a slow connection or a look at the staff's help |
| Length | A ride ends after 25 seconds without a full light |
| Speed | At most 180 grid units per second between samples. The page moves the spark at up to 150 |
| Sampling | A sample every 50 milliseconds, with no gap over 250 |
| Size | 1 to 40 samples in a check, with finite in-bounds coordinates and strictly increasing whole milliseconds |

One Start sets a deadline of two minutes and allows three tries. After the last one the member gets the next link five minutes after that start, and the page counts the wait down. A try counts when it begins, so a reload or a closed page uses it up. A check that got lost is sent again with the same samples, which count once. Malformed requests change nothing. Reloading, retrying or opening staff assistance does not extend the deadline

The state of a running ride is kept with the website session and not with the link, since it changes several times a second. A won ride checks the server's settings and the rules message again before it counts

A page that was open during an update from the earlier check asks to be reloaded. The link stays usable, and no try is used up by it

The whirl's way is drawn from the seed again at every check, so a change of `moveWhirl` or `whirlWay` would move it under a running ride. Sizes, colors and the rules of the light can change without that, and a check started before such an update can be finished after it

## Evaluation

From `projects/`, run:

```powershell
pnpm --filter @neonflux/backend run captcha:screenshots 200
```

The command first attacks screenshots and then plays that many links with simulated players. It creates a new directory under `projects/web/.local/` with eight example PNG frames and `report.json`, which holds each rate with its 95% Wilson interval, and never overwrites an existing one. It fails when a screenshot attack beats chance by three standard errors, when a blind player's interval lies above 1%, when the interval of the people below lies under 98%, or when a control stops working. The careless one and the two with weak sight have lower bounds of 95%, 93% and 75%

### Screenshots

[The evaluation](../projects/backend/scripts/motion-screenshot-eval.ts) renders single frames with the canvas's pixel geometry and lets density, brightness and edge attacks choose between eight places the whirl could be. Chance is 12.5%. A planted patch and two consecutive frames are positive controls

| Attack on 4,200 screenshots | Found the whirl |
| --- | --- |
| Density | 12.3% (11.3 to 13.3) |
| Brightness | 12.6% (11.6 to 13.6) |
| Edges | 12.2% (11.3 to 13.3) |
| Control: A planted patch | 91.5% (90.6 to 92.3) |
| Control: Two consecutive frames | 94.0% (93.2 to 94.6) |

### Players

[The simulated players](../projects/backend/scripts/motion-play-eval.ts) ride real ways through the backend's own check, with three tries for each link. The numbers are from 1,000 links each

People see the whirl late, are off by an error that wanders, and move with a hand or keys that lag too. The errors are standard deviations in each direction, in grid units

| Person | Error, delay | Let in | Median time |
| --- | --- | --- | --- |
| Steady | 5 units, 0.2 s | 100% | 12 s |
| Ordinary | 7 units, 0.26 s | 100% | 12 s |
| Finger | 9 units, 0.28 s | 100% | 12 s |
| Arrow keys | 6 units, 0.3 s | 100% | 12 s |
| Strong tremor, a shake of 7 units in each direction | 8 units, 0.3 s | 100%, with 99.9% of the tries | 12 s |
| Slow device | 7 units, 0.42 s | 100% | 12 s |
| Careless, reacts only after 1.2 s | 10 units, 0.32 s | 100%, with 96.8% of the tries | 13 s |
| Weak sight | 11 units, 0.36 s | 99.9%, with 83.9% of the tries | 15 s |
| Weak sight and a strong tremor, a shake of 8 units | 11 units, 0.36 s | 95.0%, with 63.5% of the tries | 17 s |

Blind players see no dots:

| Player | Let in |
| --- | --- |
| A resting spark | 1 of 1,000 |
| A straight drag, a circle, the path of the earlier check, or riding along just outside the whirl | None of 1,000 each |
| The way of another ride | None of 1,000 |
| Feeling its way by the light | 14 of 5,000, 0.28% (0.17 to 0.47), with 0.09% of the tries |

The last one is the strongest that was found. It knows this code, keeps a thousand whirls that fit the light it was told so far, and holds the spark where most of them will be in the next moment

## Photosensitivity

Before serving a field, the generator bounds how many dots any 341 by 256 pixel view can hold at every size from half a device pixel for each grid unit to 6.25, which is a field of 1,600 device pixels. That covers phones with four device pixels for each CSS pixel and pages zoomed to 500%, where the field stays narrower. Any two frames plus twice the area of the spark at its brightest must cover at most 25% of the view. All the water of the busiest frame, also the part the whirl would cover, and every dot of the whirl count for each of the two. So the bound holds for every ride through the field, wherever the whirl goes, and nothing has to be drawn or counted while someone plays. A field that fails is drawn again from the same seed, which about 2 of 100 needed. Real rides use at most about three quarters of the budget

This happens in the action that starts the check. Choosing a field takes about 55 ms on a developer's computer. Convex stops a query or mutation after one second and took about 12 times as long, so a check that begins or goes on draws only the motion it hands out

A dot is as large as that bound allows: About three grid units on a plain screen, nine device pixels on a sharp phone, and less again on a strongly zoomed page. Every dot color has a contrast of about 12 to 1 with the field, and none is saturated red. The light grows and shrinks over seconds, the field dims once in about half a second when a try ends, and nothing blinks

Playback pauses while staff assistance is open and ends when the deadline passes. The soft motion and the conservative area guard are designed to stay below the WCAG 2.3.1 [general and red flash thresholds](https://www.w3.org/WAI/WCAG22/Understanding/three-flashes-or-below-threshold.html)

This is an automated bound, not a clinical guarantee. No professional analyzer such as PEAT or Harding was run. Magnification beyond browser zoom can enlarge the field beyond the checked sizes, so staff assistance remains available

With reduced motion, by the system or by the page's own setting, the dots still move, since the check is made of motion. The page says so before Start and offers the staff's decision beside it, and the spark's trail, its bloom and the vibration are left out

## Threat model and limits

The check targets someone who tries to pass from a screenshot, by guessing, by sending a path from another check, or by a recording solved in peace

It does not stop a script that reads the dots as they arrive, finds what turns together and steers after it at once. Neither client timings nor a followed whirl prove a human. The evaluation's second control shows that two consecutive frames are enough to find the whirl. A server that wants another hurdle against automated browsers can also ask Cloudflare Turnstile, as [the dashboard guide](WEB.md#verification) describes

The issue limits plus the web server's volatile server-local HMAC velocity guard (3 distinct sessions per 15 minutes per server, rotating 24-hour in-memory secret, zero raw IP persistence) bound repeated links and direct burst starts to staff review (`!verify review`)

The people in the evaluation are models. Human usability, real cameras and displays, and external solvers remain untested. People with motion-perception differences, vestibular conditions, motion sensitivity or difficulty using pointer and keyboard input may need staff assistance
