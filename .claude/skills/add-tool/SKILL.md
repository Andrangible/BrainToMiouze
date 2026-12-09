---
name: add-tool
description: Checklist for adding or changing an agent tool in BrainToMiouze (Zod schema in src/agent/tools.ts, engine operation in src/engine/ops/, prompt, strict-mode limits for Claude, tests, corpus). Use when a new tool is added, a tool's parameters change, or a new notation reaches the agent.
---

# Add or change an agent tool

A tool is **one Zod schema** in `src/agent/tools.ts` plus **one engine operation** in `src/engine/ops/`. The schema gives the TypeScript types, the runtime validation of the model's arguments, and the JSON Schema sent to every provider (`toolSpecs()`). The engine stays the only code that changes a `Score`.

Work through the steps in order; skip only those that clearly do not apply, and say which ones in the final report.

## 1. Engine operation (`src/engine/ops/<name>.ts`)

- Signature: `(score: Score, input) => OpResult` (`src/engine/ops/errors.ts`): `changedIds`, `warnings`, `summary`.
- The operation mutates the score it receives: the agent loop already runs each call on a copy (one command = one transaction), so do not clone.
- Errors: throw `EngineError` with a message **for the LLM**, in English: staff, measure, reason and, when possible, the fix ("Measure 5 does not exist on p2 (last measure: 4); write measure 5 first or use measure 4").
- Reuse the helpers instead of rewriting measures by hand:
  - `buildEvents` (`insertNotes.ts`, from `NoteInput[]`) then `writeEvents` (`timeline.ts`) to rewrite a zone of a staff: splits at barlines, ties, rests, new measures, and `reanchorDirections`;
  - `selection.ts` to resolve `{staff, measures}` or note ids;
  - `position.ts`, `pitches.ts`, `staves.ts` for positions, pitches (Tonal) and staff lookup.
- Rules of the model (see CLAUDE.md, « Règles »): exact fractions, never floats; full measures after every operation; real pitches with explicit accidentals (`Eb3`); ids from `nextId` (`n…` heads, `e…` events), never reused.
- Range: out of the instrument's range is a **warning**, not an error.
- A piano is two staves of one part: the tool targets one staff (one hand); removing a hand removes the whole piano.

## 2. Schema and registration (`src/agent/tools.ts`)

- `z.strictObject({...})`, each field with `.describe(...)` in English, written for the model (default values, units, examples).
- Only keywords every provider accepts: **no** `min`/`max`, `minItems`/`maxItems`, lengths or formats. The engine checks ranges and throws `EngineError`.
- **Required properties first**: with strict tools Claude writes the keys in schema order, so an optional key placed before a required one can no longer be written once the required one is out (a note started with `duration` lost its `chord`).
- **No property name may start another one in the same object** (`pitch` / `pitches`): with strict mode Claude could not write the second one and made up other keys. Pick another word (`chord`). `providers.test.ts` fails otherwise.
- snake_case in the schema, camelCase in the engine: map in `run` when needed (see `add_dynamic`, `set_key_time`).
- Add the tool with `defineTool({...})` to `TOOLS`. Tools answered by the person (`ask_user`, `record_audio`) are separate constants handled by the agent loop (`src/agent/agent.ts`), not entries of `TOOLS`.
- `readOnly: true` for a tool that only reads (no undo step).

### Strict mode for Claude (`src/agent/providers/claude.ts`)

`strictTools()` makes the tools strict **in the order of `TOOLS`** while `STRICT_LIMITS` holds over the whole request: 24 optional parameters (nested ones included), 16 unions, 20 tools. Consequences:

- A tool placed late, or one more optional parameter on an early tool, can push tools out of strict mode. Non-strict tools are still validated by Zod, but the model makes more mistakes on them.
- After the change, print which tools are strict and compare with the list in CLAUDE.md (« Règles de l'agent »: currently `add_staff`, `set_key_time`, `insert_notes`, `insert_pattern`, `transpose`, `double`, `ask_user`, `record_audio`):

  ```bash
  npx tsx -e "import {toolSpecs} from './src/agent/tools'; import {strictTools} from './src/agent/providers/claude'; const s=toolSpecs(); const f=strictTools(s); console.log(s.map((t,i)=>(f[i]?'strict ':'       ')+t.name).join('\n'))"
  ```

  If the list changed, say so to the user and update CLAUDE.md.

- The API also refuses strict tools whose schemas compile into too large a grammar (400 "The compiled grammar is too large"), which no count predicts: one more required integer on `insert_notes` was enough on 9 Dec. 2026. After any change to a strict tool's schema, run `npm run check:strict -- --margin` against the real API (Haiku, a few cents; a key in `ANTHROPIC_API_KEY` or `BTM_ANTHROPIC_API_KEY`). If refused, mark the least error-prone strict tool `notStrict: true` (a flat schema). The adapter also retries with one strict tool less after such a refusal, but every page then pays one refused request.
- The strict tools use 23 of the 24 optional parameters. A new parameter on a strict tool should rather be required in the JSON Schema with a Zod default (`z.int().default(1)`, as `voice`): a required parameter does not count, `sanitizeSchema` drops the `default` keyword, and calls that omit it still parse.
- Nothing in the tool list may vary between requests (order, descriptions, dates): it would break the prompt cache.

## 3. Prompt (`src/agent/prompt.ts`)

- Add a line to `SYSTEM_PROMPT` only when the model needs a default or a reading rule the description cannot carry (see « Defaults when the command does not say »). Keep it in English; the summary language comes from `LANGUAGE_REMINDER`.
- Never put per-command content (dates, score state, captures) in the system prompt: it goes in `userMessage`.

## 4. Notation, export and import (if the tool writes something new)

- Model type in `src/engine/model/types.ts`, then `validateScore` (`src/engine/validate.ts`) if the new data has invariants.
- Export: `src/engine/export/musicxml.ts`, with a test in `musicxml.test.ts`; it must stay valid for the XSD (`npm run validate:xml`, needs `xmllint`).
- Import: `src/engine/import/musicxml.ts`; the round-trip test (export → import → export, ids removed) must stay identical.
- Score view for the LLM: `src/engine/scoreView.ts`, so the model sees what it wrote.
- Display in the test score (`src/engine/fixtures/`) if useful for the MVP; `examples/test-score.musicxml` is regenerated by the snapshot test.
- Playback (`src/playback/events.ts`) if it changes what is heard.

## 5. Tests

- Engine: a Vitest test next to the operation (`ops.test.ts`, `ops3.test.ts`, `piano.test.ts`…): normal case, `EngineError` cases with their message, full measures afterwards (`validateScore`).
- Agent: `src/agent/agent.test.ts` if the loop treats the tool specially.
- Corpus: if the tool answers a corpus command, add or update the entry in `src/corpus/commands.ts` with `expected`, `check` and `reference.toolCalls` (the scripted provider replays them: `?provider=scripted` in the app, `corpus.test.ts`, `e2e/agent.spec.ts`).
- UI: `HistoryPanel.svelte` shows calls as `name + JSON`; nothing to do unless the tool needs a special display.

## 6. Checks before committing

```bash
npm run check
```

```bash
npm test
```

```bash
npm run format
```

Run the Playwright tests touched by the change (`npx playwright test e2e/agent.spec.ts --trace off`, for example). A real-model run costs money: propose it with the `run-corpus` skill, do not start it unasked.

## 7. Documentation

Update CLAUDE.md (in French): the tool tables (« Outils du MVP » or the audio tools), the strict list, the arborescence if a file was added, and « Limites connues » if the tool lifts or adds a limit. Add an entry for the work to `docs/journal.md`.
