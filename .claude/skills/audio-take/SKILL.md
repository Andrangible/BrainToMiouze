---
name: audio-take
description: Analyze a real microphone take (WAV) sent by André, from « ⋯ → Dernier enregistrement », « Son (WAV) » in the history or the debug export (.zip, folder prises/), with the app's transcription pipeline under Node; find wrong, missing or extra notes and tune src/audio/postprocess.ts, onsets.ts or the corpus. Use when a recording, a debug export or a complaint about transcribed notes comes in.
---

# Analyze a real take

The transcription is deterministic and identical in the browser and under Node (`analyzeRecording` in `src/audio/analyze.ts`: resampling to 22 050 Hz, 40 Hz high-pass, peak normalization, spectral-flux onsets, Basic Pitch, cleaning in `postprocess.ts`). A WAV saved by the app therefore reproduces exactly what the app transcribed.

## 1. Get the take

- A WAV (mono, 22 050 Hz) from « Son (WAV) » or « ⋯ → Dernier enregistrement (WAV, cN) ».
- Or a debug export (Settings → Débogage, `.zip`): `prises/commande-<entry>-<capture>.wav` are the takes; `historique.txt` and `journal.jsonl` say which command each one belongs to, the capture the app made, what the model did with it, and the dictation readings. `projet.btm` holds the session (captures with their notes and `ignored`).
- Unzip into a new folder of the scratchpad, not the repository. A take is personal sound: never commit it unless André asks for it to become a corpus recording (step 5).

Ask André, if not said: what was played or sung (notes, rhythm, instrument), with or without count-in, and what went wrong.

## 2. Run the analysis

```bash
npx tsx .claude/skills/audio-take/analyze-take.ts <take.wav>
```

Options: `--kind rhythm` for taps (no Basic Pitch), `--kind auto` like an unannounced take, `--mono true|false` to force one note at a time or not, `--count-in 90` for a take recorded after the app's count-in, `--outputs <scratchpad>/take.json` to keep the model's outputs (read back if the file exists: tune the cleaning in seconds instead of rerunning Basic Pitch). Basic Pitch runs on the CPU: about 6 s of computation for 4.5 s of sound, more than a minute for a 40 s piano take.

Each note Basic Pitch heard comes with its amplitude and its onset activation (the model's own attack detector, 0..1): a struck note peaks at 0.6 and above, even a repeated note under the pedal that spectral flux misses.

It prints the noise floor, every note Basic Pitch heard (with amplitude), the capture kept (pitch, start, duration, confidence, other reading) with the number of sounds dropped as noise, and the notes not kept as such.

Other formats than WAV (the MP3 or M4A of a phone) are decoded by `ffmpeg`. `--fixture <file.json>` writes what the cleaning reads (Basic Pitch's notes with amplitude and onset activation, spectral-flux onsets, 10 ms levels, noise floor; `src/audio/takeFixture.ts`): no sound in it, a few dozen kilobytes, so a take can become a Vitest regression test of `postprocess.ts` (`src/audio/takeFixture.test.ts`).

## 2b. A take with its MIDI reference

When André played a MIDI keyboard and recorded the microphone at the same time (the debug setting « Enregistrer aussi le micro pendant une prise MIDI », or a phone next to the piano), the MIDI says exactly what was played. Compare the two:

```bash
npx tsx scripts/compare-take.ts <take.wav|mp3|fixture.json> --ref <take.mid|projet.btm|capture.json> --outputs <scratchpad>/outputs.json --list
```

It finds the offset between the recordings, and prints recall and precision of Basic Pitch's notes and of the cleaned capture, with the errors sorted by kind: missed (`wrong octave`, `semitone`, `not heard`, `not heard (bass)`), extra (`harmonic`, `octave below`, `repeat`: a note still ringing heard again, `neighbour`, `other`). Tune the cleaning on the counts, not on single notes. Reference on 13 Dec. 2026 (`src/audio/fixtures/fp7-two-parts-audio.json`): Basic Pitch 89 % / 62 %, capture 85 % / 87 % (84 % / 76 % before tuning).

## 3. Diagnose

Compare with what was played, note by note:

| Symptom                                                           | Where to look                                                                                                                                                                                  |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Notes in the silence at the end, low notes nobody played          | Noise filter of `postprocess.ts` (`withoutNoise`: attack required, amplitude < 0.5 or > 18 dB under the music without attack, > 24 dB with one; silence vs the noise floor) and `HIGH_PASS_HZ` |
| A played note missing                                             | Was it in Basic Pitch's list? If yes, it was dropped: which rule? If no, below 0.13 s (Basic Pitch limit) or masked: nothing to tune in the cleaning                                           |
| Repeated note merged, or held note split                          | `joinFragments` (`MODEL_ONSET`, `RESTRUCK` for a note still ringing) and the onsets (`onsets.ts`: threshold, vibrato filter)                                                                   |
| Notes ringing under the pedal written as played                   | `withoutNoise` (`SUSTAIN_ONSET`: found by the sustain alone; `STRUCK`: an attack heard by the model only)                                                                                      |
| Octave or neighbour note wrong                                    | Harmonics (`HARMONICS`), confidence and `alt` from the middle of the note                                                                                                                      |
| Chords lost on a melody instrument or a melody turned into chords | `isMonophonic` / `monophonic` (try `--mono`)                                                                                                                                                   |
| Taps: too many or too few                                         | `onsets.ts` (peak picking, minimum gap); `--kind rhythm`                                                                                                                                       |
| Right notes, wrong rhythm on the score                            | Not the transcription: quantization in `src/engine/capture/` (tempo estimate, grid, `spell.ts`); reproduce with the capture notes in a Vitest test                                             |

To see the written result, put the capture into the engine as the app would (see `src/corpus/audio.test.ts` for how captures are inserted and checked).

## 4. Fix

- Change thresholds only with a reason found in the take, and keep the synthetic cases passing: `src/audio/audio.test.ts`, `transcribe.test.ts`, `onsets.test.ts`, `recording.test.ts`, and the audio corpus (`src/corpus/audio.test.ts`, transcribed with Basic Pitch, about 45 s):

  ```bash
  npm test -- src/audio src/corpus/audio
  ```

- Add a regression test: if possible a synthetic signal that reproduces the problem (`src/audio/synth.ts` can add room noise and hum), so that the test does not depend on André's recording.
- Report the numbers before and after (notes kept, sounds dropped) in French, and update the « Règles de l'audio » thresholds in CLAUDE.md if they changed.

## 5. A take for the corpus

If André recorded one of the corpus takes on purpose (`corpus-audio/README.md` lists the file names: `sung-melody.wav`, `piano-motif.wav`…), copy it to `corpus-audio/<name>.wav` and commit it: it replaces the synthetic recording for that entry. Then check it under Node without a model:

```bash
npm test -- src/corpus/audio
```

and offer a real-model run with the `run-corpus` skill (`--corpus audio`). Milestone 5 is validated when the audio corpus passes with real takes.
