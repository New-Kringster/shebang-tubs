---
name: Tubs
description: A black dashboard, lit by its own readings, for checking machine pressure and the health of individual tubs.
colors:
  ground: "#000000"
  surface: "#0f0f0f"
  raised: "#1c1c1c"
  well: "#040404"
  ink: "#f6f6f2"
  ink-secondary: "#d2d3d4"
  ink-muted: "#b5b7bb"
  action: "#ffffff"
  slider-fill: "#7df5d0"
typography:
  title:
    fontFamily: "Archivo, system-ui, sans-serif"
    fontSize: "28px"
    fontWeight: 750
    lineHeight: 1.15
  body:
    fontFamily: "Archivo, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.55
rounded:
  sm: "10px"
  md: "15px"
  lg: "24px"
  pill: "999px"
spacing:
  tight: "4px"
  related: "8px"
  group: "16px"
  section: "24px"
components:
  button-primary:
    backgroundColor: "{colors.action}"
    textColor: "{colors.well}"
    rounded: "{rounded.pill}"
---
# Tubs design system

## Overview

An owner should see whether the machine has room to spare, which tub needs attention and what to open next. Give the most urgent issue the first position. Keep healthy services quiet.

**Visual examples.** From `tubd/`, run `npm run shots` and then `npm run design-system`. Open `tubd/.shots/design-system.html` in a browser. Its four sections cover the live mascot, visual foundations, working controls and eight layouts on desktop and phone. It uses sample data and never connects to a server. The build checks interactions and overflow at 320, 390 and 1440 pixels. Regenerate after changing the UI.

![Desktop and phone examples of Tubbie, foundations, controls and layouts](docs/system/examples.webp)

The [guide source](docs/system/guide.html) is a template. The [builder](tubd/test/ui/design-system.ts) embeds the actual dashboard styles, icon paths, mascot, pressure function and controls. The shipped code takes precedence if a value here drifts.

## Ground rules

Braven has asked for each of these more than once. Check a screen against them before showing it.

