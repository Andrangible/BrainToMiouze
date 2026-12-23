/**
 * The melodic line of a hand, found by weighing several cues at once rather than by a rule: the best
 * path through the hand's onsets, at most one note of each, by dynamic programming. Its notes make the
 * upper voice of the hand; the others (chords, inner notes, notes under a held melody note) the lower
 * one, merged back where they need no voice of their own (`mergeLayers`).
 *
 * The weights are the knobs a correction can turn: when the user moves notes between the voices, the
 * reading they keep should cost less than the one written (TODO.md, « Pas seulement des règles »).
 */

/** One note of an onset of the hand. */
export interface LineNote {
  midi: number
  /** Key velocity (MIDI takes), 1 to 127. */
  velocity?: number
  /** Tick where the note stops sounding: the key released (melody), or the pedal lifted (bass). */
  release: number
}

/** One onset of the hand: its tick and its notes. */
export interface LineOnset {
  start: number
  notes: LineNote[]
}

export interface LineWeights {
  /** Per note of the onset above the one chosen: the melody is usually the top note. */
  below: number
  /** Per 16 steps of velocity under the loudest note of the onset: the melody is often played louder. */
  softer: number
  /** Per octave of the interval from the previous note of the line. */
  leap: number
  /** Once more for an interval of more than an octave. */
  wideLeap: number
  /** A note below the previous note of the line, while its key is still down: another voice under it. */
  underHeld: number
  /**
   * A note of a chord of three notes or more whose keys all stay down until the next onset of the hand (a
   * melody in octaves or thirds is played legato too): a chord held under what
   * follows is accompaniment (André, « Sursis » m. 12: F4 B4 E♭5 held, the melody above it).
   */
  heldChord: number
  /** Per onset left out of the line. */
  skip: number
  /** Once more for an onset left out with a note above the line: the lower voice would cross above it. */
  skipAbove: number
  /** Once more for an onset left out that strikes the last note of the line again. */
  skipAgain: number
  /** Per onset left out whose notes all sound under a note of the line still held: accompaniment. */
  skipUnder: number
}

export const DEFAULT_LINE_WEIGHTS: LineWeights = {
  below: 1,
  softer: 0.5,
  leap: 0.5,
  wideLeap: 1,
  underHeld: 2,
  heldChord: 2,
  skip: 1.5,
  skipUnder: 0.1,
  skipAbove: 2,
  skipAgain: 1,
}

/**
 * The weights of the bass line (`bassLine`), the melody's mirrored: the bass is the lowest note, notes
 * struck above it while it still sounds (the pedal too) are the figuration over it, not the line. No
 * velocity and no held chord: the bass is the bottom of the chords.
 */
export const DEFAULT_BASS_WEIGHTS: LineWeights = {
  ...DEFAULT_LINE_WEIGHTS,
  softer: 0,
  heldChord: 0,
}

/**
 * The bass line of a hand: the melody line of the mirrored pitches (lowest for highest). Notes struck
 * above a bass note that still sounds are left out of it (`underHeld`, `skipUnder` mirrored).
 */
export function bassLine(
  onsets: readonly LineOnset[],
  weights: LineWeights = DEFAULT_BASS_WEIGHTS,
): (number | undefined)[] {
  const mirrored = onsets.map((onset) => ({
    start: onset.start,
    notes: onset.notes.map((note) => ({ ...note, midi: -note.midi })),
  }))
  return melodyLine(mirrored, weights).map((midi) => (midi === undefined ? undefined : -midi))
}

/** A key held at least this long past an attack (ticks: a sixteenth) still sounds at that attack. */
const HELD_TICKS = 6

/** How far back (onsets) the line may jump over skipped onsets. */
const WINDOW = 16

