/**
 * Chord symbols ("A7", "C-", "B♭maj7/D", and iReal Pro's "C^7", "Ch7", "Co7", "C7alt"…): reading what the user writes, the notes a symbol means, and
 * the text printed for a chord the engine names itself. The model keeps the kind (MusicXML `<kind>`),
 * the degrees and the text as written, so that "C-" stays "C-" and still means C minor.
 */
import { EngineError } from '../ops/errors'
import type { ChordDegree, ChordKind, ChordSymbol, PitchClassName, Step } from './types'

/** A chord symbol without its place in the score. */
export type ChordData = Omit<ChordSymbol, 'id' | 'offset'>

const STEP_SEMITONES: Record<Step, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }

/** Semitones above the root of each kind. */
export const KIND_INTERVALS: Record<ChordKind, readonly number[]> = {
  major: [0, 4, 7],
  minor: [0, 3, 7],
  augmented: [0, 4, 8],
  diminished: [0, 3, 6],
  dominant: [0, 4, 7, 10],
  'major-seventh': [0, 4, 7, 11],
  'minor-seventh': [0, 3, 7, 10],
  'diminished-seventh': [0, 3, 6, 9],
  'augmented-seventh': [0, 4, 8, 10],
  'half-diminished': [0, 3, 6, 10],
  'major-minor': [0, 3, 7, 11],
  'major-sixth': [0, 4, 7, 9],
  'minor-sixth': [0, 3, 7, 9],
  'dominant-ninth': [0, 4, 7, 10, 2],
  'major-ninth': [0, 4, 7, 11, 2],
  'minor-ninth': [0, 3, 7, 10, 2],
  'dominant-11th': [0, 4, 7, 10, 2, 5],
  'major-11th': [0, 4, 7, 11, 2, 5],
  'minor-11th': [0, 3, 7, 10, 2, 5],
  'dominant-13th': [0, 4, 7, 10, 2, 9],
  'major-13th': [0, 4, 7, 11, 2, 9],
  'minor-13th': [0, 3, 7, 10, 2, 9],
  'suspended-second': [0, 2, 7],
  'suspended-fourth': [0, 5, 7],
  power: [0, 7],
}

export const CHORD_KINDS = Object.keys(KIND_INTERVALS) as ChordKind[]

/** How chords named by the engine are written: "Cm7", "Cmaj7" or, as in jazz charts, "C-7", "CΔ7". */
export type ChordStyle = 'standard' | 'jazz'

const STANDARD_TEXT: Record<ChordKind, string> = {
  major: '',
  minor: 'm',
  augmented: '+',
  diminished: '°',
  dominant: '7',
  'major-seventh': 'maj7',
  'minor-seventh': 'm7',
  'diminished-seventh': '°7',
  'augmented-seventh': '+7',
  'half-diminished': 'ø7',
  'major-minor': 'm(maj7)',
  'major-sixth': '6',
  'minor-sixth': 'm6',
  'dominant-ninth': '9',
  'major-ninth': 'maj9',
  'minor-ninth': 'm9',
  'dominant-11th': '11',
  'major-11th': 'maj11',
  'minor-11th': 'm11',
  'dominant-13th': '13',
  'major-13th': 'maj13',
  'minor-13th': 'm13',
  'suspended-second': 'sus2',
  'suspended-fourth': 'sus4',
  power: '5',
}

const JAZZ_TEXT: Partial<Record<ChordKind, string>> = {
  minor: '-',
  'major-seventh': 'Δ7',
  'minor-seventh': '-7',
  'major-minor': '-Δ7',
  'minor-sixth': '-6',
  'major-ninth': 'Δ9',
  'minor-ninth': '-9',
  'minor-11th': '-11',
  'major-13th': 'Δ13',
  'minor-13th': '-13',
}

/** The text printed after the root for a kind, in a style. */
export function kindText(kind: ChordKind, style: ChordStyle = 'standard'): string {
  return (style === 'jazz' ? JAZZ_TEXT[kind] : undefined) ?? STANDARD_TEXT[kind]
}

