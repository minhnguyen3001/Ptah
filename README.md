<p align="center">
  <img src="public/favicon.svg" alt="Ptah" height="64">
</p>

<p align="center">
  <b>A real-world city simulator you can redesign in your browser</b><br>
  <br>
  Search almost any place on Earth, walk its real streets and buildings in 3D, change them,<br>
  and watch simulated people, cars, bikes, buses and trains react to your plan.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/status-under%20development-DFB317" alt="status: under development">
  <img src="https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white" alt="TypeScript 5">
  <img src="https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black" alt="React 18">
  <img src="https://img.shields.io/badge/three.js-WebGL2-000000?logo=threedotjs&logoColor=white" alt="three.js, WebGL2">
  <img src="https://img.shields.io/badge/Vite-5-646CFF?logo=vite&logoColor=white" alt="Vite 5">
  <img src="https://img.shields.io/badge/Web%20Workers-simulation-4B5563" alt="Simulation in a Web Worker">
  <img src="https://img.shields.io/badge/Vitest-Playwright-6E9F18?logo=vitest&logoColor=white" alt="Vitest and Playwright">
  <img src="https://img.shields.io/badge/hosting-%240%20(GitHub%20Pages)-2ea44f" alt="hosting: $0, GitHub Pages">
  <img src="https://img.shields.io/badge/license-BSD--3--Clause-0A7BBB" alt="license: BSD-3-Clause">
</p>

<p align="center">
  <a href="https://minhnguyen3001.github.io/Ptah/"><b>Play it now</b></a> &nbsp;|&nbsp;
  <a href="docs/how-to-play.md">How to play</a> &nbsp;|&nbsp;
  <a href="docs/ARCHITECTURE.md">System design</a> &nbsp;|&nbsp;
  <a href="docs/PERFORMANCE.md">Performance</a>
</p>

![The Chicago Loop in 3D: skyscrapers, the river, parks and the lake, with the planning advisor and urban-impact dashboard on the right](docs/images/hero-aerial.jpg)

*A real screenshot of the [live site](https://minhnguyen3001.github.io/Ptah/) (Chicago Loop, 07:30 on a weekday, simulation running).*

No install, no account, no backend. Best in a recent Chrome or Edge on a desktop or laptop.

## What you can do

| | |
|---|---|
| 🌍 **Explore any city** | Search a city, street, landmark or `lat, lon`. Eight featured cities load instantly: Chicago, Manhattan, Saigon, Amsterdam, Shibuya, San Francisco, Hong Kong and London. |
| 🏙️ **See it in 3D** | Real buildings, roads, rail, water, parks and hills, about 10 km across. Switch to a flat 2D plan any time. |
| 🛠️ **Redesign it** | Place or demolish buildings, draw roads, zone whole blocks, draw bus and metro lines. Undo and redo work for everything. |
| 🚦 **Watch it live** | Thousands of simulated people drive, cycle, walk and ride transit, with traffic lights, jams and crowds. |
| ⏰ **Pick a time** | Jump to the morning rush, midday, the evening rush or night. |
| 📊 **Measure the impact** | Compare **Original** and **Proposed**: housing, jobs, walk access to transit and parks, congestion by hour. |
| 🔗 **Share it** | Copy a link that holds your whole plan, or save a picture of the view. |

![The same city from street level: textured buildings, painted crosswalks and lane lines, and traffic](docs/images/hero-district.jpg)

New to it? The [2-minute guide](docs/how-to-play.md) covers the controls, the eight tools and the dashboard.

## How it works

Everything runs in your browser. The site is static files on GitHub Pages, which is why hosting costs $0.

```mermaid
flowchart LR
    D(["🌍 OpenStreetMap, terrain, vector tiles"]) -->|"load, cache, parse in a worker"| W["🏙️ World model"]
    E(["✏️ Your edits"]) --> P["📐 Proposed city"]
    W --> P
    P --> R["🎨 3D view (three.js) or 2D plan"]
    P --> S["🚦 Simulation (Web Worker)"]
    S -->|"agent positions"| R
    S --> M["📊 Dashboard, advisor, charts"]
```

- **The real city is never changed.** A scenario is the untouched map plus an ordered list of your edits, so **Original vs Proposed** is one click and a share link is just that list, compressed.
- **The simulation runs in a Web Worker**, so the 3D view stays smooth. It advances on wall-clock time, so a slow GPU does not slow the city.
- **The two views share one interface**, so every planning tool works in 3D and in the 2D plan.
- **Streets are painted in the shader**, so lane lines, crosswalks and stop lines follow the road and never flicker.

Design notes and decisions: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/DECISIONS.md](docs/DECISIONS.md).

## Quick start

