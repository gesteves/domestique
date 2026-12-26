---
paths:
  - "src/views/**"
  - "src/tools/views.ts"
  - "src/utils/curve-view.ts"
  - "tests/views/**"
  - "tests/tools/views.test.ts"
---

# MCP Apps views

Five views (`workout`, `training-load`, `curve`, `today`, `weather`) render tool results inline in Claude and other MCP Apps hosts. Each is a React app in `src/views/<name>/`, built by `npm run build:views` (`src/views/build.mjs`, Vite + `vite-plugin-singlefile`) into one self-contained `src/views/dist/<name>.html`. `src/tools/views.ts` serves them as `ui://domestique/<name>.html` resources; a tool names its view with `view:` in `src/tools/index.ts`.

- **Build before testing a view.** `npm run dev` doesn't rebuild views: after changing one, run `nvm use && npm run build:views` (or `node src/views/build.mjs <name>`) on the host, since the dev container mounts `src/` read-only. The server rereads the HTML outside production. `npm run build` builds them before `next build`, and `next.config.ts` traces `src/views/dist` into the standalone output.
- **Licenses ship with the view.** The build (`src/views/licenses.mjs`) puts the license of every bundled package in a comment at the top of each page. Code or data copied from a project instead of installed goes in its `COPIED` list.
- **Mount with `mountView`** (`src/views/shared/mount.tsx`): it adds the error boundary, and skips mounting outside a browser so tests can import a view. `tests/views/views.test.ts` renders views with `react-dom/server`, mocking `useView` with a result; anything async (callTool, effects) needs a real host.
- **No app-only tools.** Text-only clients would list them. A view gets extra data from `_meta["domestique/view"]` (`withViewData`), and interacts by calling model-visible tools with `callTool` (e.g. `get_activity_streams`, `get_training_load_trends` for a new range). Treat that `_meta` as a shortcut: a host may not pass it on, so a view must still work without it (the training load view refetches daily rows; the curve view falls back to the best efforts).
- **Host tokens, transparent page.** Colors, text, borders, radius and font come from the host's CSS variables, with `light-dark()` fallbacks in `src/views/shared/view.css`. `light-dark()` must stay native (`cssTarget` in `build.mjs`): the transpiled fallback follows the OS theme, not the host's.
- **Metric colors are fixed per metric**, in every view: power violet, heart rate red, speed and pace aqua, cadence amber, fitness blue, fatigue magenta, temperature orange, precipitation sky blue, wind olive (`METRICS` in `src/views/shared/metrics.ts`). Workout panels stack in that order (power, heart rate, speed or pace, cadence), which passes the dataviz palette validator on #ffffff and #30302e. A comparison period, or a variant of the same metric (feels like, gusts, thunderstorms within the chance of rain), is neutral and dashed, never a second hue. Status words (form zones, HRV) use the status colors with an icon, never a series color.
- **Air quality is drawn in ink over the US index's own band colors** (`US_AQI_BANDS` in the weather view), each band named in the plot. Other countries' indexes get no bands: their numbers differ.
- **The route map** (`src/views/workout/map.tsx`) is the only thing that loads from outside: Zwift's world images and, with `MAPBOX_ACCESS_TOKEN`, Mapbox tiles. `src/tools/views.ts` allows those origins for the workout view alone, and puts the token in its HTML (`<meta name="mapbox-token">`). An activity is a Zwift one by `zwift_url` or `device`, never by coordinates: many worlds sit on the real place. New worlds come with `zwift-data` updates; an unknown one shows the route alone. The route is ink with a casing, never a metric color. Inline it doesn't pan or zoom, so it can't catch the chat's scrolling. Keep the Mapbox logo and credits: its terms require them. Fullscreen, each Zwift segment's start has a number, the same one as in the list beside it.
- **No dual axes.** Two units means two panels sharing the x-axis and crosshair.
- **Inline limits** (Claude's guidelines): at most five readouts and two actions, no menus or nested scrolling, skeletons rather than spinners. Dense detail goes in fullscreen, which only views that offer it request.
- **Gestures only.** `sendMessage`, `openLink` and `requestDisplayMode` run from a click, never on load. A click or tap on a chart only selects a point; a button opens links, so exploring a chart never leaves the chat. Whatever the pointer can do on a chart, the keyboard can too: arrow keys move the crosshair, and Enter picks a point, or starts and ends a section. Name the assistant with `assistantName(app)` (Claude, ChatGPT, or nothing for other hosts); hide the button when the host can't take messages.
- **Copy:** sentence case; "Fitness", "Fatigue", "Form" and "Load" (not CTL/ATL/TSB/TSS, except spelled out once in tooltips); errors say what happened and offer "Try again".