- **Few words.** A person should take in a screen in about three seconds. Cut status text that says all is well, facts already on the screen, and details only an agent needs.
- **One thing stands out.** Decide what the person came for and make it the largest or brightest. Make less important options smaller, or move them into a menu, a popup or a fold.
- **Pictures before words.** Use an icon, chart, gauge or small drawing where it says the same thing faster. An icon replaces words or identifies something. It never decorates.
- **Real logos.** Use the official logo for a brand or service, the Shebang logo for Shebang services, and a tub's or machine's own icon and color wherever it appears.
- **Show work in progress.** After a press, say what is under way until the result is known. Never show "Offline" or "Failed" first. Load into placeholders the shape of what is coming. When the connection drops, keep the page visible and show Reconnecting until the connection returns. Never replace the page with a network error. The reasons are in [guide/ui.md](guide/ui.md).
- **Nothing jumps.** Stopping a tub, a new reading or an animation never moves or reorders what is around it.
- **Line things up.** Look at the screenshots for centering, even spacing, level columns, matching corner radii, and clipped or covered edges.
- **Styled pickers.** Give dropdowns and pickers for dates, colors and machines the dashboard's own look, with icons where they help.
- **Long lists stack.** Put the most important item first, fade the ones below, and open the full list on a press.
- **Setup is one button.** It opens a popup. Keep setup fields off the page.
- **Save appears after a change,** at the bottom right of its card.
- **Extra detail goes in a tooltip,** on the thing it explains. Keep anything needed to make a choice on the screen.
- **It just works.** Choose a sensible default, then let people change it. Leave work an agent can do to the agent, and offer a prompt to copy.
- **No decoration for its own sake.** Avoid colorful gradients, blue tints and bright borders. [Light](#light) and [dots](#dots) have their own rules below.

## Colors

Use the dashboard overrides in [tide.css](tubd/web/tide.css) for the frame, surfaces and text. Use [style.css](tubd/web/style.css) for semantic tones. Apply `data-tone` to the owning element and read `var(--tone)` inside it.

| Role | CSS token | Example |
| --- | --- | --- |
| Frame and cutouts | `--ground` | Space between panels |
| Surface, raised, inset | `--surface`, `--raised`, `--well` | Panel, selected segment, field |
| Main, supporting, muted | `--ink`, `--ink-2`, `--ink-3` | Value, explanation, time |
| Healthy, warning, critical | `--ok`, `--warn`, `--bad` | Tick, slowdown, failing service |
| Paused and inactive | `--paused`, `--off` | Paused tub, missing reading |

Pair a colored indicator with a label, icon or accessible description. Reserve red in controls for destructive actions and errors. Mint on a slider shows the selected range.

### Light

The page is black and whatever is on gives off light. Set `--lit` to the color and use `--halo` for a dot or `--halo-wide` for a control. Light belongs to a state, the current page, the main action, a reading and the water in the overview. Panels, text and icons at rest stay unlit, so a glow always means something. The rules are together under "Light" at the end of [tide.css](tubd/web/tide.css). They switch off for people who ask for more contrast.

### Dots

Pictures and readings are drawn in square dots of one size, shaded by one 8 by 8 pattern. [dots.js](tubd/web/dots.js) draws them and [scene.js](tubd/web/scene.js) puts them together.

- **What is on is solid.** What is off, loading, missing or past breaks up into dots. A stopped tub, an unread hour, the unused part of an allowance and a placeholder all follow this.
- Use dots for pictures, charts and quantities. The calendar of changes and the cores are the exceptions: one solid square for each day or core, in four steps of green like a year of commits, because a few loose dots in a square that small read as noise. The narrow bars under the totals beside that calendar are solid for the same reason. Keep words, icons at rest, buttons, switches and sliders solid.
- Keep dots out from behind words. `hush` clears a corner of a picture for them, and a chart leaves the line its numbers stand on.
- Draw on a `Dots` sheet and run it with `play`. It rests while it is off the screen, and with reduced motion it holds one frame. Don't scale a sheet by anything but whole pixels, blur it, or mix two dot sizes in one picture.
- In CSS, mask with `brands/dots-12`, `25`, `50` or `75.svg`. They are files because Desktop's window allows no data: images.

### Pictures

A card or an empty page can have a small scene in dots where it would have had an icon. [pictures.js](tubd/web/pictures.js) draws them.

- Use one for a choice between two ways to go, for a section about one thing that is on or off, and for a page with nothing on it. Rows, menus, buttons and anything under 100 px tall keep their icons, because a scene that small can't be read.
- Each says what the words beside it say, as something at sea: a bottle with a note for a copy sent away, buoys that signal each other for the mesh, one fish in the open sea or in its bowl for what an agent may do. Where a service runs is always the same three: a satellite for Shebang, a mast on its own island for this machine, a tug towing a tub for another Tubs. Don't give two things the same picture, or one thing two.
- The state is in the picture. On or chosen is whole; off or not chosen is dots, a little fuller while it is pointed at. Keep the switch, the check mark or the words that say it too.
- `card` fills a card behind its words, `band` is the head of a section and melts into it, and `page` stands over the words of an empty page and melts away on every side. Pass the words as `words`, so the sky clears for them and the thing moves beside or below them.
- One picture to a card, and none beside an icon that says the same.

## Typography

Use Archivo with a system fallback. The meter uses a variable 83–130 px score on wide screens and 66–86 px in the narrow layout, with a raised percent sign at 46% of its size. Use proportional figures there and tabular figures for changing rows and settings. Page titles use 28 px, section headings 17 px, body text 15 px and supporting text 13 px. Keep editable fields at 16 px on phones. Use monospace for paths, commands and code.

## Layout

The workspace fills the browser window. Keep one gutter around the panels. The overview uses the space left after alerts and advanced details. On short screens, let the page scroll so controls stay readable.

- **Standard** puts the Stress-o-meter beside one resource stack. Above 1130 px of available overview space, a side column holds service health, links to running apps and a map of mesh members. Narrow layouts move supporting panels below.
- **Advanced** keeps the meter in place. It adds the top consumers of the selected resource and account allowances. Both overviews have a fixed layout. Custom widgets belong to individual tubs.
- **Tub detail** groups the profile image, name, actions and warnings in the header. Put service failures and out-of-memory events above startup and throttling warnings. Show usage against its own limit, with a quantity for uncapped resources.
- **Phone** moves primary navigation to the bottom at 760 px and below. Below 680 px of dashboard space, stack the overview. Use the container width for a component that can also appear in a dialog.

## Elevation & Depth

Use the rim around the workspace and a quiet inset highlight on panels. Put fields and tracks in dark wells. Give menus a solid surface and a shadow to separate them from the page. They open in the top layer, so no box around the button cuts them off, and never need a `z-index`. Reserve backdrop blur for an open popup.

## Popups

A popup is words and fields on the darkened page: no card, icon, X or Cancel. Use `dialog` in the dashboard and `dialog` in the network editor; both supply the behavior below.

- A short title, one line under it only when it says something the title does not, and one glowing button.
- When it is about one thing (a time, a build, a tub, an address), that name goes on its own line, large and bright, with what happens small and dim above it: `title: ['Revert to', '5 mins ago']`. Don't bury the name in a sentence.
- In the line under it, `notable()` makes a name, an address or what is lost bold and white. Mark one or two things, or nothing stands out.
- A field is one line with its name dimmed inside it.
- Escape or a press outside closes it. After typing, the first press outside says “Press again to discard”.
- Something shown once, such as a secret, sets `data-hold`. Only its own button or Escape closes it.
- Going back to an earlier build, publishing one and stopping a preview ask one question and nothing else, with a borderless Cancel beside the action (`confirmDialog` with `cancel`).
- Deleting something you can see on the page hangs it over the dustbin: `bin` in `confirmDialog`, or `dustbin` from [bin.js](tubd/web/bin.js). It is the exact thing from the page, lifted off it, never a redrawn one. Pulling it into the bin and letting go deletes it, the button does the same, and closing the popup sends it back. The lid stays shut until everything the popup asks for is filled in.
- Keep the fact when an action deletes data, ends access or exposes something.
- Agent requests open in a popup ([summon.js](tubd/web/summon.js)). The agent's name is always in the small line, so nobody takes it for Tubs asking. It shows the real card from Settings, never a copy of it. It opens by itself only when the owner is doing nothing else; otherwise it waits in the bar. Presses in its first 0.8 seconds do nothing. Agents ask questions in their own chat; here they only bring settings and keys.
- An app's setup uses the same popup, one step at a time, with the app's name in the small line. Closing it keeps the answers from finished steps, and the app's page says **Finish setup**. The last button says **Start** when the app starts after it. A saved key is offered, never picked for the owner.
- Terminals, logs and other tools draw their own window (`plain` false).

## Shapes

Keep related elements 4–8 px apart. Use 12–16 px between groups and 24–32 px for larger breaks. The workspace gutter scales from 10 to 16 px and panel corners from 18 to 30 px. For a curved cutout, share the adjacent corner’s center and add the gutter to its radius. [drawSea](tubd/web/tide.js) measures the panel and clips the water and artwork together on resize.

## Components

### Identity and pressure

Keep the sailor hat attached to the final letter of the Tubs wordmark.

Tubbie is a blue dolphin with a paler jaw, shown from the chest up. The outfit is a white sailor hat with a blue band and gold badge, red ribbons streaming from behind it, a navy and white sailor shirt, and a red scarf. Only the hat ever comes off. Keep Tubbie flat, with no clay or 3D look, and leave out the back fin. Tubbie is blue on Stable and Nightly, and Nightly changes the sky instead. The app icon is separate artwork, so a change to Tubbie doesn't change it.

[tubbie.js](tubd/web/tubbie.js) draws Tubbie on a canvas: solid shapes with thin dark lines between them, and square dots of one size for the shading and the trail. Don't scale that canvas or add blur to it. After changing the drawing, run `npm run tubbie` from `tubd/` to update the still picture on the setup screens, the owner pages and Tubs Desktop. Respect reduced motion and preserve all state changes when motion is disabled.

[pressure](tubd/web/pressure.js) ranks five-minute load per core, memory and disk by severity, then by percentage. A disk at 89% stays comfortable, so a memory warning at 70% takes priority. Disk enters Sweating at 90% and Critical at 95%. The percentages below apply to CPU and memory.

| Reading | Status | Illustration |
| --- | --- | --- |
| Below 25% | Barely awake | Low water |
| 25% to below 60% | Comfortable | Calm, hat on |
| 60% to below 85% | Sweating | Droplet on Tubbie |
| 85% to below 100% | Critical | Submerged with snout up, mouth open and hat adrift |
| 100% or higher | At capacity | Keep the critical pose and the actual figure |
| No valid readings | Unavailable | Dim the illustration and show a dash |

### Overview panels

Scale resource charts to the space inside the stack. With enough height, add axes and a peak reading. A closed card shows its last two hours in dots along its foot, and the disk card is a tank filled to the reading. The tank turns amber and red with the reading. CPU load per core and CPU usage are different readings. Label the history as usage. Show the Docker breakdown only in Advanced when the report is available.

Picking another range zooms the chart that is there. The end stays at now, the axes count to their new values, and a band shows where the shorter range sits in the longer one, then fades. Never swap in a new chart or a placeholder: a range that is slow to load dims the current one. A new reading in the same range does not animate the axes, and with reduced motion the new range simply appears.

Apps links to one running web service per visible tub. Prefer an active public address, then an external link, then the local network. Mesh is a still preview of the network map, and pressing it opens the map. Show a tub that uses the mesh but is not connected as offline. Leave out tubs that do not use it.

On the Nightly channel the overview is at night: an aurora, a moon and its light on the water, and plankton below. Tubbie dozes off until a shooting star passes. [night.js](tubd/web/night.js) draws it over the same water, so the reading stays as clear as by day.

Activity uses seven rows of hourly squares, with today at the bottom. A square fills with dots as the hour gets busier. Open history for one full-width chart with a range selector, latest value, average and peak. Keep the two-hour CPU and memory samples consistent with the resource cards.

Keep Tubs core in the toolbar. A folder looks like a folder, the same one in the CDN and above the tubs: `folderCard` draws a tab and back, up to three sheets for what it holds, and a front with its name. A tub's sheet is its icon in its color, or its app's logo. Folders are yellow until someone picks a color at the top of their menu, and `folderGlyph` shows that color beside the name everywhere else. Opened from its card, its tubs come out of it one after another, each logo from its sheet to its tile, and go back in when it closes. The folder can be used throughout, a second press or Escape does not wait, and under reduced motion it simply opens. Kept open, a folder is a section with a heading and its tubs beneath, above the rest. Hold a tile to move it. Past another tile's middle it takes that place; held over the middle of a folder or a tub it joins it, and the tile that will take it lights up. Outside its own folder it comes out. Every drag has a menu item that does the same. Choosing a folder for a tub shows those same folders, never a list of names. The one picked takes the tub's icon in while the others step back, then travels to its place on the page behind and becomes the folder there, or its small icon where that is all the page shows. Say "folder" in the interface; `group` is its name in tub.yaml and the API.

Dim paused and stopped tubs while keeping their actions legible. Size action groups to fit their controls.

### Network map

The [network map](tubd/web/mesh/map.js) should feel like plugging in real equipment: each VLAN is a router, and its machines plug into it.

- Let people do things on the map itself: drag a router to place it, drag a wire to connect, pull it out to disconnect. A press does the same as a drag.
- Keep wires from overlapping, and let them leave from any side of a router.
- Use a VLAN's color everywhere it is named, through `rackColor` and `vlanInk` in [vlan.js](tubd/web/mesh/vlan.js).
- Draw one wire for each connection. A new one goes both ways. Edit its ports on the wire, with a **+** for each direction. Incoming is blue.
- Mark traffic that goes through the hub with the hub icon, on the wire and in any control that causes it.
- Show a machine by its own icon and name. Add no counts or status text the map already shows.

### Fleet

Fleet is one page for everything that connects this instance to other machines and people. It has four tabs across the top, on a phone too: Overview, Machines, Network and Sharing. Its sections are built like those in Settings.

- Overview opens first and answers one thing: how the devices connect ([fleet-map.js](tubd/web/fleet-map.js)). It stops at devices. No tubs, sites, agents or switches.
- Read it left to right: friends, your devices, then external services such as Cloudflare and reverse proxies. The leader is on top with a bright edge, then the machine that hosts the dashboard, then the rest on one shared line. On a phone the groups stack beside that line.
- Each card is a name and one short line, and opens the place where it is changed. Never add tags to it. A line moves while it is on and turns to dots when it is off. A friend's line is blue, the rest are white.
- Machines is a plain list ([machines.js](tubd/web/machines.js)), then Connect, then House rules and the API key. Each machine is a row with its agents beside it, and each agent says in a few words what it can open.
- Pressing an agent opens its popup: a row for every other machine with SSH and Sudo, then its permissions in Tubs and Revoke. The switches are nowhere else. Sudo and root are amber, and turning them on asks first; nothing else does.
- Join two entries only when tubd matched them or when nothing else has that name. Otherwise show both.
- Remote control has one switch, in Connect, beside what it allows. The owner can change it from any address of the dashboard.
- Tubs picks each machine's role, the leader and whose private network it follows. Connect never mentions them and nothing asks. Show a row only when a person must act, such as two copies of the settings that disagree. Invitations for people without a Shebang account stay in the closed fold.
- Network is the private network. Its row says where it runs and how many devices it has, with its switch and the map's four views, and the map fills the rest of the window. Without a map to show, the row is a card with its picture. On a phone the map keeps its full height and the page scrolls; a popup or panel that opens in it scrolls into view.
- Call the computers Machines and what is on the private network Devices. Only Overview shows both together, as Your devices.
- Don't add another drawing or list of machines. A new kind of connection goes on one of these tabs.
- With more than one machine, the icon at the top left names the one on screen and its menu leads to the others, in a browser as in Tubs Desktop ([nearby.js](tubd/web/nearby.js)). A machine's own page only leads there: the other opens at its own address, asks for its own sign-in, and can't be started, stopped or changed from here. With one machine there is no bar.

### Tubs Desktop

- The icon at the top left names the machine on screen and switches to another. Opening a tub on another machine switches it too.
- Keep each machine's icon and color with it wherever it appears.
- Machines shows every machine together in the same dashboard. Fleet is the page of the machine on screen. A switch that differs between machines sits halfway.
- Use the dashboard’s own parts and lighting in Desktop: its tub icons and state badges, tiles, tally, switches and round menu. A page about every machine looks like the same page about one. Render all machine pages and the map from the installed app. Fetch the readings and actions from the machine so its version never decides how Desktop looks.
- Connect, discover and choose a leader without being asked. When a person must act, offer it where they already are.
- Tunnel shows a connection as a cable. Its color is the network's, light runs along it only while it is connected, and it turns grey and dotted when it is off. Every drag has a press that does the same.
- Ask for this computer's password only when something is installed, moved to another machine or removed. Say so before the system's window opens.
- Tubs Desktop needs no phone layout. Check it in a tall window instead.

### Onboarding

- Show one step at a time with no side menu, so nobody leaves by accident.
- Remote control starts on in a new setup, in the browser and in Tubs Desktop, beside what it allows and the terms. It needs one approval from Shebang, so the button that leaves the step says so. Switched off, declined or out of reach, setup finishes without it. Never switch on a machine that was set up before.
- Personalize comes first: the name, icon and color, with the result shown above the fields.
- The button is a grey Skip until the step is done, then Next (`stepDone`).
- Fold long choices, such as icons and house rules, as the ground rules say.

### Background

The sign-in screens always show the aquarium, in full. Every other page sits on plain black until someone turns the aquarium on in Settings › General, for that browser only. Keep it dim there and off the Overview. Text over it needs a solid or blurred panel.

### Actions and navigation

Use `icon(name, size)` on the 24-unit grid. Give icon buttons accessible names and visible keyboard focus. Keep tub portraits square and center artwork without stretching it. A tub shows the icon it was given, white on its solid color, or black on a pale one. Without one it shows its app's logo, or its first letter on a color from its name. Use `tubMark` for all of them. Keep short names below the portraits. Mark the current destination with a light fill. Give each form one primary action, with quieter secondary controls. Renaming is the exception: it shows only the address, with the name editable in it. Enter saves, Escape or a press outside leaves it.

### A tub's sections

- Four tabs: Overview, Deploys, Usage and Settings, with the tub's own pages after Overview. Settings holds General, Addresses, Environment, Limits and Automation, then, under a line, Logs, Files and Snapshots. Nothing hides behind More or an Advanced switch.
- Overview starts with who is there now and how many came this week, larger than anything else on the page, because that is what most owners come to see. Then where to open the app, what it uses, and its services, each with its logs one press away. Usage starts with visitors too.
- CPU is always a share of the whole machine, 100% being every core. Never show cores or fractions of one, on the page or in the limits.
- General is a portrait: the icon at 136 px in ripples of its own colour, the folder the tub is in as the folder itself, then Export and Delete as wide buttons with a picture. A tub in no folder shows a dotted one. Delete's picture is the icon coming apart into dots.
- Addresses is a drawing, not a list: the home network on the left, the tub with a row for each service in the middle, the internet on the right. A line runs from each address to the service it reaches, solid and moving while it answers, dotted when paused or stopped. On a phone the columns stack and the lines run down the left edge. Details open in a popup.
- Environment is read before it is changed: what still needs a value first, then settings in plain sight, then secrets as dots. A value turns into a field when pressed. What Tubs fills in is folded away.
- A limit is a tank: how full it is now, with the limit as its rim. No limit is a dotted rim. Under each tank a strip shows the whole machine: this tub, everything else, and what is free.
- Deploys from GitHub is one repository and three switches, so keep it that simple. GitHub's mark is the moon over the sea, whole while pushes deploy and dots while they don't, with the repository and branch beside it. Each switch has an icon in a disc before its words, white while on and grey while off. Everything rarer is in its menu. Braven found a map of it too much: draw a map only where things connect to several others, as in Addresses.
- A task is a ring that fills up until its next run, with the button to run it now in the middle, whose tip says when that is (on a phone, the words under the ring do), its schedule in words, and its last 20 runs as bars, as tall as they took long. A bar opens what that run printed. Never list runs as rows of text.
- Put something new in the card people would look for it in before adding a card, a page or a tab. Fold away what is rarely used.
- The menu beside the tub's name holds only what you do to the running tub, such as Restart and Pause. Export and Delete are in Settings › General. Web addresses are in Settings › Addresses.
- Leave out parts Tubs runs for itself, such as the private network's own service.

### Deploys

- Lead with how long ago the live version was deployed, large, then its branch in colour and its message.
- The tree is newest first with a dot for each deploy. The followed branch is `#22d3f5` and keeps lane 0; seven other colours go to branches by name. Everything else is at 65%, its lines at 45%.
- Only the live dot has the aura and the crown. From the fourth build on, rows fade out; Show all brings them back.
- A branch that merged, closed or stopped is a shadow with barely readable words until it is looked at. Looking at a row dims every other branch to 22%.
- Revert is red and Publish is white. Both appear on hover or focus. On a touch screen they are in the deploy's log.
- Lines stop short of dots through a mask. Never cover them with a filled shape.

### Settings

Use five pages in a menu on the left: General, Account, Apps, Network and Storage. They set up this instance alone. Whatever reaches another machine or person belongs in Fleet. Put a new setting in a section on one of them, never in a tab of its own. On phones the menu is the first screen, and each page shows its title and a way back; beside the menu the title is only for screen readers. A dot on a page says something on it needs a look.

- General opens with this instance at sea: its name over the water, and Tubbie riding it. The swell follows a week of CPU, but it is a decoration: give it no label, number or tooltip. The changes, total traffic served, total visitors and tubs stand below. The changes are a calendar of up to half a year, a square for each day, and open Activity. Traffic served and total visitors cover all tubs, including deleted ones, since counting began, with visitors counted once per day and bars showing the last 30 days. A day before counting began is a dot. CPU, memory and disk have no reading there. Count what the owner, agents and GitHub did, never tubd's own schedule: snapshots taken on time would paint every day the same. It is made to be posted, so keep every word on it large, and never put an address, an account or a tub's name on it. Share makes the same picture at 16 by 9, and the app icons can be left out.
- This instance's icon and name have a card of their own below the scene, as large as its importance: the icon at 104 px and the name beside it, with Rename.
- The two release channels are the same sea by day and by night, and choosing one is also where updates happen. The one in use is whole and holds the installed version, what is ready and the update button at its foot. The other is dots. Don't repeat the version in a row of its own. Choosing Nightly turns the instance's own scene to night before anything is saved.
- Automatic updates are one row that says when, and Change opens the hours on [a circle](tubd/web/dial.js): noon at the top under the sun, midnight at the foot under the moon, the hours a mint band on the rim with each end's hour in its handle. Drag either end, or the band to move both. The hours are the reader's own, kept in UTC. Off breaks the sky up into dots, and a press on the circle turns it on. The popup saves by itself.
- Features holds one row and switch for each part of Tubs that can be left out. Turning one off asks first only when something stops working, and names how much. Its page leaves the sidebar and search while it is off, and its old address offers to turn it on. One that should be on and isn't stays in the sidebar, with its reason and Try again.
- The project's card holds one star, in dots until the reader has starred it on GitHub, then solid gold with a shower of shooting stars, and one more every few seconds. The card glows softly in the star's gold, so it is not missed at the foot of the page.
- Make each section one card, with 16 px between cards (12 px on phones). Its heading carries its one action, and a status only when something needs a look. Add a line under the heading only when the name does not say what the section is.
- Give each section three levels. First, what the owner came to see or change. Then `minorRow`, smaller and quieter, for what they rarely touch. Last, `moreRows`, a closed fold at the foot of the card, for history, lists, prompts and setup used once.
- Pair two short sections on one line from 1180 px (`half` in `settingsPages`). Put lists of short switches in two columns there. Everything is one column on phones.
- Join settings that people think of as one. This machine has one remote control switch, because being seen in Fleet and being controlled from it are the same wish. Never widen access that someone gave earlier: show the switch off and let them press it.
- Build every row with `identityCard`: a name, a short line on it if the name needs one, and its control at the right end. Put readings that nobody edits side by side with `settingFact`, the label small above the value. Split rows with thin lines. Do not put a card inside a section's card.
- Row text starts in one of two places: level with the heading, or beside a 32 px mark. Give a mark only to a person or a brand. Do not add an icon to decorate a name.
- Use one outlined button style in rows. Keep the white button for something waiting to be done, such as Update now.
- Show the connected identity once with its provider mark and action. Keep sign-in and service connections separate. Place the services account below all service controls.
- Visitors' countries are a globe or a flat map, whichever was last chosen, with the list beside it ([world.js](tubd/web/world.js)). They are one sheet: the globe opens and flattens into the map, and rolls up again. A country they came from is solid, brighter for more of them; the rest of the land is dots. A place as small as Singapore gets a ring. Pointing at a row turns the globe to it. [land.js](tubd/web/land.js) is made by `scripts/land.ts`.
- An agent wears the logo of the assistant that uses it, or one for each when several share its account, and a robot when nobody knows. A machine that runs Tubs wears the picture chosen for it in Personalize; the rest show a laptop or a server.
- Whether a tub's visits are counted is that tub's own setting, in the Visitors card beside its addresses. The instance has no Analytics section.
- Shebang services are one list, whatever opened them: say Beta once, beside the heading, with a note on what it gives. A service's row is its mark, its name, what it is for and its switch. Pressing the row opens the apps that use it and its limits, so neither needs a button or a tag on the row. A reading shows only once something is used, and names its limit only when that is near. Usage and limits holds every total.
- Web addresses is a drawing ([tunnel-map.js](tubd/web/tunnel-map.js)) in the look of a tub's own Addresses: tubs on the left, a box for each domain in the middle, the internet at the top right with a line down to every box. What a line leads to is what opens. It is solid and moving while visitors get through, dots while the domain is off, the address is paused or the tub is stopped. On a phone the line runs down the left and each address names its tub.
- A domain's switch is in its box, and is the only thing there besides its name and state. Off is a choice, so nothing warns about it: the box turns to a dotted outline and its logo to grey. On needs no question. Off says how many addresses stop, and never cuts off the person pressing it: it names another way in that works now, or stays on. A domain behind the owner's own proxy has no switch, because Tubs doesn't carry it.
- The end of an address's line is a small ring. Pull it into another tub to have the address open that one, or press it to choose from all of them; on a phone the tub beside the address has a menu with the same. While a line is pulled the tubs that can take it light up, and “All apps” appears in the room kept for it. One popup asks, and says what else changes: a password that no longer stands in front, an app that becomes reachable, one that is left without an address. The line stays in its new tub while it asks and goes back if the answer is no. An address keeps its place in the list, whatever it opens.
- Network is Web addresses and App services. App services (MQTT, TURN, Port relay, Email) are rows of the same kind as Shebang services, built with `serviceRow`: always the same four in the same places, each with the number of apps using it and either its switch or Set up. Where a service runs, its address, its limits and Configure are in the popup its row opens, never on the page. Set up and Configure ask one question, “Where should this run?”, with `placePicker`: a picture for each answer, the one in use marked, and nothing chosen for the owner on a first setup. Under the pictures goes only what the chosen one needs. Words like head, node and relay stay out of it. The owner's own machines, signed in to one account, connect when they press Connect: never ask them to approve themselves on the other one.
- When a setting can't be changed from here, say where it can and link there. Never leave a card with nothing to press if there is a place to send people.
- Never leave a button or a line on its own under a row. Give it a row with a name, or fold it into the row it belongs to.
- Use the instance image on Home, on the phone’s Overview button and in its own card in General. The sailor hat is the default. A camera badge marks the editable image there. Reuse the tub icon picker for library icons, colours and uploads.
- Pair the account holder’s photo or initial with a small Shebang badge at the lower right. Reserve the standalone logo for provider actions. Show Manage account for a Shebang session, and keep verification inside the provider’s own frame.
- Lead with saved settings. Put setup fields in a dialog and keep errors beside the fields.
- Show schedule and capacity as readings side by side. Draw one only when the picture says more than the number, and label what it measures.
- Alerts have no section. Agents and the command line choose what alerts and where it goes; the phone app shows them.

### Numeric settings

Reuse `sliderField` and `sliderStops` in [app.js](tubd/web/app.js). The exact field owns the submitted value. Give common small values finer steps and describe the actual value with units for assistive technology. Typed values can sit between steps. At 585 px and below, put the track on its own row.

Use a segmented choice for Off, Fair and Capped. Only Capped needs numeric limits. Keep port numbers and identifiers as exact fields. Show the unsaved state on change. Require Save or Raise before applying. A disk can only grow.

## Do's and Don'ts

- Keep the status word and score readable at every water level.
- Show failures in context and link to the relevant action.
- Preserve a typed value when another setting changes. Flag conflicts before saving.
- Avoid repeating the same CPU or memory reading across multiple panels.
- Never turn a missing sample into zero usage. Draw the gap in dots.
