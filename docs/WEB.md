# Run the dashboard

This guide is for operators running NeonFlux's website next to an existing bot and Convex deployment. The website is a dark-only dashboard for server settings, private moderation cases, the member role picker and the browser side of verification. The public homepage, feature pages and docs are a [separate static site](#public-site). Cloudflare Workers, the published GHCR container image (`ghcr.io/neontechspace/neonflux-dashboard`) and source-checkout Node builds are supported

## Set up the website

For complete beginner walkthroughs covering Docker Compose, Portainer Stacks and Cloudflare Workers alongside Convex Cloud and Railway, see [the self-hosting guide](SELF_HOSTING.md)

1. Use the Node version in [the Node version file](../projects/.node-version) and the pnpm version in [the workspace manifest](../projects/package.json), then run `pnpm install --frozen-lockfile` from `projects/`
2. Copy [the web environment example](../projects/web/.env.example) to `projects/web/.env`. Set the Fluxer application's client secret, the Convex deployment URL, a random `WEB_SESSION_SECRET` of at least 32 bytes (generated with `openssl rand -hex 32` or `node -e 'console.log(crypto.randomBytes(32).toString("hex"))'`) and optionally the public `TURNSTILE_SITE_KEY`
3. Register `http://localhost:3000/auth/fluxer/callback` (or `https://<dashboard-domain>/auth/fluxer/callback` for public hosting) in the application's OAuth settings
4. In the Convex environment (**Settings -> Environment Variables** in Convex Cloud or the self-hosted Convex admin dashboard), set `FLUXER_CLIENT_ID` to the application ID, `NEONFLUX_WEBSITE_URL=http://localhost:3000` (or the public HTTPS origin), a random 64-character hex `NEONFLUX_SESSION_ENCRYPTION_KEY` and `TURNSTILE_SECRET_KEY` (to let verification ask Cloudflare too). Then deploy the backend as described in [the backend guide](BACKEND.md). Local environment files do not set Convex variables
5. Restart the bot, which reads the website origin from the deployment
6. From `projects/`, run `pnpm run dev:web` and open [the local dashboard](http://localhost:3000)

The Convex deployment owns the website origin and the OAuth application ID. The web server reads both from the deployment when it first needs them and caches them per `CONVEX_URL`, so restart it or update bindings after changing either. Turnstile accepts tokens from the origin's host unless the deployment's `TURNSTILE_HOSTNAMES` lists others. On the first request that checks configuration, the server logs each of its own variables that is missing or invalid, without its value. Sign-in then answers that website authentication is not configured. A client secret that does not belong to the deployment's application shows that sign-in is not set up correctly and logs which setting to fix

Localhost links only work on the machine running the website. For members on other devices, use a reachable HTTPS origin, register its callback and set that origin as the deployment's `NEONFLUX_WEBSITE_URL`. A reverse proxy in front of the website (Caddy, Nginx Proxy Manager, Traefik or Cloudflare Tunnel) must pass on the original `Host` header and `X-Forwarded-Proto: https`, with `TRUST_PROXY=forwarded` (or `cloudflare`) and `NEONFLUX_WEBSITE_URL` set in the dashboard environment

The web server holds the OAuth client secret and the sign-in handshake. The `HttpOnly` session cookie holds the opaque server-side session token, while browser scripts receive only a short-lived rotating browser capability (`clientToken`) valid for dashboard reads and writes and never valid for session refresh, token rotation, sign-out or verification, and never the cookie token, Fluxer access token, client secret or bot token. When an HTML route renders with a session cookie, the web server runs the read-only `dashboard:peekSession` query within a 700ms timeout (without contacting Fluxer or mutating the session) to seed the initial page and `clientToken` in responses served with `Cache-Control: private, no-store` and `Vary: Cookie`. Invalid or malformed session cookies are cleared on the HTML response, while stale leases or timeouts leave cookies untouched so the browser refreshes through `POST /api/session`. The web server keeps the Fluxer refresh token in a second cookie that it encrypts with `WEB_SESSION_SECRET`, that browser scripts cannot read and that the browser sends only to the session refresh and sign-out. With it the web server renews the access token when less than an hour of it remains. Changing `WEB_SESSION_SECRET` therefore stops these renewals, and each session then ends when its access token runs out. A renewal whose answer from Fluxer is lost, or that ends in a gateway error or timeout, is never sent again, so that session also ends when its access token runs out. A refresh token is kept at any length its encrypted cookie fits in, within the 4096 bytes a browser keeps for one cookie. One that does not fit is not kept, and that session also ends when its access token runs out. Signing out asks Fluxer to revoke the refresh token. **Sign out everywhere** also ends the person's sessions on every other device. One browser can have up to four sign-ins open, such as two tabs of the same verification link, and each one goes back to the page it started on, also to a form a link led to. A sign-in that cannot start or finish goes back to its page with the reason, and one begun at another address continues at `NEONFLUX_WEBSITE_URL`. Keep private values out of `VITE_` variables and version control. One tab at a time asks for a renewal, since every tab sends the same cookie and Fluxer takes each refresh token once

Run `pnpm --filter @neonflux/web run check` from `projects/` for type checks, tests and the Node production build, and start the built Node server with `pnpm --filter @neonflux/web run start`. To deploy on Cloudflare Workers instead, build with `pnpm --filter @neonflux/web run build:cloudflare` (Nitro `cloudflare-module` preset with `nodejs_compat`), deploy with `pnpm --dir web dlx wrangler deploy` (or Cloudflare Workers Git integration with root `projects`), set `CONVEX_URL`, `FLUXER_CLIENT_SECRET`, `WEB_SESSION_SECRET`, `TRUST_PROXY=cloudflare`, `NEONFLUX_WEBSITE_URL` and optional `TURNSTILE_SITE_KEY`, and add a Cloudflare WAF rate-limiting rule on `/auth/*` and `/api/*`. To run the published container image behind an HTTPS reverse proxy, pull `ghcr.io/neontechspace/neonflux-dashboard:latest` (port `3000`, `HOST=0.0.0.0`, `PORT=3000`, non-root UID 1000, read-only rootfs with `tmpfs: [/tmp]`). Deploy `projects/site` separately as a static site on its own host or subdomain

## Public site

The [site package](../projects/site/) holds the homepage, feature pages and public docs. Its build is a folder of static files with no server or credentials, while the dashboard runs on its own address

From `projects/`, run `pnpm run dev:site` to work on it and `pnpm --filter @neonflux/site run check` to build and test it. `pnpm --filter @neonflux/site run build` writes the files to `projects/site/dist/`

The public site links to the [dashboard setup guide](../projects/site/content/docs/nightly/self-hosting/dashboard.md). To link to a running control panel, copy [the site environment example](../projects/site/.env.example) to `projects/site/.env` and set `PUBLIC_DASHBOARD_URL` before building

### Areas

The homepage, the feature pages, the menus and the docs sidebar all sort by the dashboard's five areas, Protect, Welcome, Talk, Play and Run, with the same names and colors. [areas.js](../projects/site/src/areas.js) holds them and places every feature guide in one area with its short line. Red means danger, so no area uses it. A new guide needs an entry there and in its version's `meta.json`, and the tests name a guide that is missing from either

### The current

One stream of semi-liquid light runs through the whole site, and it is what makes it look like NeonFlux. [flux/current.js](../projects/site/src/scripts/flux/current.js) draws it with WebGL2 on one canvas behind the page, along points the page hands it, and [flux/page.js](../projects/site/src/scripts/flux/page.js) runs the loop. It bends around the pointer, answers a click with a ring, draws at a low resolution because it is soft, gives up detail when frames come late, and stops while the page is hidden, the features menu is open or animations are off. The canvas is part of the page and moves with it, and everything it draws, the stars too, has its place in the page and not on the screen. A browser scrolls before the next picture is ready, so whatever follows the screen stands still for a moment and jumps

Where no canvas runs, [stream.css](../projects/site/src/styles/stream.css) moves a prerendered piece of the same light (`public/art/flow.webp`). The footer and the page with every feature always use it, and the other pages do while animations are off. The guides draw their own current with [docs-current.js](../projects/site/src/scripts/docs-current.js), only at their head and near the footer, so nothing moves beside the text

The footer is the ground the current runs into, on every page. It has its own surface, a horizon and one strand in the color of each area. Everyone who stands on it casts a shadow from [Shades.astro](../projects/site/src/components/Shades.astro), in a layer cut to the shape of the ground, so nothing falls on what is behind the horizon. [shades.js](../projects/site/src/scripts/shades.js) lays each shadow under its picture

### Homepage

- **The stage:** On every visit, a door of light opens onto the water of the Fluxerly homepage. The conductor spits a box out of the black hole in his face, it comes through the door with some magnetic liquid holding on to it, says "trust me", and the door shuts. Whoever lands further down the page finds the box in its place. [flux/door.js](../projects/site/src/scripts/flux/door.js) draws the door and what is behind it, from the sheet `public/art/conductor.webp`, and times the opening. Behind its thick frame lies a place with a real far and near, followed look by look: his companions, him, lamps on the water, the horizon and the current each stand at their own distance, so they pass each other as the door moves with the pointer. What flies low hangs far enough behind the door that its mirror image is in sight. A line of light stands there before anything is drawn, and the door opens as soon as it can be. Until the box is ready and has drawn once unseen, he draws breath and light into the black hole of his mouth, and the box must be able to get ready meanwhile: nothing it waits for may wait for the opening. A click or a scroll hurries him, and the box still comes through the door. Without the door's program the box is simply there, and without its own the page stands still. The closed box holds the world of the conductor: painted strips of water and space from `public/art/box/`, which [flux/box.js](../projects/site/src/scripts/flux/box.js) bends into waves, light and the disk of the black hole. The water answers every move of the box, and so does the rope of it that the hole pulls up, whose places swing behind by their weight. The pull grows with the square of how near the water comes, and with what somebody does: As long as the box is moved, the rope gets thick, and once it stands still, the hole swallows, lets go and the water comes to rest. Left alone it only sips, and a thin rope grows up and tears every few seconds. The inside of the hole keeps falling in, the faster the more it drinks. The first scroll opens its lid, turns it to glass and lets its things out, one for each feature page, and the page itself does not move. The conductor rises out of the hole on the floor of the open box and looks at the pointer, because NeonFlux runs on Fluxerly. [flux/figure.js](../projects/site/src/scripts/flux/figure.js) draws him in seven planes from `public/art/figure.avif`, with thick sides and a deep glass, and `public/art/open-box.avif` shows him while animations are off. [steps.js](../projects/site/src/scripts/steps.js) takes over the wheel, the arrow keys and the finger for that, and the next turn or swipe leads on to the evening. It moves the page there itself, in the same frame as the drawing, because the browser's own smooth scroll would leave the drawing behind. Below that the browser scrolls. [home.js](../projects/site/src/scripts/home.js) puts the frame together from `box.js` and [flux/things.js](../projects/site/src/scripts/flux/things.js). The things are ordinary links in the HTML, and the canvas only paints them. Without a canvas the same links stand in the same places as pictures, also while a phone has taken the canvas from a page that waited in the background. The closed box can be taken and moved sideways ([grip.js](../projects/site/src/scripts/flux/grip.js)), its water and shadow answer, and only a tap opens it
- **The evening:** [evening.js](../projects/site/src/scripts/evening.js) plays a made-up server where the bot does its work. The visitor can write in it. The area at work gives the current its color
- **The code:** The claims under "Check it" show real lines of the bot and the backend. The build reads them through [excerpts.js](../projects/site/src/excerpts.js) and stops when an excerpt has moved
- `BOX` in [features.js](../projects/site/src/features.js) sets the order in which the things come out and their sizes

### Feature pages

- A feature page leads with its working example, then what to type, what to know and the way to its guide. [features.js](../projects/site/src/features.js) holds the words, and a test fails when a suggested command is not in that feature's guides
- The examples live in [components/examples/](../projects/site/src/components/examples/) with their words in the HTML, and each has a small script of the same name in [scripts/examples/](../projects/site/src/scripts/examples/) that loads when the example comes near
- In the ticket example, a lifebuoy hangs beside the conversation for Riley and Support and is pulled up for everyone else. On a folded phone it takes the free half, and a screen without room for it leaves it out
- The ticket example leads on to the ticket settings on the dashboard and to a small ticket bot in code on the Fluxerly.js website. The dashboard lights the place it was asked for once, as it does for a search result ([arrival.ts](../projects/web/src/arrival.ts))
- `/features/` lists everything by area. A name leads to its feature page, or to its guide when it has none
- A title stands alone, with no label above it and no summary under it, and an example carries no caption. Titles are white, and an area's color only accents small things and light. States and filters are plain words with a dot or a line, never filled capsules

### Pictures

Every picture goes through [Picture.astro](../projects/site/src/components/Picture.astro), which reads the size of the file and never shows it larger than its own pixels divided by 1.5. A test checks every built page for it. The painted objects have their source in `public/art/big/`. After one of them changed, `node scripts/pictures.mjs` in `projects/site/` makes the smaller ones

A shared feature page and its guides show a preview of their own from `public/previews/`, and every other page shows `public/og-image.png` with the robot. `node scripts/previews.mjs` draws them all, a feature's from its object, headline and short line in `src/features.js`, with the Chromium of the dashboard's browser tests, so it runs again after one of those changed

### One move at a time

On the website and in the dashboard, whatever wobbles, hops or rings at a press answers the first one at once, plays to its end and rests for a moment. Presses meanwhile may be felt, as the robot's squeeze is, but start nothing, so quick ones neither cut a move off nor pile up

### Nothing jumps

On the website and in the dashboard, whatever a visitor did not ask to move keeps its place, while a page loads and after every press. What opens where it was pressed may push what is below it, and nothing above or beside it:

- **Labels that change** share one cell with the longest one, which only takes up its room. On the website, `data-fit` holds it
- **Chats, logs, search results and choices** have one height and scroll inside
- **What loads later** has its size from the first paint: pictures, states, switches, notes and forms
- **Choices from an earlier visit** apply before the first paint
- **Browser tests** in `projects/site/tests/browser` and `projects/web/tests/browser` press through both and fail when a neighbor moves by more than a pixel

### Folding and dual-screen phones

Square inner screens keep everything in one view. When the browser reports a hinge through the `horizontal-viewport-segments` or `vertical-viewport-segments` media features, words and the box take different halves of the screen, and in the docs the guides take one half and the page the other. [place.js](../projects/site/src/scripts/place.js) keeps the line being read in place when the phone opens or closes

### Docs

- A table whose first column is `Command` becomes a list made for scanning. Who may use a command comes from [who.js](../projects/site/src/docs/who.js), unless the table has its own `Who` column, and a test names a command that neither covers
- An example written as `Sam: !warn @Alex` lines in a plain code block becomes a conversation
- A hosting guide opened from the install plan leads back to the plan that was picked, which only the browser remembers
- The [All commands](../projects/site/content/docs/nightly/commands.md) page and the search read the same tables, so a command added to a guide appears in both
- [Questions](../projects/site/content/docs/nightly/questions.md) holds what people ask first

## Dashboard

The anonymous `/api/readyz` endpoint checks server configuration and the Convex website settings query. Its only result is a ready flag with HTTP 200 or 503. Successful checks are reused for 15 seconds and failures for three seconds. The check does not perform an OAuth login or verify the bot connection

Server owners and members with Manage community, including Administrators, can configure the servers NeonFlux serves. Changing moderation staff roles or ticket support roles needs the owner or an Administrator, as in chat, so a manager cannot make their own role staff. Every save rechecks permissions with Fluxer. Read access expires after five minutes unless refreshed, and a visible tab refreshes it every three minutes while background tabs pause polling. Reloading while at least three minutes of read access remain reuses the SSR-bootstrapped session without an immediate Fluxer refresh, and signed-out tabs do not re-request `/api/session` on window focus. Returning to a tab in under 60 seconds while the five-minute lease still holds keeps the page live without rechecking Fluxer, returning after 60 seconds and under five minutes rechecks permissions in the background while keeping the view mounted and pausing writes, and returning at or after five minutes covers the page until Fluxer confirms permissions. The covered page stays loaded, unseen and unusable, so typed text and the scroll position are there again afterwards, and it goes away when the sign-in no longer holds. A computer that slept with the tab open covers the page within a second of waking. What a private data check had opened is dropped under the cover: Private cases ask for a new check before they show again, shown cases in the timeline are masked, and a collected export has to be collected again. A sign-in lasts while it is used at least once every 30 days, for at most 90 days. Signing in on a sixth device signs out the one used longest ago, and signing out ends the session at once. A check that gets no answer is tried three more times within ten seconds and then every 30 seconds. Saving goes on until the last confirmed read access runs out, and a notice with **Try again** shows from then on. Only Fluxer itself ends a session, with a 401 or with a 403 that names Fluxer's error code. A 403 without one, such as the block page of a network in front of Fluxer, counts as an outage

In single-server mode the dashboard opens on the configured server and offers no invite link. In multi-server mode it opens on a server picker that shows each server's icon, or its initials, for the servers the member manages that NeonFlux has joined. The server's name at the top switches back to the picker

A server opens on **Home**. Its headline says what matters now: a new server gets ready-made sets, open work gets a list with one button each, and a quiet server gets told so. Below, five areas hold every feature with a mark that says whether it runs, waits for setup or is off:

- **Protect**: Moderation with private cases and staff rights, raid protection, logs and cleanup
- **Welcome**: Greetings, verification, roles and the newcomer checklist
- **Talk**: Messages, commands, feeds and support
- **Play**: Levels, events, profiles, highlights, voice rooms, counters and reminders
- **Run**: General settings, presets, channels, statistics, history, backups and AI access

An area has a page of its own, and a feature with several parts shows them as tabs. [dashboard-location.ts](../projects/web/src/dashboard-location.ts) holds this map, and a new section gets its place there. **Search** (Ctrl K, Cmd K or `/`) finds a section by its name, by what people call it or by a chat command, and also switches servers. Moving anywhere keeps unsaved changes

Home also shows the bot's own **permission check**. It asks NeonFlux to check its access when Home opens and again on **Check again**: the permissions it lacks for each enabled feature, the roles it assigns that rank at or above its own role, a gateway that is not connected and a safety audit of the server's roles, each with its fix. The audit names roles that give dangerous permissions to everyone or to many members, staff roles that lack the permissions their commands need, and role features that let members past Fluxer's verification level, as [the bot guide](BOT.md#help-setup-and-health) describes. The bot reads Fluxer with its own token, so the check never uses the member's sign-in. A check waits at least 10 seconds after the previous one, and one the bot does not answer within two minutes shows that the bot did not answer. The bot's `!health` command reports the same problems

**Problem report** beside the check saves one file for a bug report, also while the bot is offline. [problem-report.tsx](../projects/web/src/problem-report.tsx) builds it in the browser from what Home already shows, so it costs no request: the features that are on, the missing permissions, the browser's family and version, and what the bot [said about itself](BACKEND.md#setup-and-permission-checks) with its latest check, each with its time. It names what is missing instead of leaving it out. Roles and channels are only counted, and no name, ID, message or setting is in it. Nothing leaves the browser until the person attaches the file somewhere

Every server, area and section has its own path, such as `/servers/123/welcome` and `/servers/123/rolepicker` (or `/rolepicker` in single-server mode), so the back button, reloading and shared links return to the same place. Signing in from such an address returns to it. The pages of the person who is signed in stand below `me`: `/me/roles`, `/me/profile`, `/me/showcases`, `/me/voice` and `/me/cases`, or `/servers/123/me/roles` with several servers. [own-pages.ts](../projects/contracts/src/own-pages.ts) names them for the website, the bot and the backend. For a member, an address without a page or with one from before leads to them

The areas sit at the left edge, and under the thumb on a phone. On the open inner screen of a folding phone they stay at the edge. When the browser reports a fold or hinge, the choice sits on the left screen, what was chosen on the right one, and nothing on the hinge. [folding.css](../projects/web/src/folding.css) holds that layout. Sections adapt to the room they get with container queries (`page` and `panel`), not to the size of the screen, so they fit half a folding phone without rules of their own

Lists that load in pages, such as events or saved drafts, keep their first page and up to four later pages loaded and live. Loading another page hides the earliest later page, and **Show … from the start** returns to the first pages. Drafts on hidden pages stay in the tab. Each event's forms open from its entry in the list, and an event with an unsaved draft starts open

In multi-server mode the picker ends with **Add NeonFlux to a server**, which also appears when the member has no servers yet.
It opens Fluxer's bot authorization in a new tab with the permissions listed in [the bot
guide](BOT.md#add-the-bot-to-a-server). The web server builds the link from the deployment's `FLUXER_CLIENT_ID`. A
server that is added appears after the next sign-in refresh, which runs every three minutes while the tab is visible (pausing while the tab is in the background), when returning to the tab after at least 60 seconds, on a reload once the lease is older than two minutes or expired, or on **Check again**. A refresh that fails, for example while Fluxer is unavailable,
keeps the sign-in, and saving pauses only once the last confirmed read access ran out. After the invitation is opened, the picker also
offers **Check again** for a server that NeonFlux had not joined yet when the member came back. A server NeonFlux leaves stops
loading its settings at once and leaves the picker at that refresh. With seven or more servers, the picker has a search
field that filters servers by name

Signed-in members also see the servers they joined without managing them where NeonFlux is installed and offers a member feature: The role picker, showcases and profiles while they are on, [your voice room](#voice-rooms) while the server has a temporary voice generator, and [private cases](#cases) when the server names a private data role. In multi-server mode these appear in the picker under **Your member features**. In single-server mode a member who does not manage the server opens straight on the member view. The member view shows only the [member role picker](#role-picker), [showcases and the profile](#showcases), [your voice room](#voice-rooms) and private cases, with links between them when the server offers more than one, never a settings section. Whoever manages the server opens the same pages for themselves from the account menu, which asks for them (`dashboard:memberFeatureList`) once the pointer or the focus reaches it. Every member request rechecks the sign-in, the installation and the feature's switch, generator or role

The dashboard covers the prefix, the reply style, the bot nickname, custom commands and autoresponders, moderation and
security, private cases, role panels, verification, autorole and reservations, the role picker, temporary role defaults
and active grants, the newcomer checklist, setup presets, publishing messages, greetings, YouTube upload alerts,
tickets, leveling, milestones, suggestions, events, schedules, message cleanup, channel logs, analytics, temporary voice
generators, looking for group, sticky messages, the dashboard link in the server sidebar, the member list order, the
forum help desk with its saved answers, showcases and profiles, and the names and order of the [server
structure](#channels), and its audit log records every setting change, every view of private cases and every
server export. The server owner can download a [server export](#download-your-settings) and apply portable [settings
templates](#copy-to-a-server) across servers. A [recovery inbox](#problems)
collects what needs attention, and the server owner checks and runs a [backup restore](#backups). Chat commands
described in [the bot guide](BOT.md) remain available. Backup export stays in chat, and so does the archive a restore
reads

### Saving and live updates

A switch that turns something on or off saves at once. Every other change to settings waits in the bar at the bottom, which saves all changed forms of the page with one **Save** (or Ctrl S), one after the other, because each save moves the revision the next one builds on. A save is taken at any time: While another change of the section still waits, it is next in line and goes out by itself once that one ended, and one that is refused stops none behind it. Fields stay open during a save, and what is typed after the click counts as a new change. A run of several steps, such as a first ticket category, goes on when the viewer opens another page, and a retry continues with what is already there. A save that waits after its page was left is built on the settings as they are when it goes out, or stays as a draft when something it could undo changed since. New items that are refused wait at their form with the reason, where each can be put back into it or dropped. A switch that is refused goes back and shows the reason next to it. Its text opens a list of what changes from what to what in the words of the page, with names for channels and roles and only the text of a message, and names unsaved changes on other pages. **Discard** asks a second time. Creating, sending and deleting keep a button of their own, next to the thing they act on. Several switches flipped by one click, such as a ready-made set, go through the same queue. A form that fails or meets a newer change keeps its values and asks for a look. Every save keeps its own permission checks. The bar warns when an edit cannot survive leaving the page

A change that waits for the bot shows under the settings, and so does one the bot could not apply, with what it was about. That line goes when a later change to the same setting worked, or when the viewer closes it, and after a day at the latest. A page that could not load something says so with **Try again**, which checks the sign-in and loads it again. After a release, a tab that is still open reloads by itself when it needs a page whose code the release removed, and unsaved changes stay

Forms update when Convex data changes. While a cached live view waits for its first fresh subscription update, forms stay read-only with a syncing notice so drafts never hydrate against a stale revision. Each section shares a revision, and forms perform a 3-way per-field merge when remote updates arrive: untouched fields adopt the latest server values automatically with a dismissible status note while keeping the local draft, and fields edited on both sides, ABA toggles (`A` to `B` back to `A`) or a changed confirmation target show **Changed elsewhere** with actor and source attribution alongside per-field **Keep mine** and **Use current** controls, **Keep my draft after review** and **Reload current settings**. Pure-database manager saves commit directly without waiting for a bot round-trip, while channel, role, hierarchy and native Fluxer changes still queue for the bot. Editable sections also display compact live editor presence pills when another manager or tab is actively editing or holds unsaved changes in that section, writing heartbeats only while dirty or focused with zero writes while idle. Creating something new never conflicts with other saves, and a name that is already taken is rejected when the form is saved

Chat commands apply to the current settings (passing revision checks where applicable, such as prefix, reply style, nickname and analytics) and move the section's revision like a save here, so overlapping fields edited on both sides show **Changed elsewhere** while disjoint fields merge automatically

Unsaved changes are kept as drafts in this browser tab, per server and section, so they survive switching sections or
servers, reloading and signing in again. A restored form shows **Unsaved draft** with **Discard draft**, which loads the
current settings. The navigation marks where drafts wait, and the bar at the bottom leads to them. A draft ends when it is saved or
discarded, when the member signs out or when the tab closes. Signing out gives saves on their way up to five seconds, then asks first when something is still unsaved. A list item that someone removes while an unsaved draft exists
on one of its forms stays in the list with its saves disabled, so the draft can be copied, until it is dismissed or the
draft ends. It no longer counts toward the list's limit, and its name can be used again. Without such a draft it leaves
the list at once. The confirmation forms for a removal keep no draft. What a
member types in a profile or a showcase is kept the same way, a profile until it is saved and a showcase until it is sent, and a
refused showcase brings its text back. Drafts
belong to the signed-in account, and a tab keeps at most 50, dropping the oldest first

The bot applies each change after checking the manager's current permissions and its own. A saved form does not mean a message was sent or a role assigned. A section shows a request that still waits or went wrong, in one of these states with what to do next. An applied change shows in the settings themselves:

- **Waiting for the bot**: The bot applies it within seconds while it is online. A request the bot does not pick up fails after a minute, or after two for jail, lockdown, anti-nuke, messages and assistants, and nothing changes
- **Saved, publishing the panel** and **Sending**: The bot is publishing a role panel or sending a message
- **Applied** and **Sent**: Done
- **Failed**: Nothing was applied or sent. The reason is shown, such as a missing permission. Fix it and try again. A role panel is the exception, since its settings stay saved when only its publishing fails, and the panel then offers its own publish form
- **Not applied, changed elsewhere**: The settings changed before the bot applied the request. Review them and save again
- **Outcome unknown**: The bot could not confirm whether a message was sent. Check the channel before sending again. NeonFlux never resends it on its own

A change to a posted panel applies to the message that stands in the channel, and a changed text edits that message. **Post it again as a new message** posts a fresh one instead, after which the earlier message no longer gives roles. Allowing only one role needs a new message. The form names the emojis whose reactions NeonFlux still has to update

Under each reaction or verification panel, **Take back the roles** removes every role the panel gave and unpublishes it, while **Delete** removes the roles across every retained revision and deletes the panel. Under Roles on joining, **Take these roles back from everyone** removes the roles given on joining, after its default and reserved roles are cleared. All three need the server owner or an Administrator. A long removal goes on by itself and shows how many roles are done, and an interrupted one appears at the top of the page with **Continue**

While a form waits for the bot, it keeps the draft, and a request that fails or conflicts says why next to the form. A structure save keeps its draft until the result is known, also on another page. A message request keeps it on screen only while its section stays open. If the bot reports that a message was not sent, the draft is kept in the tab again, and the message can be requested again unchanged

### Previews

Every setting that changes what members read or see shows it beside the form, also before it is saved:

- [fluxer-preview.tsx](../projects/web/src/fluxer-preview.tsx) draws a message, and [member-view.tsx](../projects/web/src/member-view.tsx) puts scenes together from it: a channel to try a filter in, the direct messages about a punishment and verification, and a ticket through the eyes of three people
- What NeonFlux writes itself comes from [member-notices.ts](../projects/contracts/src/member-notices.ts). The bot and the backend send it from there, so a preview cannot say anything else than what arrives. New words for members belong there too
- A preview keeps the room of its largest state and follows the server's reply style

### Rules every section shares

[The bot guide](BOT.md) explains each feature and its limits. The sections below add only what is different or easy to miss on the dashboard, and a section without an entry follows that guide

Manage community is enough for a change unless this list says otherwise. The bot checks the member's rights with a fresh read when it applies the change, so a form that opens can still be refused

- **Server owner only:** The role that may read cases, turning staff rights on, granting them, their limits and lifting a suspension, erasing a case, restoring a backup, copying settings into the server and downloading the data
- **Owner or Administrator, settings:** The emergency level (DEFCON), moderation staff roles, ticket support roles, all of Anti-nuke, Jail and Newcomer checklist, turning staff rights off or revoking them, applying a preset and turning on an alert's action
- **Owner or Administrator, actions:** Editing, resolving or forgetting a sent message, posting or removing a ticket message, changing or resetting XP, a suggestion's status, clearing the suggestion channel, moving one date of an event, forgetting an event, a schedule or a suggestion, deleting a cleanup channel, taking back the roles of a panel or of joining, and resetting the member list order
- **Manage roles as well:** Giving, changing or ending a temporary role. A lockdown also needs a security staff role, unless the member is the owner or an Administrator

These rules hold in every section:

- **Chat asks for more:** Many settings that chat leaves to the owner and Administrators, such as the reports channel, moderation switches, greetings and levels, need only Manage community here
- **DEFCON 1:** Only changes that turn something off, remove, cancel or recover it are accepted, and sending messages pauses
- **A named admin:** Logs, Cleanup, Events and Suggestions name one member, the server owner unless another is entered. A save is refused unless that member is the owner or an Administrator and can use the channel. The work itself then runs with NeonFlux's own permissions
- **Saves in steps:** Greetings, tickets, events and schedules can send several changes for one save. When a later one is refused, the earlier ones stay saved
- **Channel and role lists:** The bot reads them with its own token when a section first needs them, never on a timer. A refresh runs at most every 10 seconds. When the lists cannot load, an exact ID still works
- **People:** A field for a member finds them by name, nickname or username through the bot, and takes an ID or a mention too. It shows names of people who were saved before, and the ID of someone who left. A list of more than 50 people stays a list of IDs. Member pages take an ID or a mention only
- **Forums:** A message in a forum post or thread counts as in its parent channel. Suggestions, events and showcases in a forum or media channel each become a post of their own

## Protect

### Moderation

Covers filters, join checks, staff roles, the warning limit, appeals and how long cases are kept, as `!automod`, `!security` and `!mod` do. See [moderation](BOT.md#moderation-protections-defcon-and-appeals)

- **Watch only** is the dry run: Filters or join checks write down what they would do and change nothing. The warning limit follows the filters' choice, so it times nobody out until they act
- A filter's kind cannot change after it is created
- Invites paused by a flood of joins stay paused until someone turns them on in Fluxer
- Jailing suspicious accounts needs [Jail](#jail) to be on
- Below **What happens**, a filter can be tried before it is saved. The answer comes from [message-filters.ts](../projects/contracts/src/message-filters.ts), which the backend decides with, so it covers the text of one message. Filters that count over time show the last message of a burst instead. The try-out knows neither the server's other filters nor its own invites
- Cases are kept until erased, or for 1 to 3,650 days. A shorter time also applies to cases that already exist, and their text is then gone for good
- The staff log channel is the Moderation topic of [Logs](#logs), so it is changed there

### Reports

Choosing a staff channel turns [member reports](BOT.md#member-reports) on, and clearing it turns them off. Each member can send 1 to 20 reports an hour, 5 by default

- A report names who sent it, so the bot refuses a channel that everyone can read. It checks again before each card, and a report whose channel became public waits without a card until that is fixed. **Home** and [Problems](#problems) then show that reports need setup
- The bot accepts only a text channel
- Deleting the message or timing its author out from a card needs staff commands to be on, and runs the same checks as `!mod`. Marking a report handled does not
- A reported message's text is deleted 30 days after its last report, and each reporter's entry 30 days after it was sent. The message's author can see the text and the count with `!mydata`, never who reported it
- Blocking a member from reporting is possible only in chat, with `!report block`

### Cases

Shows moderation cases, appeals, member history and anti-nuke incidents. Only the server owner and holders of the private data role can open it, and Administrators need that role too. The owner chooses it in [Moderation](#moderation) or with [`!mod private-role`](BOT.md#moderation-and-cases)

- **Access check:** The bot reads the viewer's roles and server ownership with its own token, never with the viewer's sign-in. A passed check serves views for two minutes, so a removed role stops access after two minutes at the latest. A refused check stands for 10 seconds, and one the bot does not answer within two minutes fails. A loaded page stays dimmed while a new check runs, and nothing of it is left once that did not pass
- **Audit:** Every view that returns data is recorded in [Changes](#changes) with who looked at what kind of data, never with its text
- **Actions:** Changing a reason, voiding a case and deciding an appeal also need the matching staff right (cases or appeals), and are refused during a timeout. The bot reads the member fresh for each action and the backend decides from that, so an action needs no access check before it. Several can wait at once, and only the case or appeal they are about waits with them. A member can send 30 a minute, with 10 waiting. Only the owner can erase a case, which removes its text and that of its appeals for good and keeps a marker
- Accepting an appeal never reverses the punishment. The case names the chat command that does
- **Anti-nuke incidents:** Giving roles back or checking an unconfirmed incident needs the owner or an Administrator. The check reads the member and changes nothing. [Changes](#changes) and [Problems](#problems) name the incident, not the account

### Staff rights

Has the settings of [`!mod rights`](BOT.md#bot-only-staff-rights). It shows how many members are suspended and not who, because every manager can read the page. `!mod rights status` names them for staff

### Anti-nuke

Has the settings of [`!antinuke`](BOT.md#anti-nuke). The page counts incidents without naming anyone, since every manager can read it. The list is in [Cases](#cases)

### Lockdown

Runs [`!lockdown`](BOT.md#server-wide-lockdown) from the website

- The list of channels that stay open applies to the next lockdown, not to one that is on
- Lifting undoes only what the lockdown itself changed, including paused invites and direct messages. Ended live stages do not come back
- Changing whether invites or direct messages are paused takes effect at once while a lockdown is on. What could not be paused, or not given back, is listed and can be tried again
- After a lockdown that could not restore every channel, a new one is refused until those channels are restored
- Checking unconfirmed channels only reads them. Trying failed ones again writes

### Alerts

Has the settings of [`!alerts`](BOT.md#security-alerts-and-invites). Alerts reach staff only through the Security topic of [Logs](#logs), and an alert's action runs only while its alert and the logs are on. The page names the channel they go to, or says that nobody is told

- Invite codes let anyone join, so the Security topic belongs in a channel only staff can read. Every manager can also read the codes in the invite list here
- The bot reads invites only on request, 100 at a time, and needs Manage community. A revoked invite cannot be restored
- Expected bots and expected webhooks hold up to 8,192 IDs each and save as whole lists. A removed ID raises alerts again

### Jail

Has the settings of [`!jail`](BOT.md#jail). The page shows only how many members are jailed, since names follow the rule of [Cases](#cases) and `!jail list` shows them. Jailing and releasing run only in chat. The jail role cannot change while someone is jailed

### Logs

Sends eight topics to one channel or to a channel each, as [`!logs metadata`](BOT.md#metadata-logs) does. A single event can have its own channel or be turned off

- Log posts repeat deleted and edited messages, so their channels belong to staff. Private tickets are never logged
- A topic without a channel is dropped before anything is stored. The first channel saved turns logs on, for one channel and for a channel per topic alike
- Messages, members, server changes and voice go only to Fluxer channels and never appear in [Changes](#changes). Voice events fill a channel quickly, so voice is off until it is chosen

### Cleanup

Has the settings of [`!cleanup`](BOT.md#automatic-message-cleanup). Turning a channel on deletes the old messages it already holds, not only later ones, and nothing brings them back. A channel that stopped shows why, and the bot tries it again within a minute

## Welcome

### Greetings

Sets the channel welcome, the direct message and the goodbye, as [`!welcome` and `!goodbye`](BOT.md#welcome-and-goodbye) do

- A greeting follows its saved message by name, so an edit there reaches the next greeting. When that message is deleted or no longer fits, the copy kept with the greeting is sent
- Text written here is saved as a template of the greeting's own, named `welcome`, `welcome-dm` or `goodbye`, with a number when that name is taken. A template that another greeting uses, or that has another name, is copied first and never changed
- A greeting that waits for verification keeps the text it had when the member joined. While verification is off or its message is not posted, the page says that nobody gets the greeting, and **Home** counts greetings as needing setup
- The switch of a greeting that is set up saves at once. With other changes in the form it waits for them

### Verification

Members get in by a reaction to the rules and a check on the website, so a bot without a website has no verification. A changed text edits the posted rules, and everyone stays verified. Another emoji or role takes a new message, and so does **Post it again as a new message**, which asks everyone to accept again whom NeonFlux let in. Members who got in by the reaction alone, which earlier versions allowed, pass the check once. See [rules verification](BOT.md#rules-verification)

The website check works on every installation with a website and runs only at DEFCON 3. While DEFCON is raised a link stays good, and the page says to try again in a few minutes. Where the host set the Turnstile keys, a server also chooses whether Cloudflare is asked before the start. That is recommended and starts off. **Ask Cloudflare too** and [`!verify cloudflare`](BOT.md#rules-verification) set it, with the same permission as the rest of verification

| The host's keys | What the page shows | What a member passes |
| --- | --- | --- |
| None | The choice, locked, with a link to the guide for the host | The visual check |
| Secret, hostname and site key | The choice, off until the server turns it on | The visual check, and Cloudflare before it when it is on |
| A secret without a site key or with a hostname that does not fit | The choice, which can only be turned off, and a line that the setup is not complete | The visual check. With Cloudflare on, nobody can start until the host completes it or the server turns it off |

The two keys must also belong together, which only a real check shows

1. The member reacts and gets a private link, valid for 10 minutes, and signs in with the same Fluxer account
2. When Cloudflare is asked, Convex checks the Turnstile token with Cloudflare's [Siteverify API](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/) for success, the action `verification_start` and the website's hostname. `TURNSTILE_HOSTNAMES` replaces that hostname with a list of exact lowercase names, and an invalid list stops every such start until it is fixed. Convex decides from the settings whether a token is needed. A start without a needed one is refused, and one that was not needed is never sent to Cloudflare
3. Starting gives two minutes and three tries to [keep the spark in the whirl](CAPTCHA.md). Reloading does not extend them, and the page counts by the website's clock, so a device whose clock is off shows the right time
4. The bot gives the role after the server confirmed the answer, as a separate step the page waits for. The page asks every two seconds for the first 20 seconds, then after 4, 8 and 16 seconds, and every 30 seconds from then on

- **Limits:** A member gets a new link at most once a minute and five times an hour, and a server at most 500 an hour. Whoever used up all three tries gets the next link five minutes after the start of that check, and the page counts the wait down. One address, or one IPv6 network of 64 bits, can start the check from three sessions in 15 minutes per server, and further ones read how long to wait or which command staff can run. While the spark is in play the page asks the server up to two and a half times a second, with a limit of its own of 600 requests a minute
- **Privacy:** The address limit stores no address. It keeps a keyed hash per server in the web server's memory, with a key that changes every 24 hours. Turnstile loads only on the verification page and only when Cloudflare is asked, and the page then links its privacy policy. The page always names `!mydata`
- **Binding:** A solved check counts only for that member, server, membership, rules message and sign-in. Unrelated role settings do not invalidate a link
- **Members:** The verification page lists who is verified and who is not, 25 at a time, the newest first, and finds anyone by name. Whoever manages the server marks someone as verified or revokes it, and the audit log keeps that. The bot checks the person who asks with a fresh read, gives the role through the same proof as a passed check and removes it whoever gave it. [verification-members.tsx](../projects/web/src/verification-members.tsx) asks through `verificationDesk`, whose lists are deleted after ten minutes
- **Staff help:** `!verify review <reference>` lets staff decide. The reference is in the member's message and on the page. For whoever asks for less motion, the page says before Start that the check moves, and offers the staff beside it

The check stops guessing, screenshots and recordings solved later. It does not stop a script that reads the moving dots as they arrive. Following motion can exclude people with motion-perception differences, vestibular conditions or motion sensitivity, so staff help has to stay available. [The challenge guide](CAPTCHA.md) covers the design, its tests and the flash limits

`/?view=verify` of the [dashboard demo](../projects/web/tests/browser/demo.mjs) plays the check with the real backend functions, as often as wanted. `node --import tsx tests/browser/demo.mjs 4390 --cloudflare` from `projects/web/` starts it with made-up Turnstile keys, which shows the choice and a stand-in for Cloudflare's widget

### Roles on joining

Roles for new members wait for verification when it is set up. Up to 200 people can have up to 20 roles of their own, given when they join or rejoin. Saving gives nothing to current members, and removing a person from the list takes nothing away. The lists must be empty before the given roles can be taken back. See [autorole](BOT.md#autorole-and-reservations)

### Roles by reaction

- A posted message changes in place, and its reactions keep counting where the role stayed the same. Allowing only one role needs a new message, because members may already hold several. The posted one works as before until then
- After a new message is posted, the old one stops giving roles
- A message keeps its name as it was typed for people, and chat commands take a short form of it with letters from a to z and digits. Changing the name changes only what people read
- Taking roles back removes only roles NeonFlux gave through that message, over all its versions. One that stopped halfway can be continued from the page

See [reaction role panels](BOT.md#reaction-role-panels)

### Role picker

Members claim and drop roles on their own page of the dashboard. They read a menu's name as it was typed, while chat commands take a short form of it. A server holds up to 100 menus with 1,000 roles together, and a role belongs to one menu. The bot refuses a role at or above its own or the saving member's top role, a staff role and any role with more than ordinary member permissions

- Access lists hold up to 500 roles and 5,000 user IDs each. A block wins over an allow, and empty allow lists let everyone in who is not blocked. [Showcases](#showcases) and [Profiles](#profiles) use the same lists
- Dropping removes only a role the picker gave and nothing else still needs. In a menu with one choice, a claim drops the member's earlier one
- A role change that Fluxer did not confirm fails and is never repeated. One it refused, one its limit held back and a deleted role each say so
- A menu role that was deleted leaves the page at the next look at the member's roles
- Role names come from the bot, never from the member's sign-in
- A choice shows at once and goes back with the reason when NeonFlux refuses it. Several can be on their way together
- A member can send 60 claims or drops and 10 role checks a minute per server, with 30 waiting at once, and a server queues at most 200. The roles read for a check are kept for ten minutes, and requests for a day. A page that stays open longer goes on with the last roles it had and reads them again when the member comes back to it

See [the role picker](BOT.md#role-picker)

### Temporary roles

Lists the 100 roles that end first, and `!temprole list` shows the rest. A role whose time ended stays in the list while NeonFlux cannot remove it, with the reason, and is tried again every 10 minutes. A change that Fluxer did not confirm is never repeated and waits for `!temprole reconcile`. A role's usual and longest length need only Manage community. See [temporary roles](BOT.md#temporary-roles)

### Member list order

The order lives in Fluxer and never changes permissions. The bot moves only roles below its own top role and the member's, and refuses an order that does not fit around the others. `!memberlist` names the roles in the way. A reset clears every role, also those above the member's. See [member list order](BOT.md#member-list-order)

### Newcomer checklist

Up to five steps go out with the welcome or the direct message, so that greeting has to be on. A step nobody could finish, such as a menu without roles, is left out until it works again. NeonFlux checks the role at the end like every role it gives and never takes it back. Finished members are counted only while [Statistics](#statistics) counts. See [the newcomer checklist](BOT.md#newcomer-checklist)

## Talk

### Send a message

A request goes to the bot, which needs Send messages in the channel, and Embed links for an embed. Mentions notify nobody. A message whose result is unknown is never sent again by itself, so the channel has to be checked first

The message form imports and exports JSON in the shape of `PublishingContent` in [publishing-base.ts](../projects/contracts/src/publishing-base.ts). It refuses unknown fields, invalid URLs and oversized content. Custom commands and automatic replies take only text or an embed with a title, a description and a color

### Saved messages

A saved message is a template, which greetings, tickets and birthdays can use, or a draft for sending and scheduling only

- Greetings, ready ticket answers and birthday posts follow a template by name and keep a copy for when it is deleted or no longer fits. Events and schedules keep the version they were saved with
- Sending uses the saved version at that moment, never unsaved edits
- An edit of a sent message first checks that it still matches what NeonFlux sent
- A message with an unknown result can be edited or forgotten only after its result is recorded. Recording it as sent makes the bot read the live message first
- Forgetting a sent message keeps it in the channel

See [drafts, templates and posts](BOT.md#drafts-templates-and-posts)

### Scheduled messages

- A schedule posts its own copy of the message, so later edits to the saved message do not reach it
- The dates shown before saving are an estimate. The bot decides the real ones
- Turning a schedule on again never catches up on missed dates
- Forgetting past posts removes only NeonFlux's record of them, never the messages

See [scheduled publishing](BOT.md#scheduled-publishing)

### YouTube

Follows channels by ID or `/channel/` link. An `@handle` is refused, because looking one up needs a YouTube API key and NeonFlux uses none. When NeonFlux stopped a channel, saving a posting channel starts it again, as for [Twitch](#twitch) and [Bluesky and X](#bluesky-and-x). Each follow of these sections and of [Free games](#free-games) can name one role its posts mention, which the preview shows

Without the deployment's YouTube setup the page offers no form. It links [YouTube's Terms of Service](https://www.youtube.com/t/terms) and [Google's Privacy Policy](https://policies.google.com/privacy). See [YouTube upload alerts](BOT.md#youtube-upload-alerts)

### Twitch

Without the deployment's Twitch credentials the page offers no form. See [Twitch live alerts](BOT.md#twitch-live-alerts)

### Free games

Follows the Epic Games Store and Steam for Germany or the United States, in a text or announcement channel but not a forum. Turning a store on posts the games that are free right now. Another country needs the store removed and followed again. Stores share the limit of 10 with [Bluesky and X](#bluesky-and-x). See [the free games guide](../projects/site/content/docs/nightly/features/free-games.md)

### Bluesky and X

Accounts and game stores share a limit of 10 per server. Posts from before the follow are not sent, and neither are replies, reposts and sensitive posts. X needs a key in the deployment, and its accounts pause until next month once the month's reads are used up. See [Bluesky and X feeds](BOT.md#bluesky-and-x-feeds)

### Link previews

Answers links to X, TikTok, Instagram, Reddit and Bluesky posts that show nothing in Fluxer with the same post on a preview site. It starts off. See [link previews](BOT.md#link-previews)

- The preview sites are free services run by others, and opening an answer's link sends the reader there. They come and go, and NeonFlux does not check whether one works
- A server stores only the sites it chose itself. The others follow the defaults in [link-previews.ts](../projects/contracts/src/link-previews.ts), which can change with a release
- A site is a plain lowercase domain without scheme, port or path, and never one of the five platforms' own
- Up to 500 channels can be left alone, with their threads

### Tickets

The posted message holds a category's description, and the bot writes a new description into it. See [tickets](BOT.md#tickets)

### Help desk

An empty greeting or reminder turns that part off. The bot creates the solved tag when it holds Manage channels. `!helpdesk forum add` also names the permissions NeonFlux lacks in a forum, which the page does not. See [the forum help desk](BOT.md#forum-help-desk)

### Suggestions

Choosing the first channel turns suggestions on, and clearing it turns them off, also at DEFCON 1 or after the channel was deleted. In a forum the bot adds the status tags that are missing, and the save fails with the fix when it cannot. A status reason is public. Forgetting a suggestion deletes its votes and leaves the post. See [suggestions](BOT.md#suggestions-and-voting)

## Play

### Levels

Only messages and time in calls count, and an empty channel list means every channel. The channel list does not limit calls, while left-out channels and roles apply to both. A level reached in a call is posted only when level messages go to a chosen channel. Changing or resetting XP needs a reason, and resetting the server starts a new season for everyone. See [leveling](BOT.md#message-leveling)

### Events

- A new event is a draft until it is posted. Its channel cannot change afterwards
- Dates that started stay as they were. A changed date keeps its number and answers, and members who said Going or Maybe get a direct message, also when the event is cancelled
- **Reminders mention the members who are going** is on until it is turned off, for all events of the server
- Discussion threads apply to events posted while the switch is on, and are archived and locked once the event ends

See [events](BOT.md#events-and-rsvps)

### Giveaways

Up to 25 giveaways run at once, for 60 seconds to 60 days. While giveaways are off, running ones wait and draw their winners once they are on again. Drawing now, cancelling and drawing again each need a tick first. See [giveaways](BOT.md#giveaways)

### Looking for group

Full groups take their room's category, member limit and region from a channel in [Voice rooms](#voice-rooms), so one has to exist first. Posting and joining happen in chat. See [looking for group](BOT.md#looking-for-group)

### Profiles

A member writes a bio of up to 300 characters with up to three links and a color on the member page. Deleting the profile removes it at once, with any save the bot has not handled yet

A birthday shows only as month and day, only after the member turned it on, and only while a profile exists. Changing or removing the birthday, or leaving the server, turns it off again. See [profiles](BOT.md#profiles)

### Boards

Posts stay in their channel when a board changes or is removed. [The bot guide](BOT.md#boards) says what keeps private messages out of a board

### Showcases

Members post, edit and delete their showcases on the member page, and the bot does each in the server. The limits are 1 to 50 per member and 1 to 10,080 minutes between two, and an empty field means no limit

- Files cannot be uploaded. The first HTTPS link to an image becomes the picture, and NeonFlux never fetches it
- The bot checks the member's roles, the server's settings and its filters before it posts or saves, for profiles too
- A post Fluxer did not confirm is never repeated and waits until staff check it
- A member can send five requests a minute for each feature in each server, with two waiting. Deleting showcases and changing a voice room have a limit of their own, 30 a minute with ten waiting. A request ends after two minutes, and its record is deleted after a day
- A request that was refused shows its reason beside the thing it was about. It goes when a later request about the same worked or when it is closed

See [showcases](BOT.md#showcases)

### Voice rooms

A server can have 10 channels that open rooms and 50 open rooms. When a new channel cannot be saved, the bot deletes the one it just made, never one that existed before. Removing one from the list keeps the channel. The regions to choose from are the ones Fluxer offered at the last read of the channels, and without them a region ID is typed. See [temporary voice rooms](BOT.md#temporary-voice-rooms)

Members control their own room on the member page. Each change shows at once and goes back with the reason when it is refused, and several can be on their way together. The bot reads the member and the room fresh and applies the rule of the chat command, so the website never decides who may change a room. New names pass the server's filters, and timed-out and jailed members are refused. The page does not list who is inside, so allowing, blocking and handing over take a member ID. A request that could not be reported is never repeated and shows as not confirmed

### Reminders

The page has only the switch and how many reminders each member keeps, from 1 to 25. It shows nothing about anyone's reminders. Reminders already set are kept for up to 30 days while the feature is off. See [personal reminders](BOT.md#personal-reminders)

## Run

### General

The prefix and the [reply style](BOT.md#reply-style) save together. The nickname is a separate request, for which the bot needs Change own nickname. A nickname changed in Fluxer stays until the next change here or in chat

### Dashboard link

Keeps one link channel in the server that opens this dashboard. The deployment needs `NEONFLUX_WEBSITE_URL` and the bot needs Manage channels. Everyone who sees the channel can open the address, and the dashboard still checks each person. When a new link cannot be saved, the bot deletes the channel it just made. See [the dashboard link](BOT.md#dashboard-link-in-the-server-sidebar)

### Presets

Applying a preset changes exactly the settings that were shown. When one of them changes first, the request is refused and the new list needs a new confirmation. [Changes](#changes) records each feature it changed as `preset <name>`. See [setup presets](BOT.md#setup-presets)

### Channels

Renames and reorders categories and channels. It cannot create or delete them or change their permissions, and a moved channel keeps its own permissions, not those of its new category

- **What shows:** Only channels the member can view, read by the bot with its own token. A private thread shows only when the bot can see it and the member can manage threads there. Threads cannot be moved
- **Reading:** The server is read when the page opens and on request, at most every 10 seconds. A read the bot does not answer within two minutes fails. The page says when the server changed after the read
- **Drafts:** Changes stay in the browser tab, together with the structure they started from, until they are saved. **Discard all** asks once more, since **Undo** cannot bring them back
- **Saving:** The bot reads the server again, compares it with the draft and its start, and checks every change with the member's current permissions. A change that conflicts with someone else's is reported and not written, and the others are saved. Both the member and the bot need Manage channels in each changed channel
- **Limits:** A save holds up to 100 changes and writes for at most 90 seconds. A change Fluxer did not confirm is never repeated, so the server has to be checked before it is saved again

See [the structure editor](BOT.md#server-structure-editor)

### Statistics

Counts joins, leaves and messages, never who did what. Counting starts off, and turning it off keeps the counts that exist until they expire. Channel and hour counts are kept for 35 days, and joins and leaves for 400

Days are UTC days. The hours of the week follow the viewer's own time zone. Numbers arrive about every five minutes, and messages in threads count under their parent channel. See [server analytics](BOT.md#server-analytics)

### Changes

One list of setting changes, moderation cases and access to private data, kept for 180 days. Settings changed by the dashboard, chat, AI access, a preset, a backup or NeonFlux itself all appear

- **Private cases:** A case shows without member, reason or filter name, and those are not sent to the browser. The owner and holders of the private data role can reveal them after the check that [Cases](#cases) describes. Each reveal is recorded, and the details leave the page after two minutes
- **Redaction:** Secrets, tokens, webhook URLs, filter word lists and watchlist reasons are removed before anything is stored
- **Private events:** When a member deletes their own data, only the features and counts appear. Views of cases and [downloads](#download-your-settings) appear with who made them, never with content
- **Size:** A value keeps its first 8,000 characters, and one change up to 512 KiB of values. The rest is only counted

**Until** starts the list at the end of that day. Searching older entries reads up to five more pages at a time, with private fields still hidden

### Problems

Lists failed, stuck or unconfirmed work, features that still need setup and the latest permission check, up to 100 entries. Each source lists its newest 10, and the page names those that hold more. Stopped role removals continue in pages of 10. Channels and roles show by name and members only by ID. It shows the same entries as [`!recovery`](BOT.md#recovery-inbox), which names its sources and what it leaves out

### Backups

Making a backup and choosing an archive happen in a direct message with NeonFlux, as [the bot guide](BOT.md#selective-backup-and-restore) describes. The page shows the owner's latest check of an archive and restores from it. The website never receives the archive or its key, and other managers cannot see a check

- **Checking:** Opening the page or checking again makes the bot read the archive message and the server again, at most every 10 seconds. The message and its files must still exist. A check can be confirmed for a day, and one that is not in use is removed seven days after that
- **Confirming:** The button confirms exactly the check on the page, so a newer check makes it fail instead of restoring something else
- **What to look for:** Deleted channels lose their messages for good. A restore copies every switch, so it can turn features on, and it can give more permissions than the server has now. The page lists each of these first. Deleting channels the archive does not hold is a separate choice
- **Running:** The bot rechecks the owner and the private channel at each pass and before each write. A restore stops at DEFCON 1, when the owner changes or after 10 minutes without progress. Checking again and restoring continues it, and so does `!backup confirm`
- **Unconfirmed channels:** They have to be checked before the result can be cleared, or a day has to pass. The first check after that day looks for each of them on its own
- **Left out:** Staff rights, so an old archive or a hacked owner account cannot hand them out, the jail, reminders, giveaways, link previews, the dashboard link and the member list order. This also holds for [settings files](#copy-to-a-server)

### Copy to a server

Saves settings as a JSON file (`neonflux-settings-template`, version 1) and copies them into another server. Any manager can save a file and compare it. Only the owner of the target server can copy it in, which is checked with Fluxer again at that moment

- **Contents:** Settings only, up to 1,000 items and 1.5 MiB. Saving a file past that size is refused, with the sections that take the most room. User, message, bot and webhook IDs are removed, such as people's own joining roles, access lists, trusted accounts and expected bots, and the file lists what was removed under `stripped`. Message texts stay in, so a file can still hold private words
- **Matching:** Roles and channels match by a manual choice, then by ID, then by name, with the category to tell equal names apart. Unclear matches stay open and are never guessed. An ID list from a cloned server also works backwards
- **Leave it out:** A role or channel can stay out of the copy. A list that works without it keeps the rest, and the comparison names what is left out. A setting that needs it is not copied, and neither is one whose list would become empty and so apply to everyone or everywhere
- **Copying:** The preview changes nothing. When the target server changes after it, a new preview is needed. Roles are checked like every role NeonFlux gives, so one that is managed by an integration or above NeonFlux's own is refused until another is chosen. A copy is written in parts. If it stops, the settings already copied stay, and the result names the missing ones. Comparing the file again copies the rest

### Download your settings

Gives the server owner one readable JSON file with every setting, XP, showcases, profiles, cases and appeals. Administrators and holders of the private data role are refused. The file holds private moderation data, without text the owner erased, and NeonFlux cannot import it. [The export guide](EXPORT.md) documents the format

The check that [Cases](#cases) uses has to find the owner. A download that outlasts its two minutes asks for a new check and continues. Each start and continuation is recorded in [Changes](#changes). `!export` in a direct message sends the same data

### AI access

Creates keys for AI assistants that speak MCP over Streamable HTTP at `/api/mcp`. A client sends `Authorization: Bearer <key>`. With version `2026-07-28` it also sends the headers `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name`, and the same version in `params._meta["io.modelcontextprotocol/protocolVersion"]`, without a handshake. The versions `2025-11-25`, `2025-06-18` and `2025-03-26` start with `initialize`, which checks the key, so an ended key is named there. NeonFlux gives them no session ID, since every request carries the key, and leaves the fields that `2026-07-28` added out of their answers. Any other version is refused with the ones there are. `tools/list` returns the tools a key may use, and [mcp.ts](../projects/web/src/server/mcp.ts) defines them

- **See settings:** Reads settings, the permission check, problems, changes, channels, roles and backup summaries, and previews channel changes
- **See settings and read chat:** Reads the same, and up to 50 messages a call from the chosen channels
- **Change settings and send messages:** Reads settings and changes them as the dashboard does

What a key can and cannot do:

- **Chat and changes never mix:** A key that reads chat cannot change anything, so a message in chat cannot trick an assistant into changing the server
- **Reading chat:** The bot checks for each call that the key's creator still manages the server, and that the creator and the bot can both view the channel and its history. Up to 100 channels or categories can be allowed or left out, and allowing every readable channel needs its own confirmation
- **Changing settings:** Each change runs with the current rights of the member who created the key, under the same revision, DEFCON and history rules as the dashboard
- **Rechecking the creator:** While a key is used, the bot checks about every 15 minutes that its creator is still the owner, an Administrator or a member with Manage community. A setting change, a sent message and a read of chat, channels or roles count as that check, and an unused key is never checked. No request waits for the check, so until its answer arrives the last one counts
- **A creator who no longer manages the server:** Every request with the key is refused, and the list of keys says so. Someone who manages the server creates a new key. The old one stays until it ends or is removed, and works again when its creator gets the right back, which a request with it asks at most once a minute. While the bot is offline or cannot tell, the last answer counts
- **Never available:** Cases, appeals, member history, anti-nuke incidents, members' own data, downloads and confirming a restore
- **Storage:** Only a SHA-256 hash and the first characters of a key are stored, so it is shown once. While a new key is still on the page, closing the tab asks first. A server has up to 10 working keys, each for 1 to 90 days or without an expiry. Removing a key stops it at once, with its waiting changes. Rolling a key revokes it and creates one with the same name and rights in the same transaction, for the member who rolls it, since a key acts with its creator's rights. Ended keys are deleted after 30 days
- **Limits:** 300 requests a minute per address, 120 per key and 128 KiB per request, counted in each web server's memory. Reads that need the bot wait up to 30 seconds
