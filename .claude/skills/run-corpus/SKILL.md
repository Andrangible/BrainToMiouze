---
name: run-corpus
description: Run the BrainToMiouze test corpus (or the audio corpus) against a real LLM with npm run corpus, read the results, and record a reference run in docs/corpus-runs/ and CLAUDE.md. Use when asked to measure a model, a prompt or tool change, or to compare providers. Real runs cost money or free-tier quota.
---

# Run the corpus with a real model

`npm run corpus` (`scripts/run-corpus.ts`) chains the commands of `src/corpus/commands.ts` (22 entries) or `src/corpus/audio.ts` (7 entries, `--corpus audio`) on a fresh score, with a real provider, and checks each result with the entry's `check`.

## 0. Before any real run

- **Ask the user first**, always before any model more expensive than Haiku (Opus, Sonnet), even for a few `npm run replay` runs: say which provider, model and corpus, and the expected cost. Reference costs per full run: Haiku 5.5 ≈ $0.02 (main) / $0.01 (audio); Opus 5.5 ≈ $0.55 (main) / $0.25 (audio). Gemini free tier: about 20 requests per day and per model, while a full main run needs about 45: use `--upto` or several models with `--resume`.
- Run the free checks first; a real run is only worth it once they pass:

  ```bash
  npm test -- src/corpus
  ```

- Keys come from the environment only: `ANTHROPIC_API_KEY` or `BTM_ANTHROPIC_API_KEY` (Claude), `GEMINI_API_KEY`, `OPENAI_API_KEY`. Never ask for a key in the chat and never write one to a file. If none is set, tell the user which variable to set in the environment's settings and stop.

## 1. Run

Claude Haiku 5.5 (the default provider and model), with a budget cap:

```bash
npm run corpus -- --budget 0.10
```

Other usual forms:

| Need                                          | Options                                                                                                                    |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Opus 5.5                                      | `--model claude-opus-5-5 --budget 1`                                                                                       |
| Effort                                        | `--effort low` (default `medium`)                                                                                          |
| Audio corpus (J5)                             | `--corpus audio` (real takes from `corpus-audio/` if present, otherwise synthetic; transcription under Node takes a while) |
| Only the first N entries                      | `--upto 3`                                                                                                                 |
| Gemini                                        | `--provider gemini --model gemini-3.5-flash`; `--list-models` for current names                                            |
| Local model                                   | `--provider ollama --model gemma4:e4b` (`--base-url` if not on localhost)                                                  |
| Resume a stopped run (quota, budget, network) | `--resume corpus-runs/<dir>` (optionally `--from N`, and another `--model`)                                                |
| Slow free tiers                               | `--pause 4000` (ms between commands)                                                                                       |
| Output folder                                 | `--out corpus-runs/<name>`                                                                                                 |

Run it in the background (a full run takes a few minutes) and read the log when it ends. Each request is logged with its tool calls, duration, tokens and running cost; the end line gives `N/M commandes vérifiées réussies` and the folder. The exit code is 0 only if every entry up to `--upto` passed.

A provider failure (quota, key, network) is not saved as a result: resume with the printed `--resume` command.

## 2. Read the results

The run folder (`corpus-runs/`, ignored by git) holds `progress.json`, `transcript.json` and `score.musicxml`. For each entry of `transcript.json`: `passed`, `problems`, `summary`, `calls` (with `ok` and the engine's error for refused calls), `warnings`, `questions`, `usage`, `durationMs`, `requests`.

Report to the user, in French:

- the score (passed / checked), the cost and the median request time;
- every failed entry: command, expected result, what the model did, the `problems`, and whether it looks like a model error, a prompt gap, a tool schema issue or a check that is too strict;
- refused tool calls (`ok: false`) even when the entry passed: they show schema or description problems;
- summaries or questions in English (counted as problems by `src/corpus/language.ts`) and clumsy French;
- for audio runs, the tempo, grid and octave choices and the uncertain notes reported.

Compare with the previous runs of the same model in `docs/corpus-runs/README.md` before concluding: one failure in one run is not systematic (Haiku failed command 6 once, then passed).

Render the final score if useful (`src/render/verovio.ts` works under Node) or validate it:

```bash
xmllint --noout --nonet --schema tools/musicxml-xsd/musicxml.xsd corpus-runs/<dir>/score.musicxml
```

## 3. Keep a reference run (only when the user wants it recorded)

1. Copy `transcript.json` and `score.musicxml` (not `progress.json`) to `docs/corpus-runs/<YYYY-MM-DD>-<milestone>-<short-name>/`, for example `2026-11-30-j5-haiku-real-takes`.
2. Add a row to the table of `docs/corpus-runs/README.md`: folder, milestone, models (and what changed: prompt, effort, takes), result and cost.
3. Add the run to the matching entry of `docs/journal.md` (in French): passage, résultat, requêtes, coût, remarques. If the run validates a milestone, update the short « État » of CLAUDE.md; if it settles an open question, update « Questions ouvertes » of CLAUDE.md and remove it from `TODO.md`.
4. `npm run format`, then commit with a message in English.
