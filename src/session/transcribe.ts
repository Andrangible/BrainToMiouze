/**
 * « Transcrire » and « Appliquer le rythme à la sélection » without the model: the choices the model made
 * for a take written without other instructions, as fixed rules (compared with its choices on the takes of
 * 7 to 13 Dec. 2026, `transcribe.test.ts`). The engine writes the notes, with the same operations as the
 * model's tools, in one step of the history and of undo.
 *
 * What the rules cannot decide goes back to the model (`model`: the command to send): tracks whose
 * instruments are not known, an answer in the person's own words, an operation the engine refuses.
 */
import type { AskedQuestion, ToolCallLog } from '../agent/agent'
import { estimateKey } from '../engine/capture/key'
import { toTicks } from '../engine/capture/meter'
import { estimateTime, type TimeReading } from '../engine/capture/time'
import { createEmptyScore } from '../engine/empty'
import { knownInstrument } from '../engine/import/instrumentMatch'
import { onsets } from '../engine/measure'
import { getInstrument, INSTRUMENTS, type InstrumentKey } from '../engine/model/instruments'
import { keyTonic } from '../engine/model/key'
import { midiNumber, parsePitch } from '../engine/model/pitch'
import type { Capture, KeySignature, Score, Staff, TimeSignature } from '../engine/model/types'
import { addStaff, type AddStaffParams } from '../engine/ops/addStaff'
import { applyRhythm, type ApplyRhythmParams } from '../engine/ops/applyRhythm'
import { EngineError, type OpResult } from '../engine/ops/errors'
import { insertCapture, type InsertCaptureParams, type InsertCaptureResult } from '../engine/ops/insertCapture'
import { setKeyTime } from '../engine/ops/setKeyTime'
import { locate } from '../engine/query'
import { lastWrittenMeasure } from '../engine/scoreView'
import { validateScore } from '../engine/validate'
import { measureEvents, measureVoices } from '../engine/voices'
import { matchChoice } from '../speech/choice'
import { describeSelection, rangeStaves, type UISelection } from './selection'
import { frenchPitch, pushEntry, type SessionEntry, type SessionState, UNDO_LIMIT } from './session'

/** What a suggestion does without the model. */
export type DirectAction = { kind: 'transcribe'; captures: string[] } | { kind: 'rhythm'; capture: string }

export interface DirectOptions {
  selection?: UISelection
  /** Asks the person; undefined when they ignore the question. */
  askUser?: (question: string, choices: string[]) => Promise<string | undefined>
  signal?: AbortSignal
}

/** `model`: nothing was done, this command is for the model. */
export type DirectOutcome = { state: SessionState } | { model: string }

/** `SessionEntry.provider` of these entries: no model. */
export const RULES_LABEL = 'règles fixes, sans modèle'

/** The rules leave the rest to the model, with this precision of the person if any. */
class ForModel extends Error {
  readonly answer?: string
  constructor(answer?: string) {
    super('for the model')
    this.answer = answer
  }
}
/** The person stopped, or ignored a question that has no default. */
class Stopped extends Error {}

const FRENCH_TONICS: Record<string, string> = { C: 'do', D: 'ré', E: 'mi', F: 'fa', G: 'sol', A: 'la', B: 'si' }

/** "ré♭ majeur". */
function frenchKey(key: KeySignature): string {
  const tonic = keyTonic(key)
  return `${FRENCH_TONICS[tonic[0]]}${tonic.slice(1).replace('#', '♯').replace('b', '♭')} ${key.mode === 'major' ? 'majeur' : 'mineur'}`
}

/** "3/4 (noire ≈ 46)", "6/8 (noire pointée ≈ 31)": a reading as a choice. */
export function frenchReading(reading: TimeReading): string {
  const compound = reading.beatType === 8 && reading.beats % 3 === 0
  const tempo = compound ? `noire pointée ≈ ${Math.round(reading.qpm / 1.5)}` : `noire ≈ ${Math.round(reading.qpm)}`
  return `${timeName(reading)} (${tempo})`
}