| Goal | Command |
|---|---|
| Try it, nothing to install | open the [live site](https://minhnguyen3001.github.io/Ptah/) |
| Run it locally | `git clone https://github.com/minhnguyen3001/Ptah.git && cd Ptah && npm install && npm run dev` → http://localhost:5173 |
| Unit tests | `npm test` |
| Typecheck and production build | `npm run build` |
| Build as it is deployed (`/Ptah/` base path) | `npm run build:pages` |
| Browser tests (needs internet, about 15 min with software rendering) | `npx playwright install chromium`, then `npx playwright test` |

You need [Node.js 20 or newer](https://nodejs.org/) and [Git](https://git-scm.com/). No API keys.

## Results so far

Measured, not estimated:

| Check | Result |
|---|---|
| Frame rate, Chicago views, Apple M2 with a real GPU (Chromium, High quality) | 60 fps, on the live site too, no console errors |
| Unit tests (Vitest) | 100 passing |
| Browser tests (Playwright, software rendering) | 24 of 26 in parallel; the other 2 passed when run alone (1.7 min each against a 120 s timeout) |
| Simulation tick, 900 agents, Shibuya, 850 m ([details](docs/PERFORMANCE.md)) | worst case 37 ms, off the main thread (measured 2026-11-17) |

Not measured yet: weak GPUs, old laptops, phones and tablets. Software rendering got slower after the ground and lighting update (the browser suite now takes about 17 minutes against about 11.5).

## Repository

```
src/geo/       map data: OpenStreetMap parsing, 1 km tiles, vector-tile city ring, terrain, parse worker
src/sim/       road graph, routing and the agent simulation (plain TypeScript, no graphics)
src/project/   edits, zoning, undo/redo, share links, saving
src/render/    3D engine, 2D plan, streets, surfaces, facades, sky, trees, signals, models
src/ui/        screens, panels, dashboard, advisor, tour
public/        pre-built city packs and tiles, CC0 textures, skies and tree images
scripts/       data builders      e2e/   browser tests      docs/   design, decisions, performance
```

## Where the data comes from

| Data | Source | License |
| --- | --- | --- |
| Buildings, roads, rail, water, parks, venues | [OpenStreetMap](https://www.openstreetmap.org/copyright) via the public Overpass API | ODbL |
| Wider city around you (the outer ring) | [OpenFreeMap](https://openfreemap.org/) vector tiles | ODbL / OpenMapTiles |
| Hills and terrain | [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) | Open data |
| Place search | OpenStreetMap Nominatim | ODbL |
| Hourly pattern, within 5 km of Midtown Manhattan | NYC DOT [Automated Traffic Volume Counts](https://data.cityofnewyork.us/d/7ym2-wayt), Manhattan, 2022–2025 | NYC Open Data, no use restrictions ([Admin. Code §23-502](https://nycadmincode.readthedocs.io/t23/c05/index.html)) |
| Hourly pattern, within 5 km of Shibuya | 「断面交通量情報」, [Japan Road Traffic Information Center](https://www.jartic.or.jp/service/opendata/), October 2026 | [JARTIC terms](https://www.jartic.or.jp/d/opendata/riyou_kiyaku.pdf), CC BY 4.0 compatible |

The hourly patterns are derived from those counts, accessed 8 December 2026 (averaged by hour, holidays left out, scaled to the busiest hour) by `scripts/build-demand-profiles.ts`; the publishers did not make or endorse them. Only the time-of-day shape and the weekend-to-weekday ratio are calibrated, never traffic volumes, and the motor-vehicle shape is assumed to apply to all trips. Everywhere else, and for public holidays, the hourly curve is a hand-made assumption.

Featured cities ship as pre-built files, so they load fast without busy public servers. Other places load live, which can take 30–120 seconds per area when those servers are busy.

Photo textures, skies and tree images are CC0 or CC-BY; credits are in [ASSETS-CREDITS.md](ASSETS-CREDITS.md).

## Limitations

- **Results are illustrative, not forecasts.** The people are synthetic, and travel habits per country are assumptions. Do not use it in place of professional traffic or planning studies.
- Estimated data is labelled. A building height can be *measured*, *from floor count*, *estimated* or *changed by you*, and a layer highlights the estimates.
- Buildings in the outer ring are for viewing only. **Load detail here** makes an area editable.
- Generated bus routes are not real timetables. Mapped subway lines use distinct but not official colours.
- Vehicles and people are simple procedural models, and some looks are still rough (repeating sidewalk pattern, flat-looking trees from above, no ambient occlusion).
- Plans are saved in your browser only. Use a share link to move a plan to another device.

## Contributing

Run `npm run build && npm test` before committing, and keep `src/sim` free of three.js and DOM code. Every push to `main` is tested and deployed automatically to GitHub Pages (`.github/workflows/pages.yml`).

## License

Code: [BSD 3-Clause](LICENSE). Map data keeps its own licenses (see above).
