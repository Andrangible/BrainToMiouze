import { diatonicStepAbove, formatPitch, keyAlter, midiNumber, pitchInKey, samePitch } from '../model/pitch'
import type { NoteEvent, Score } from '../model/types'
import { EngineError, type OpResult } from './errors'
import { extendTrillLines } from './insertNotes'
import { resolvePitch } from './pitches'
import { describeSelection, resolveSelection, type SelectionInput } from './selection'
import { staffVoiceCount, voiceChain } from '../voices'

export type OrnamentKind = 'trill' | 'mordent' | 'inverted_mordent' | 'turn' | 'tremolo' | 'none'

export interface AddOrnamentParams {
  selection: SelectionInput
  ornament: OrnamentKind
  /** Trill only: upper note when it differs from the key, e.g. "A5" for a trill on G5 in C minor. */
  auxiliary?: string
  /** The auxiliary is written as the user says it (`pitchInKey`): "A5" takes the key, "An5" is natural. */
  auxiliaryInKey?: boolean
  /** Tremolo only: number of strokes, 1 to 3 (default 3). */
  strokes?: number
}

/** Puts an ornament on the selected notes ("none" removes ornaments and tremolos). */
export function addOrnament(score: Score, params: AddOrnamentParams): OpResult {
  const selection = resolveSelection(score, params.selection)
  const notes = selection.events.filter((entry) => entry.event.kind === 'note')
  if (notes.length === 0) throw new EngineError(`No notes in the selection (${describeSelection(selection)})`)
  const warnings: string[] = []
  const touched: NoteEvent[] = []

  // Voice after voice: a trill lasts until the end of the tie chain of its own voice.
  for (const staff of selection.staves) {
    const selected = new Set(notes.filter((entry) => entry.staff === staff).map((entry) => entry.event.id))
    for (let voice = 0; voice < staffVoiceCount(staff); voice++) {
      const touchedHere: NoteEvent[] = []
      const flat = voiceChain(staff, voice)
      flat.forEach((entry, index) => {
        if (!entry) return
        const { event, measure } = entry
        if (!selected.has(event.id) || event.kind !== 'note') return
        if (params.ornament === 'none') {
          delete event.ornament
          delete event.tremolo
          touchedHere.push(event)
          return
        }
        if (params.ornament === 'tremolo') {
          const strokes = params.strokes ?? 3
          if (!Number.isInteger(strokes) || strokes < 1 || strokes > 3)
            throw new EngineError(`Invalid tremolo strokes ${strokes}: use 1 to 3`)
          event.tremolo = strokes
          touchedHere.push(event)
          return
        }
        if (params.ornament !== 'trill') {
          event.ornament = { type: params.ornament === 'inverted_mordent' ? 'inverted-mordent' : params.ornament }
          touchedHere.push(event)
          return
        }
        // A trill goes on the first note of a tie chain and lasts until its end.
        const previous = flat[index - 1]?.event
        const continuesTie =
          previous?.kind === 'note' &&
          selected.has(previous.id) &&
          previous.heads.some((head) => head.tieToNext && event.heads.some((h) => samePitch(h.pitch, head.pitch)))
        if (continuesTie) return
        const main = event.heads[event.heads.length - 1].pitch
        const fifths = score.measures[measure].key.fifths
        if (params.auxiliary) {
          const name = params.auxiliaryInKey ? pitchInKey(params.auxiliary, fifths) : params.auxiliary
          const auxiliary = resolvePitch(name, midiNumber(main) + 1)
          const above = diatonicStepAbove(main, fifths)
          if (
            auxiliary.step !== above.step ||
            auxiliary.octave !== above.octave ||
            midiNumber(auxiliary) <= midiNumber(main)
          ) {
            throw new EngineError(
              `A trill alternates with the note above: on ${formatPitch(main)} the upper note is ${above.step}` +
                `${above.octave} (natural, flat or sharp). ${formatPitch(auxiliary)} is not the note above. ` +
                `Write a trill on the lower note instead, or a tremolo, and say which reading you chose in the summary.`,
            )
          }
          event.ornament = { type: 'trill', auxiliary }
          if (auxiliary.alter !== keyAlter(fifths, auxiliary.step)) {
            warnings.push(
              `Trill on ${formatPitch(main)} with upper note ${formatPitch(auxiliary)} outside the key: shown in the app, ` +
                'but MuseScore 4.6 ignores this accidental on import (it will trill to the key note)',
            )
          }
        } else {
          event.ornament = { type: 'trill' }
        }
        touchedHere.push(event)
      })
      extendTrillLines(staff, touchedHere, voice)
      touched.push(...touchedHere)
    }
  }
  return {
    changedIds: touched.flatMap((event) => event.heads.map((head) => head.id)),
    warnings,
    summary: `${params.ornament === 'none' ? 'Removed ornaments from' : `Added ${params.ornament} on`} ${touched.length} note(s) (${describeSelection(selection)})`,
  }
}