const ADD9: ChordDegree = { value: 9, alter: 0, type: 'add' }
const B7: ChordDegree = { value: 7, alter: -1, type: 'add' }
const ALT: ChordDegree[] = [
  { value: 9, alter: -1, type: 'add' },
  { value: 9, alter: 1, type: 'add' },
  { value: 11, alter: 1, type: 'add' },
  { value: 13, alter: -1, type: 'add' },
]

/** Suffixes as people write them, with the kind and degrees they mean. Matched longest first. */
const SUFFIXES: [string, ChordKind, ChordDegree[]?][] = [
  ['', 'major'],
  ['M', 'major'],
  ['maj', 'major'],
  ['ma', 'major'],
  ['m', 'minor'],
  ['-', 'minor'],
  ['min', 'minor'],
  ['mi', 'minor'],
  ['+', 'augmented'],
  ['aug', 'augmented'],
  ['°', 'diminished'],
  ['o', 'diminished'],
  ['dim', 'diminished'],
  ['7', 'dominant'],
  ['maj7', 'major-seventh'],
  ['Maj7', 'major-seventh'],
  ['M7', 'major-seventh'],
  ['ma7', 'major-seventh'],
  ['j7', 'major-seventh'],
  ['Δ', 'major-seventh'],
  ['Δ7', 'major-seventh'],
  ['∆', 'major-seventh'],
  ['∆7', 'major-seventh'],
  ['m7', 'minor-seventh'],
  ['-7', 'minor-seventh'],
  ['min7', 'minor-seventh'],
  ['mi7', 'minor-seventh'],
  ['°7', 'diminished-seventh'],
  ['o7', 'diminished-seventh'],
  ['dim7', 'diminished-seventh'],
  ['+7', 'augmented-seventh'],
  ['aug7', 'augmented-seventh'],
  ['7+5', 'augmented-seventh'],
  ['7#5', 'augmented-seventh'],
  ['7♯5', 'augmented-seventh'],
  ['ø', 'half-diminished'],
  ['ø7', 'half-diminished'],
  ['Ø', 'half-diminished'],
  ['Ø7', 'half-diminished'],
  ['m7b5', 'half-diminished'],
  ['m7♭5', 'half-diminished'],
  ['-7b5', 'half-diminished'],
  ['-7♭5', 'half-diminished'],
  ['m(maj7)', 'major-minor'],
  ['mMaj7', 'major-minor'],
  ['mmaj7', 'major-minor'],
  ['mM7', 'major-minor'],
  ['m∆7', 'major-minor'],
  ['mΔ7', 'major-minor'],
  ['-maj7', 'major-minor'],
  ['-Δ7', 'major-minor'],
  ['-Δ', 'major-minor'],
  ['-∆7', 'major-minor'],
  ['-∆', 'major-minor'],
  ['6', 'major-sixth'],
  ['m6', 'minor-sixth'],
  ['-6', 'minor-sixth'],
  ['min6', 'minor-sixth'],
  ['6/9', 'major-sixth', [{ value: 9, alter: 0, type: 'add' }]],
  ['69', 'major-sixth', [{ value: 9, alter: 0, type: 'add' }]],
  ['9', 'dominant-ninth'],
  ['maj9', 'major-ninth'],
  ['M9', 'major-ninth'],
  ['Δ9', 'major-ninth'],
  ['∆9', 'major-ninth'],
  ['m9', 'minor-ninth'],
  ['-9', 'minor-ninth'],
  ['11', 'dominant-11th'],
  ['maj11', 'major-11th'],
  ['M11', 'major-11th'],
  ['m11', 'minor-11th'],
  ['-11', 'minor-11th'],
  ['13', 'dominant-13th'],
  ['maj13', 'major-13th'],
  ['M13', 'major-13th'],
  ['Δ13', 'major-13th'],
  ['∆13', 'major-13th'],
  ['m13', 'minor-13th'],
  ['-13', 'minor-13th'],
  ['sus2', 'suspended-second'],
  ['sus4', 'suspended-fourth'],
  ['sus', 'suspended-fourth'],
  ['7sus4', 'suspended-fourth', [{ value: 7, alter: -1, type: 'add' }]],
  ['7sus', 'suspended-fourth', [{ value: 7, alter: -1, type: 'add' }]],
  [
    '9sus4',
    'suspended-fourth',
    [
      { value: 7, alter: -1, type: 'add' },
      { value: 9, alter: 0, type: 'add' },
    ],
  ],
  ['5', 'power'],
  ['mineur', 'minor'],
  ['majeur', 'major'],
  ['9/6', 'major-sixth', [ADD9]],
  ['m6/9', 'minor-sixth', [ADD9]],
  ['m69', 'minor-sixth', [ADD9]],
  ['-6/9', 'minor-sixth', [ADD9]],
  ['-69', 'minor-sixth', [ADD9]],
  ['2', 'major', [{ value: 2, alter: 0, type: 'add' }]],
  ['sus9', 'suspended-fourth', [B7, ADD9]],
  ['9sus', 'suspended-fourth', [B7, ADD9]],
  ['13sus', 'suspended-fourth', [B7, ADD9, { value: 13, alter: 0, type: 'add' }]],
  ['13sus4', 'suspended-fourth', [B7, ADD9, { value: 13, alter: 0, type: 'add' }]],
  ['7b9sus', 'suspended-fourth', [B7, { value: 9, alter: -1, type: 'add' }]],
  ['7b9sus4', 'suspended-fourth', [B7, { value: 9, alter: -1, type: 'add' }]],
  ['7b13sus', 'suspended-fourth', [B7, { value: 13, alter: -1, type: 'add' }]],
  ['7b13sus4', 'suspended-fourth', [B7, { value: 13, alter: -1, type: 'add' }]],
  // iReal Pro: ^ major seventh, h half-diminished, o diminished.
  ['^', 'major-seventh'],
  ['^7', 'major-seventh'],
  ['^9', 'major-ninth'],
  ['^13', 'major-13th'],
  ['-^', 'major-minor'],
  ['-^7', 'major-minor'],
  ['m^7', 'major-minor'],
  ['h', 'half-diminished'],
  ['h7', 'half-diminished'],
  ['o^7', 'diminished', [{ value: 7, alter: 0, type: 'add' }]],
  ['°^7', 'diminished', [{ value: 7, alter: 0, type: 'add' }]],
  ['dimMaj7', 'diminished', [{ value: 7, alter: 0, type: 'add' }]],
  ['^7+5', 'major-seventh', [{ value: 5, alter: 1, type: 'alter' }]],
  ['+^7', 'major-seventh', [{ value: 5, alter: 1, type: 'alter' }]],
  ['maj7+5', 'major-seventh', [{ value: 5, alter: 1, type: 'alter' }]],
  ['+9', 'dominant-ninth', [{ value: 5, alter: 1, type: 'alter' }]],
  ['aug9', 'dominant-ninth', [{ value: 5, alter: 1, type: 'alter' }]],
  ['°9', 'diminished-seventh', [ADD9]],
  // Altered dominant: flat and sharp ninths, sharp eleventh, flat thirteenth.
  ['alt', 'dominant', ALT],
  ['7alt', 'dominant', ALT],
]

