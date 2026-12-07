---
name: add-notation
description: Checklist for adding a notation to the BrainToMiouze score model (a new articulation, ornament, line, clef, tuplet kind…) through the whole chain: model types, validation, MusicXML export and import, XSD, Verovio display, score view for the LLM, playback, test score. Use whenever the Score model gains a field or a MusicXML element, even before any agent tool uses it.
---

# Add a notation

Everything is derived from the internal model (`src/engine/model/types.ts`): MusicXML (export and display), the text view for the LLM, playback and the `.btm` project file. A notation is only done when it goes through all of them and comes back unchanged from an import.

If an agent tool must write it, finish this checklist first, then follow the `add-tool` skill.

## 1. Model

- Add the field to `src/engine/model/types.ts`. Prefer an optional field, so that older sessions in IndexedDB and older `.btm` files still load (read it as `x ?? default`, like `score.captures ?? []`).
- Durations in exact fractions (`fraction.ts`), pitches as real pitches with explicit accidentals, ids from `nextId` if the element must be addressable (Verovio keeps the ids of notes, rests, measures, slurs and hairpins in the SVG; not those of dynamics or trills).
- If the change is not optional or changes a meaning, bump `PROJECT_VERSION` and add a step to `migrateProject` (`src/project/format.ts`), and update the zod schema of the project file there.
- Invariants go in `validateScore` (`src/engine/validate.ts`), which runs after every tool call: a violation is reported as an internal engine error, so it must describe a real bug.
- Operations that rewrite a zone (`timeline.ts` `writeEvents`) must carry or drop the new data consistently: check what happens when a note carrying it is split at a barline, tied, overwritten or erased (`delete`), transposed and doubled (`double` copies dynamics, slurs and articulations).

## 2. MusicXML export (`src/engine/export/musicxml.ts`)

- Follow MusicXML 4.0 element order: the XSD is strict about sequence. For a piano part, check `<staff>` on notes and directions, and numbering of slurs, hairpins and trill lines from 9 for the second staff.
- Add a test in `src/engine/export/musicxml.test.ts`.
- Validate against the XSD (needs `xmllint`; the test skips without it):

  ```bash
  npm run validate:xml
  ```

- If the notation is useful for the MVP, add it to the test score (`src/engine/fixtures/testScore.ts`). The snapshot test then updates `examples/test-score.musicxml`: review the diff of that file, it is what André opens in MuseScore.
- MuseScore Studio is the external player: check how it imports the element (known gap: `<accidental-mark>` is ignored in 4.6). Note any gap in « Limites connues » of CLAUDE.md, and in the prompt if the agent should mention it in its summary.

## 3. MusicXML import (`src/engine/import/musicxml.ts`)

- Read the element back, mirroring the export. Use only `childNodes`, `nodeName`, `getAttribute`, `textContent` (the parser is passed in: `DOMParser` in the browser, `@xmldom/xmldom` in tests).
- What the model cannot hold is skipped and reported with `ImportWarnings` (`warnings.ts`, French messages grouped by kind with the measures), never refused.
- The round trip in `src/engine/import/musicxml.test.ts` (export → import → export, ids removed) must stay identical for the test score, the scripted corpus and the files of `docs/corpus-runs/`.
- If MuseScore writes the element differently from our export, extend `src/engine/import/fixtures/musescore-style.musicxml` and its test.

## 4. Display (Verovio)

- `src/render/verovio.test.ts` renders under Node: check the element appears in the SVG (by its id or class).
- If it must be selectable or highlighted, check the id survives in the SVG and that the UI selection code (`src/ui/`) maps it back to the model.
- Look at it: run the app (`npm run dev`, then « ⋯ → Partition de test ») and take a screenshot with Playwright, at phone width too.

## 5. Text view for the LLM (`src/engine/scoreView.ts`)

- The model must see what it wrote, in the same words as the tools (English, pitches like `Eb3`). Keep it short: the view is sent with every command.
- Update `src/engine/scoreView.test.ts` (or the closest test) with the new output.

## 6. Playback (`src/playback/events.ts`)

- If it changes what is heard (articulation length, ornament, tempo), add it to the events and test it in the playback tests; otherwise say in « Limites connues » that it is not played.

## 7. Checks and documentation

```bash
npm run check
```

```bash
npm test
```

```bash
npm run format
```

Then the Playwright tests that touch the display or the import (`npx playwright test e2e/import.spec.ts e2e/smoke.spec.ts --trace off`).

Update CLAUDE.md (in French): « Règles » if a new modelling rule appears, « Limites connues » for what is not exported, imported, displayed or played. Add an entry for the work to `docs/journal.md`.