const timeName = ({ beats, beatType }: TimeSignature) => `${beats}/${beatType}`
const sameTime = (a: TimeSignature, b: TimeSignature) => a.beats === b.beats && a.beatType === b.beatType
const hasNotes = (score: Score) => score.staves.some((staff) => lastWrittenMeasure(staff) > 0)
const measuresText = (from: number, to: number) => (from === to ? `mesure ${from}` : `mesures ${from} à ${to}`)
const pitchMidi = (name: string) => midiNumber(parsePitch(name))
const midisOf = (capture: Capture) => capture.notes.flatMap((note) => (note.midi === undefined ? [] : [note.midi]))
const plural = (count: number) => (count > 1 ? 's' : '')

/** The staves of an instrument, top to bottom: both staves of a piano, else the staff alone. */
const partOf = (score: Score, staff: Staff): Staff[] =>
  staff.part ? score.staves.filter((other) => other.part?.id === staff.part!.id) : [staff]
const partName = (staff: Staff) => staff.part?.name ?? staff.name

/** An engine warning (written for the model) in French; one that is not known stays as it is. */
export function frenchWarning(text: string): string {
  const rules: [RegExp, string][] = [
    [
      /^(c\d+) note (\d+) \((\S+) at ([\d.]+) s\) is uncertain: it may be (\S+)$/,
      '$1, note $2 ($3, à $4 s) incertaine : peut-être $5',
    ],
    [/^(c\d+) note (\d+) \((\S+) at ([\d.]+) s\) is uncertain$/, '$1, note $2 ($3, à $4 s) incertaine'],
    [
      /^(c\d+) note (\d+) \((?:(\S+) )?at ([\d.]+) s\) was dropped: .*$/,
      '$1, note $2 ($3, à $4 s) écartée : trop proche d’une autre',
    ],
    [
      /^(c\d+) notes? ([\d–]+) \((.+) from ([\d.]+) s\) written as a trill on (\S+)$/,
      '$1, notes $2 (à $4 s) écrites en trille sur $5',
    ],
    [
      /^(c\d+) notes? ([\d–]+) \((.+) from ([\d.]+) s\) written as a \S*mordent\S* on (\S+)$/,
      '$1, notes $2 (à $4 s) écrites en mordant sur $5',
    ],
    [
      /^(c\d+) note (\d+) \((\S+) at ([\d.]+) s\) written as a grace note before (\S+)$/,
      '$1, note $2 ($3, à $4 s) écrite en petite note avant $5',
    ],
    [/^(.+): (.+) out of range \((\S+)–(\S+)\): not playable$/, '$1 : $2 hors de l’étendue de l’instrument ($3–$4)'],
    [
      /^(.+): (.+) in the extreme register \(comfortable (\S+)–(\S+)\): .*$/,
      '$1 : $2 dans le registre extrême, difficile',
    ],
  ]
  for (const [pattern, french] of rules) {
    if (!pattern.test(text)) continue
    return text
      .replace(pattern, french)
      .replace('(, ', '(')
      .replace(/\b[A-G](#{1,2}|b{1,2})?-?\d\b/g, (name) => frenchPitch(parsePitch(name)))
      .replace(/(\d)\.(\d+) s\b/g, '$1,$2 s')
  }
  return text
}

/** Where the selection starts: its staves, and the measure and beat of its first element. */
function selectionStart(
  score: Score,
  selection: UISelection | undefined,
): { staves: Staff[]; measure: number; beat: number } | undefined {
  if (!selection) return undefined
  if (selection.kind === 'range') {
    const staves = rangeStaves(score, selection)
    return staves.length > 0 ? { staves, measure: selection.from, beat: 1 } : undefined
  }
  const places = selection.ids.flatMap((id) => {
    const found = locate(score, id)
    if (!found) return []
    const events = measureVoices(found.staff.measures[found.measureIndex])[found.voice] ?? []
    const offset = onsets(events)[events.indexOf(found.event)]
    const { beatType } = score.measures[found.measureIndex].time
    // Inside an n-tuplet the engine cannot start: from the start of the measure.
    const beat = offset && toTicks(offset) !== undefined ? 1 + (offset.n / offset.d) * beatType : 1
    return [{ staff: found.staff, measure: found.measureIndex + 1, beat }]
  })
  if (places.length === 0) return undefined
  const first = places.reduce((a, b) => (b.measure < a.measure || (b.measure === a.measure && b.beat < a.beat) ? b : a))
  const staves = score.staves.filter((staff) => places.some((place) => place.staff === staff))
  return { staves, measure: first.measure, beat: first.beat }
}

/** One direct command: a copy of the score, what was done to it, and the questions asked. */
class Draft {
  readonly score: Score
  readonly calls: ToolCallLog[] = []
  readonly questions: AskedQuestion[] = []
  readonly changedIds: string[] = []
  readonly warnings: string[] = []
  readonly options: DirectOptions

  constructor(score: Score, options: DirectOptions) {
    this.score = structuredClone(score)
    this.options = options
  }

  /** Notes an operation as the model's call of the same tool would be. */
  private log<R extends OpResult>(name: string, input: unknown, result: R): R {
    this.calls.push({ name, input, ok: true, result: result.summary })
    this.changedIds.push(...result.changedIds)
    this.warnings.push(...result.warnings.map(frenchWarning))
    return result
  }

  addStaff(params: AddStaffParams): Staff {
    return this.log('add_staff', params, addStaff(this.score, params)).staff
  }

  setKeyTime(key: KeySignature | undefined, time: TimeSignature | undefined): void {
    if (!key && !time) return
    const named = key && { tonic: keyTonic(key), mode: key.mode }
    this.log(
      'set_key_time',
      { ...(named ? { key: named } : {}), ...(time ? { time: { beats: time.beats, beat_type: time.beatType } } : {}) },
      setKeyTime(this.score, { key: named, time }),
    )
  }

  insert(params: InsertCaptureParams): InsertCaptureResult {
    return this.log('insert_capture', params, insertCapture(this.score, params))
  }

  applyRhythm(params: ApplyRhythmParams): OpResult {
    return this.log('apply_rhythm', params, applyRhythm(this.score, params))
  }

  /** The choice made; undefined when the question is ignored. Other words than the choices: for the model. */
  async ask(question: string, choices: string[]): Promise<string | undefined> {
    const answer = await this.options.askUser?.(question, choices)
    if (this.options.signal?.aborted) throw new Stopped('Commande interrompue.')
    this.questions.push({ question, choices, ...(answer === undefined ? {} : { answer }) })
    if (answer === undefined || choices.includes(answer)) return answer
    const match = matchChoice(answer, choices)
    if (match?.kind === 'choice') return match.choice
    if (match?.kind === 'skip') return undefined
    throw new ForModel(answer)
  }
}

/** Instruments offered for a microphone take on a score without staves: those that can play it. */
function instrumentChoices(capture: Capture): InstrumentKey[] {
  const midis = midisOf(capture)
  return (Object.keys(INSTRUMENTS) as InstrumentKey[])
    .filter((key) => {
      const { low, high } = getInstrument(key).range
      // At any octave: a melody sung low for the flute is shifted (`octaveShift`).
      return Math.max(...midis) - Math.min(...midis) <= pitchMidi(high) - pitchMidi(low)
    })
    .sort((a, b) => Number(b === 'piano') - Number(a === 'piano'))
}

/** The staff to write on, added when the score has none. */
async function chooseStaff(draft: Draft, capture: Capture, selected: Staff[] | undefined): Promise<Staff> {
  const { score } = draft
  if (score.staves.length === 0) {
    const named = capture.midi && knownInstrument(capture.midi.name ?? '')
    if (capture.midi) return draft.addStaff({ instrument: named ?? 'piano' })
    const keys = instrumentChoices(capture)
    const names = keys.map((key) => getInstrument(key).name)
    const answer = names.length > 1 ? await draft.ask('Pour quel instrument transcrire cette prise ?', names) : names[0]
    if (answer === undefined) throw new Stopped('Aucun instrument choisi : rien n’a changé.')
    return draft.addStaff({ instrument: keys[names.indexOf(answer)] })
  }
  const parts = [...new Map((selected ?? score.staves).map((staff) => [staff.part?.id ?? staff.id, staff])).values()]
  if (parts.length === 1) return parts[0]
  // Two staves of the same name: their place tells them apart.
  const names = parts.map(partName)
  const choices = names.map((name, i) =>
    names.indexOf(name) === names.lastIndexOf(name) ? name : `${name} (portée ${score.staves.indexOf(parts[i]) + 1})`,
  )
  const answer = await draft.ask('Sur quelle portée écrire cette prise ?', choices)
  if (answer === undefined) throw new Stopped('Aucune portée choisie : rien n’a changé.')
  return parts[choices.indexOf(answer)]
}

/**
 * The likely key and time of a take, for a score without notes, and the tempo of the time chosen. A key
 * or a time already set by the person (not those of a new score) stays.
 */
async function chooseKeyTime(
  draft: Draft,
  capture: Capture,
): Promise<{ key?: KeySignature; time?: TimeSignature; tempo?: number }> {
  const fresh = createEmptyScore().measures[0]
  const set = draft.score.measures[0]
  const keySet = set.key.fifths !== fresh.key.fifths || set.key.mode !== fresh.key.mode
  const timeSet = draft.score.measures.some((measure) => !sameTime(measure.time, fresh.time))
  const key = keySet ? undefined : estimateKey(capture)?.key
  if (capture.midi?.time) return { key, time: timeSet ? undefined : capture.midi.time }
  const estimate = estimateTime(capture)
  if (!estimate) return { key }
  if (estimate.clear) return { key, time: timeSet ? undefined : estimate.readings[0] }
  // With a count-in, its tempo is the one played, and the time stays: passing a tempo would drop the
  // places of the beats it gives (c2, 10 Dec. 2026).
  if (capture.click) return { key }
  const readings = timeSet ? estimate.readings.filter((r) => sameTime(r, set.time)) : estimate.readings
  if (readings.length === 0) return { key }
  let [chosen] = readings
  if (readings.length > 1) {
    const choices = readings.map(frenchReading)
    const answer = await draft.ask('La mesure de cette prise n’est pas claire. Laquelle choisir ?', choices)
    // Ignored: the most likely.
    if (answer !== undefined) chosen = readings[choices.indexOf(answer)]
  }
  return { key, time: chosen, tempo: Math.round(chosen.qpm) }
}

/** Above this share of notes outside the instrument's range, a take is shifted by octaves: a stray note is not enough. */
const OUT_OF_RANGE_SHARE = 0.25

/**
 * Octaves that bring a take into the range of its instrument when too many of its notes are outside it (a
 * melody sung around C3 for the flute): the fewest notes outside, then the closest to its central register.
 * 0 when it suits the instrument as played.
 */
export function octaveShift(capture: Capture, staff: Staff): number {
  const midis = midisOf(capture)
  const { range, center } = getInstrument(staff.instrument)
  const outside = (shift: number) =>
    midis.filter((midi) => midi + 12 * shift < pitchMidi(range.low) || midi + 12 * shift > pitchMidi(range.high)).length
  if (outside(0) <= OUT_OF_RANGE_SHARE * midis.length) return 0
  const mean = midis.reduce((sum, midi) => sum + midi, 0) / midis.length
  const distance = (shift: number) => Math.abs(mean + 12 * shift - pitchMidi(center))
  return [0, 1, -1, 2, -2, 3, -3, 4, -4].sort((a, b) => outside(a) - outside(b) || distance(a) - distance(b))[0]
}

const keyTimeText = (key: KeySignature | undefined, time: TimeSignature | undefined) =>
  [key ? ` Armure probable : ${frenchKey(key)}.` : '', time ? ` Mesure : ${timeName(time)}.` : ''].join('')

function tempoText({ qpm, tempo, clickQpm, range }: InsertCaptureResult['reading']): string {
  if (qpm === undefined) return ''
  const source =
    clickQpm !== undefined
      ? `décompte à ${Math.round(clickQpm)}`
      : { click: 'décompte', given: 'choisi', estimated: 'estimé' }[tempo ?? 'estimated']
  const followed = range ? `, suivi entre ${Math.round(range[0])} et ${Math.round(range[1])}` : ''
  return `, noire ≈ ${Math.round(qpm)} (${source}${followed})`
}

/** Ids of the note heads of staves. */
const headIds = (staves: Staff[]) =>
  staves.flatMap((staff) =>
    staff.measures.flatMap((measure) =>
      measureEvents(measure).flatMap((event) => (event.kind === 'note' ? event.heads.map((head) => head.id) : [])),
    ),
  )

async function transcribeOne(draft: Draft, capture: Capture): Promise<string> {
  if (capture.notes.some((note) => note.midi === undefined)) throw new ForModel()
  const { score } = draft
  const before = headIds(score.staves)
  const start = selectionStart(score, draft.options.selection)
  // Nothing is written before the questions are answered: an ignored one leaves the score alone.
  const staff = await chooseStaff(draft, capture, start?.staves)
  const { key, time, tempo } = hasNotes(score) ? {} : await chooseKeyTime(draft, capture)
  draft.setKeyTime(key, time)
  const part = partOf(score, staff)
  const measure = start?.measure ?? Math.max(...part.map(lastWrittenMeasure)) + 1
  const octave = octaveShift(capture, staff)
  const insert = (hand?: Staff): InsertCaptureParams => ({
    capture: capture.id,
    staff: hand?.id ?? part[0].id,
    measure,
    ...(start && start.beat !== 1 ? { beat: start.beat } : {}),
    grid: 'auto',
    keep: 'both',
    ...(part.length > 1 && !hand ? { chords: 'split' } : {}),
    ...(tempo !== undefined ? { tempo } : {}),
    ...(octave ? { octave } : {}),
  })
  // One hand selected, and the take shared between the hands would erase music of the other one: all in the
  // hand selected.
  let hand: Staff | undefined
  if (part.length > 1 && start?.staves.length === 1) {
    const other = part.filter((one) => one !== staff)
    const trial = structuredClone(score)
    insertCapture(trial, insert())
    const kept = new Set(headIds(trial.staves))
    if (headIds(other).some((id) => !kept.has(id))) hand = staff
  }
  const result = draft.insert(insert(hand))
  const after = new Set(headIds(score.staves))
  const replaced = before.filter((id) => !after.has(id)).length
  const from = Math.min(...result.places.map((place) => place.from))
  const to = Math.max(...result.places.map((place) => place.to))
  return (
    `${capture.id} transcrite : ${hand?.name ?? partName(staff)}, ${measuresText(from, to)}${tempoText(result.reading)}.` +
    keyTimeText(key, time) +
    (octave
      ? ` Transposée de ${Math.abs(octave)} octave${plural(Math.abs(octave))} vers ${octave > 0 ? 'le haut' : 'le bas'}.`
      : '') +
    (replaced
      ? ` ${replaced} note${plural(replaced)} déjà écrite${plural(replaced)} remplacée${plural(replaced)}.`
      : '')
  )
}

/**
 * The tracks of a written MIDI file, all with a known instrument, on a score without staves: one
 * instrument per track, two tracks of the same piano on its two staves. Anything else is for the model.
 */
function transcribeTracks(draft: Draft, captures: Capture[]): string {
  const { score } = draft
  const time = captures[0].midi?.time
  const tracks = captures.map((capture) => ({
    capture,
    // "file · track" (`readMidiFile`): the file's name says nothing of the track's instrument.
    name: capture.midi?.name?.split(' · ').at(-1) ?? '',
  }))
  const instruments = tracks.map(({ name }) => knownInstrument(name))
  if (
    score.staves.length > 0 ||
    !time ||
    captures.some((capture) => capture.midi?.from !== 'file' || !capture.click || !capture.midi.time) ||
    instruments.some((instrument) => !instrument)
  )
    throw new ForModel()
  const pianos = tracks.filter((_, i) => instruments[i] === 'piano')
  if (pianos.length > 2) throw new ForModel()
  const all: Capture = {
    ...captures[0],
    notes: captures.flatMap((capture) => capture.notes).sort((a, b) => a.start - b.start),
  }
  const key = estimateKey(all)?.key
  draft.setKeyTime(key, time)
  // Every staff first: the score's order is the engine's.
  const hands = new Map<Capture, Staff>()
  if (pianos.length === 2) {
    const mean = ({ notes }: Capture) => notes.reduce((sum, note) => sum + note.midi!, 0) / notes.length
    const [right, left] = pianos.map((track) => track.capture).sort((a, b) => mean(b) - mean(a))
    const staff = draft.addStaff({ instrument: 'piano' })
    partOf(score, staff).forEach((hand, i) => hands.set([right, left][i], hand))
  }
  const written = tracks.map(({ capture }, i) => {
    const hand = hands.get(capture)
    const staff = hand ?? draft.addStaff({ instrument: instruments[i]! })
    const split = !hand && partOf(score, staff).length > 1
    const result = draft.insert({
      capture: capture.id,
      staff: staff.id,
      measure: 1,
      grid: 'auto',
      keep: 'both',
      ...(split ? { chords: 'split' } : {}),
    })
    return { text: `${capture.id} (${split ? partName(staff) : staff.name})`, result }
  })
  const to = Math.max(...written.flatMap(({ result }) => result.places.map((place) => place.to)))
  return (
    `Pistes transcrites : ${written.map(({ text }) => text).join(', ')}, ${measuresText(1, to)}` +
    `${tempoText({ ...written[0].result.reading, clickQpm: undefined }).replace('décompte', 'du fichier')}.` +
    keyTimeText(key, time)
  )
}

function rhythmOnSelection(draft: Draft, capture: Capture): string {
  const { score } = draft
  const { selection } = draft.options
  const start = selectionStart(score, selection)
  if (!selection || !start) throw new Stopped('La sélection n’existe plus.')
  if (start.staves.length > 1) throw new ForModel()
  const [staff] = start.staves
  draft.applyRhythm({
    capture: capture.id,
    selection:
      selection.kind === 'notes'
        ? { notes: selection.ids }
        : { staff: staff.id, measures: { from: selection.from, to: selection.to } },
    grid: 'auto',
  })
  return `Rythme de ${capture.id} appliqué à la sélection (${staff.name}).`
}

/** Runs a suggestion with the rules; `command` is its text, for the history and for the model. */
export async function runDirect(
  state: SessionState,
  command: string,
  action: DirectAction,
  options: DirectOptions = {},
): Promise<DirectOutcome> {
  const draft = new Draft(state.score, options)
  const entry = (patch: Pick<SessionEntry, 'status' | 'summary'>): Omit<SessionEntry, 'id'> => ({
    command,
    kind: 'manual',
    warnings: [],
    calls: draft.calls,
    questions: draft.questions,
    provider: RULES_LABEL,
    selection: describeSelection(state.score, options.selection),
    ...patch,
  })
  let summary: string
  try {
    const ids = action.kind === 'rhythm' ? [action.capture] : action.captures
    const captures = ids.map((id) => {
      const capture = draft.score.captures?.find((one) => one.id === id)
      if (!capture) throw new ForModel()
      return capture
    })
    summary =
      action.kind === 'rhythm'
        ? rhythmOnSelection(draft, captures[0])
        : captures.length > 1
          ? transcribeTracks(draft, captures)
          : await transcribeOne(draft, captures[0])
    if (validateScore(draft.score).length > 0) throw new ForModel()
  } catch (error) {
    if (error instanceof ForModel) return { model: error.answer ? `${command} : ${error.answer}` : command }
    // What the engine refuses, the model can work around (another grid, parts, other voices).
    if (error instanceof EngineError) return { model: command }
    if (!(error instanceof Stopped)) throw error
    const pushed = pushEntry(state, { ...entry({ status: 'failed', summary: error.message }), calls: [] })
    return { state: { ...state, entries: pushed.entries, nextEntryId: pushed.nextEntryId } }
  }
  const pushed = pushEntry(state, { ...entry({ status: 'done', summary }), warnings: draft.warnings })
  return {
    state: {
      ...state,
      score: draft.score,
      entries: pushed.entries,
      nextEntryId: pushed.nextEntryId,
      undoStack: [...state.undoStack, { entryId: pushed.id, before: state.score, after: draft.score }].slice(
        -UNDO_LIMIT,
      ),
      redoStack: [],
      lastChangedIds: draft.changedIds,
    },
  }
}