const SORTED_SUFFIXES = [...SUFFIXES].sort((a, b) => b[0].length - a[0].length)

/** Semitones of a degree of the major scale above the root (9 = 2, 11 = 5, 13 = 9). */
const DEGREE_SEMITONES: Record<number, number> = { 1: 0, 2: 2, 3: 4, 4: 5, 5: 7, 6: 9, 7: 11, 9: 2, 11: 5, 13: 9 }

/** The chord tones a degree replaces or removes: any third, any fifth… */
const DEGREE_CLASS: Record<number, readonly number[]> = {
  3: [3, 4],
  5: [6, 7, 8],
  7: [9, 10, 11],
  // Not the minor third (#9), the flat fifth (#11) or the sharp fifth (b13): those stay.
  9: [1, 2],
  11: [5],
  13: [9],
}

/** Parses the alterations after a suffix: "(b9)", "#11", "add9", "no3", "(b9, #11)". Undefined when unreadable. */
function parseDegrees(rest: string, kind: ChordKind): ChordDegree[] | undefined {
  const degrees: ChordDegree[] = []
  let text = rest.replace(/[(),\s]/g, ' ').trim()
  const token = /^(add|no|omit)?\s*([b#♭♯+-]?)\s*(\d{1,2})\s*/
  while (text.length > 0) {
    const match = token.exec(text)
    if (!match) return undefined
    const [, word, accidental, number] = match
    const value = Number(number)
    if (DEGREE_SEMITONES[value] === undefined) return undefined
    const alter = accidental === 'b' || accidental === '♭' || accidental === '-' ? -1 : accidental ? 1 : 0
    const present = (DEGREE_CLASS[value] ?? []).some((semitone) => KIND_INTERVALS[kind].includes(semitone))
    const type: ChordDegree['type'] =
      word === 'no' || word === 'omit' ? 'subtract' : !word && present && alter !== 0 ? 'alter' : 'add'
    degrees.push({ value, alter: type === 'subtract' ? 0 : alter, type })
    text = text.slice(match[0].length).trim()
  }
  return degrees
}

const FRENCH_STEPS: [RegExp, Step][] = [
  [/^do/i, 'C'],
  [/^r[ée]/i, 'D'],
  [/^mi(?!n)/i, 'E'],
  [/^fa/i, 'F'],
  [/^sol/i, 'G'],
  [/^la/i, 'A'],
  [/^si/i, 'B'],
]

/**
 * The ways to read a root or a bass at the start of the text, likeliest first: an English letter ("Bb",
 * "F#"), a French name ("sib", "do dièse"), then an English letter typed in lowercase ("f-", "bb7").
 * The text after the root decides between them: "fa-" is F minor, "faug" F augmented.
 */
function parseRoots(text: string): { name: PitchClassName; rest: string }[] {
  const starts: { step: Step; length: number }[] = []
  if (/^[A-G]/.test(text)) starts.push({ step: text[0] as Step, length: 1 })
  for (const [pattern, step] of FRENCH_STEPS) {
    const match = pattern.exec(text)
    if (match) starts.push({ step, length: match[0].length })
  }
  if (/^[a-g]/.test(text)) starts.push({ step: text[0].toUpperCase() as Step, length: 1 })
  return starts.map(({ step, length }) => {
    const rest = text.slice(length)
    const accidental = /^(\s*(dièse|diese|bémol|bemol)|##|bb|#|♯|b|♭)/i.exec(rest)
    if (!accidental) return { name: { step, alter: 0 }, rest }
    const sign = accidental[1].trim().toLowerCase()
    const alter = sign === '##' ? 2 : sign === 'bb' ? -2 : /^(#|♯|di)/.test(sign) ? 1 : -1
    return { name: { step, alter }, rest: rest.slice(accidental[0].length) }
  })
}

/** Display form of a suffix: "b9" becomes "♭9", "#11" becomes "♯11". */
function displaySuffix(text: string): string {
  return text
    .replace(/b(?=\d)/g, '♭')
    .replace(/#(?=\d)/g, '♯')
    .replace(/\^/g, 'Δ')
    .replace(/^h/, 'ø')
    .replace(/^o(?!m)/, '°')
}

/**
 * Reads a chord symbol as written: an English letter, in lowercase too, or a French note name for the
 * root ("A7", "Bb-7", "f-", "sib7", "do-"), a suffix ("m", "-", "maj7", "ø", "sus4", "7(b9)"…) and an optional bass after "/".
 * The message of the error is in French: it is read by the person (the agent gets it too).
 */
export function parseChordSymbol(input: string): ChordData {
  const roots = parseRoots(input.trim())
  if (roots.length === 0) {
    throw new EngineError(
      `Accord « ${input} » illisible : il commence par une note (A à G, ou do à si), par exemple A7 ou C-`,
    )
  }
  // The first reading of the root that makes a chord; when none does, the likeliest says what is wrong.
  let problem: unknown
  for (const root of roots) {
    try {
      return parseAfterRoot(input, root)
    } catch (error) {
      problem ??= error
    }
  }
  throw problem
}

/** The suffix and the bass that follow a root. */
function parseAfterRoot(input: string, root: { name: PitchClassName; rest: string }): ChordData {
  let suffix = root.rest.trim()
  let bass: PitchClassName | undefined
  const slash = suffix.lastIndexOf('/')
  // "6/9" and "9/6" are suffixes, not a bass.
  if (slash >= 0 && !/^\s*\d/.test(suffix.slice(slash + 1))) {
    const parsed = parseRoots(suffix.slice(slash + 1).trim()).find(({ rest }) => rest.trim() === '')
    if (!parsed) {
      throw new EngineError(`Basse de l’accord « ${input} » illisible : une note après « / », par exemple C/E`)
    }
    bass = parsed.name
    suffix = suffix.slice(0, slash).trim()
  }
  for (const [written, kind, extra] of SORTED_SUFFIXES) {
    if (!suffix.startsWith(written)) continue
    const degrees = parseDegrees(suffix.slice(written.length), kind)
    if (!degrees) continue
    const all = [...(extra ?? []), ...degrees]
    return {
      root: root.name,
      kind,
      text: displaySuffix(suffix),
      ...(all.length > 0 ? { degrees: all } : {}),
      ...(bass ? { bass } : {}),
    }
  }
  throw new EngineError(
    `Accord « ${input} » : suffixe « ${suffix} » inconnu (par exemple m, -, 7, maj7, ^7, m7, ø, h7, °, o7, sus4, 6, 69, 9, 7b9, 7#11, alt)`,
  )
}

/** "C", "Bb", "F#" (ASCII accidentals): how the model and the forms read a root. */
export function pitchClassText(name: PitchClassName): string {
  return name.step + (name.alter > 0 ? '#'.repeat(name.alter) : 'b'.repeat(-name.alter))
}

/** "A7", "C-", "Bbmaj7/D": the symbol as text, readable again by `parseChordSymbol`. */
export function chordText(chord: ChordData): string {
  return `${pitchClassText(chord.root)}${chord.text}${chord.bass ? `/${pitchClassText(chord.bass)}` : ''}`
}

export function pitchClassOf(name: PitchClassName): number {
  return (((STEP_SEMITONES[name.step] + name.alter) % 12) + 12) % 12
}

/** Semitones above the root of the chord's notes, degrees applied. */
export function chordIntervals(chord: Pick<ChordData, 'kind' | 'degrees'>): number[] {
  const tones = [...KIND_INTERVALS[chord.kind]]
  for (const degree of chord.degrees ?? []) {
    const semitone = (DEGREE_SEMITONES[degree.value] + degree.alter + 12) % 12
    const index = tones.findIndex((tone, i) => i > 0 && (DEGREE_CLASS[degree.value] ?? []).includes(tone))
    if (degree.type === 'subtract') {
      if (index >= 0) tones.splice(index, 1)
    } else if (degree.type === 'alter' && index >= 0) {
      tones[index] = semitone
    } else if (!tones.includes(semitone)) {
      tones.push(semitone)
    }
  }
  return tones
}

/** The pitch classes (0 = C) of a chord, root first. */
export function chordPitchClasses(chord: ChordData): number[] {
  const root = pitchClassOf(chord.root)
  return chordIntervals(chord).map((interval) => (root + interval) % 12)
}

export function sameChord(a: ChordData, b: ChordData): boolean {
  return chordText(a) === chordText(b)
}