/** The note of the line at each onset (its MIDI pitch), or undefined where the line leaves the onset out. */
export function melodyLine(
  onsets: readonly LineOnset[],
  weights: LineWeights = DEFAULT_LINE_WEIGHTS,
): (number | undefined)[] {
  const n = onsets.length
  const local = onsets.map((onset, k) => {
    const next = onsets[k + 1]
    const held = next !== undefined && onset.notes.length > 2 && onset.notes.every((note) => note.release >= next.start)
    return onset.notes.map((note) => {
      const above = onset.notes.filter((other) => other.midi > note.midi).length
      const loudest = Math.max(...onset.notes.map((other) => other.velocity ?? 0))
      const softer = note.velocity === undefined || onset.notes.length < 2 ? 0 : (loudest - note.velocity) / 16
      return weights.below * above + weights.softer * softer + (held ? weights.heldChord : 0)
    })
  })
  // Note j of onset i still held at onset k. A melody played legato overlaps its next note a little
  // (« Test O & F », 18 Dec.: E♭5 released after D5, before C5): a single note whose attack the line
  // note does not outlast past the attack after it continues the melody, it is not another voice under it.
  // Chords struck under the line note are accompaniment however soon it ends (« Sursis »).
  const heldAt = (i: number, j: number, k: number) => {
    const release = onsets[i].notes[j].release
    if (release <= onsets[k].start + HELD_TICKS) return false
    const next = onsets[k + 1]
    return onsets[k].notes.length > 1 || next === undefined || release > next.start
  }
  // Cost of leaving out onset k when the line's last note is (i, j), held until its release.
  const skipCost = (k: number, i: number, j: number) => {
    if (i >= 0) {
      const last = onsets[i].notes[j]
      // Its own key struck again: the note of the line has ended, it does not hold over this onset.
      if (onsets[k].notes.some((note) => note.midi === last.midi)) return weights.skip + weights.skipAgain
      if (heldAt(i, j, k) && onsets[k].notes.every((note) => note.midi < last.midi)) return weights.skipUnder
      if (onsets[k].notes.some((note) => note.midi > last.midi)) return weights.skip + weights.skipAbove
    }
    return weights.skip
  }
  const step = (i: number, j: number, k: number, l: number) => {
    const from = onsets[i].notes[j]
    const to = onsets[k].notes[l]
    const interval = Math.abs(to.midi - from.midi)
    let cost = (weights.leap * interval) / 12 + (interval > 12 ? weights.wideLeap : 0)
    if (to.midi < from.midi && heldAt(i, j, k)) cost += weights.underHeld
    return cost
  }
  // best[k][l]: cheapest line over onsets 0..k whose last note is note l of onset k.
  const best: number[][] = []
  const back: ([number, number] | undefined)[][] = []
  for (let k = 0; k < n; k++) {
    best.push([])
    back.push([])
    onsets[k].notes.forEach((_, l) => {
      // Starting the line here: the onsets before it left out.
      let cost = k * weights.skip
      let from: [number, number] | undefined
      for (let i = Math.max(0, k - WINDOW); i < k; i++) {
        onsets[i].notes.forEach((_, j) => {
          let skipped = 0
          for (let m = i + 1; m < k; m++) skipped += skipCost(m, i, j)
          const total = best[i][j] + step(i, j, k, l) + skipped
          if (total < cost) {
            cost = total
            from = [i, j]
          }
        })
      }
      best[k].push(cost + local[k][l])
      back[k].push(from)
    })
  }
  // The end: the onsets after the line's last note left out.
  let end: [number, number] | undefined
  let cost = n * weights.skip
  for (let i = Math.max(0, n - WINDOW); i < n; i++) {
    onsets[i].notes.forEach((_, j) => {
      let skipped = 0
      for (let m = i + 1; m < n; m++) skipped += skipCost(m, i, j)
      if (best[i][j] + skipped < cost) {
        cost = best[i][j] + skipped
        end = [i, j]
      }
    })
  }
  const line: (number | undefined)[] = new Array(n).fill(undefined)
  for (let at = end; at; at = back[at[0]][at[1]]) line[at[0]] = onsets[at[0]].notes[at[1]].midi
  return line
}
