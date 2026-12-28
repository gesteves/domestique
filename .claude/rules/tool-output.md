---
paths:
  - "src/tools/**"
  - "src/schemas/**"
  - "src/utils/format-units.ts"
  - "src/utils/hints/**"
  - "src/utils/streams.ts"
  - "src/utils/race-*.ts"
  - "tests/tools/**"
---

# Tool output

## Descriptions

Tool, field and hint text says what a tool does, not how the model should behave. Policy belongs to the user or their skills, and Anthropic's connector review criteria reject descriptions that tell Claude how to behave.

- Do say: what it does and returns, when it fits and which tool fits better, limits, side effects (what it deletes or overwrites, whose name it writes under), and what a call needs to work (e.g. a TrainerRoad name verbatim).
- Don't say: when to ask or not ask the user, what to offer or recommend, how to coach, or how to present the reply. State the fact behind the rule instead ("appears under the athlete's name", not "never post without asking").
- Confirmation is the client's job: set `destructiveHint` and `readOnlyHint` correctly.
- Hints (`src/utils/hints/`) report a finding and may name the relevant tool; they don't tell the model to act on it.
- Name other tools exactly (`get_todays_summary`), and only when they're always registered or the text is conditional.
- Put the most important facts first, and keep a description under 2,048 characters: older Claude Code versions cut it there.

## Server instructions

`src/tools/instructions.ts` holds what no single description can say: what Domestique covers and how its tools and IDs fit together. Clients that load tools on demand see only it and the tool names at first. The rules for descriptions apply, and it names only tools and services the athlete has.

## Size

- Claude takes about 150,000 characters in a tool result, and Claude Code moves one over 50,000 characters (or 25,000 tokens) to a file. Lists leave out what `get_workout_details` has (`toListedWorkout`), and text that repeats on every row goes on none or only where it changes.
- A tool whose result grows with its arguments sets `narrowWith` in `src/tools/index.ts`: past `MAX_RESULT_CHARACTERS` the call fails and says that, rather than being cut.

## Errors

- Throw `ToolInputError` or another `ApiError` for anything the model should read. The message of any other error is only logged.
- A write that timed out or got a 5xx may have gone through (`outcomeUnknown`, set in `src/clients/http.ts`). For a tool without `idempotentHint` the wrapper turns that into "may or may not have been saved" with `can_retry: false`, so give such a tool a `checkWith` that says where to look, and set `idempotentHint` only when a repeat changes nothing more.
- When the client disconnects, a tool's outbound requests stop (`src/utils/cancellation.ts`): a read-only tool's at any time, another tool's only before its first write. `src/clients/http.ts` handles it; a client that calls `fetch` itself has to use `cancelSignal` and `throwIfCancelled`. Never for a token refresh.

## Units

Tool responses use **unit-in-value** strings.

- Emit `weight: "75.9 kg"`, `max_hr: "165 bpm"`, `recovery_score: "82%"`, not `weight_kg: 75.9` or `max_hr: 165`. Field names describe the metric, not the unit.
- Use the helpers in `src/utils/format-units.ts` (plus `withUnit` for one-offs). `formatStride` for stride length, `formatHeight` only for athlete stature, `formatLength` for elevation/altitude.
- Field descriptions in `.describe()` don't name units: describe the metric (`'Average heart rate'`). Formatters follow athlete prefs via `runWithUnitPreferences` (`src/utils/unit-context.ts`), so unit-named descriptions go stale.
- Bare numerics only for unitless scores (TSS, CTL/ATL/TSB, IF, RPE, 1–4 wellness scales) and counts (`activities`, `lengths`, `steps`).
- **Exception: streams.** Per-sample arrays (`get_activity_streams`) are `{ name, unit, values: number[] }` per channel, values converted to the athlete's units. Gaps are `null` and keep their position: `removeNullFields` leaves nulls inside numeric arrays. Helpers in `src/utils/streams.ts`.
- **Exception: view data.** Extra data an MCP Apps view needs (e.g. the full power curve) rides in the result's `_meta["domestique/view"]`, never in `structuredContent`, so the model doesn't see it: return `withViewData(result, data)` from the handler (`src/utils/response-builder.ts`). Like streams, it's bare numbers in the athlete's units.

## outputSchema

- Clients check results against the schema they fetched when they connected, so a deploy can break open sessions. Adding a field is safe as long as every object is open (`z.looseObject`, or `.passthrough()`; a test checks); a required field that goes away isn't, so make it `.optional()` in an earlier release than the one that drops it.
- Claude Code doesn't show output schemas to the model, only checks results against them. Anything the model needs to read a result right (a sparse field, an unusual scale) also goes in the tool's description or the value itself.
- Every tool needs an `outputSchema` (in `src/schemas/index.ts`). Handlers return a JSON object: wrap arrays at the registration site, e.g. `{ strain: await this.currentTools.getStrainHistory(args) }`. Field descriptions live in `.describe()` and ship via `tools/list`.
- `buildToolResponse` strips every `null` before validation, so a nullable output field must be `.nullable().optional()` (or `.optional()`), never `.nullable()` alone. `tests/tools/output-schema-conformance.test.ts` enforces this.
- No underscore-prefixed property names: MCP Inspector strips `_*` as protocol-private, then flags the value as an unexpected property. `_meta` is only for genuine out-of-band metadata.

## Races

Races come from two sources. Single-discipline races come from Intervals.icu (`IntervalsClient.getRaces`; priority is native). Triathlons come from TrainerRoad, with A/B/C extracted by `src/utils/race-priority-classifier.ts`, which returns `null` rather than guessing. `mergeRaces` (`src/utils/race-utils.ts`) merges by `name + sport + date`: Intervals.icu wins non-triathlon collisions and TrainerRoad wins for `sport: 'Triathlon'`.
