/**
 * Symbols of the radial menu, drawn in SVG (24×24, currentColor): note values, rests, arrows. Fonts
 * with musical symbols are missing on many phones, so nothing relies on a glyph of a font.
 */
import type { NoteValue } from '../engine/model/types'

export type GlyphName =
  | `note-${NoteValue}`
  | `rest-${NoteValue}`
  | 'add-note'
  | 'add-rest'
  | 'pitch'
  | 'up'
  | 'down'
  | 'octave-up'
  | 'octave-down'
  | 'enharmonic'
  | 'erase'
  | 'back'
  | 'before'
  | 'after'
  | 'duration'
  | 'dotted-note'
  | 'dotted-rest'
  | 'nudge'
  | 'left'
  | 'right'
  | 'mode-insert'
  | 'mode-overwrite'
  | 'tuplet'
  | `tuplet-${number}`
  | `tuplet-${number}:${number}`
  | 'tuplet-other'
  | 'tuplet-remove'
  | 'tie'
  | 'voice'
  | `voice-${1 | 2 | 3 | 4}`
  | 'split'
  | 'merge'
  | 'hide-rest'
  | 'hand-up'
  | 'hand-down'
  | 'clipboard'
  | 'copy'
  | 'cut'
  | 'paste'
  | 'chords'
  | 'chords-detect'
  | 'chords-write'
  | 'chords-erase'
  | `chords-grid-${'measure' | 'half' | 'beat'}`
  | `chords-style-${'standard' | 'jazz'}`

/** A filled note head, its center at (x, y). */
const head = (x: number, y: number) =>
  `<ellipse cx="${x}" cy="${y}" rx="4.1" ry="2.9" transform="rotate(-22 ${x} ${y})"/>`
/** A hollow note head. */
const hollow = (x: number, y: number) =>
  `<ellipse cx="${x}" cy="${y}" rx="3.6" ry="2.4" transform="rotate(-22 ${x} ${y})" fill="none" stroke="currentColor" stroke-width="1.7"/>`
const stem = (x: number, top: number, bottom: number) =>
  `<rect x="${x}" y="${top}" width="1.4" height="${bottom - top}"/>`
/** A flag hanging from the top of a stem at x. */
const flag = (x: number, y: number) => `<path d="M${x} ${y} c0.3 3.4 5.6 4.6 4.4 10.2 c-0.2-3-2.2-4.8-4.4-5.2z"/>`

const NOTES: Record<NoteValue, string> = {
  whole: `<ellipse cx="12" cy="13" rx="5.6" ry="3.6" fill="none" stroke="currentColor" stroke-width="2.2"/>`,
  half: hollow(9.5, 17.5) + stem(12.2, 3, 17),
  quarter: head(9.5, 17.5) + stem(12.2, 3, 17),
  eighth: head(8, 17.5) + stem(10.7, 3, 17) + flag(11.4, 3),
  '16th': head(8, 18) + stem(10.7, 2.5, 17.5) + flag(11.4, 2.5) + flag(11.4, 7),
  '32nd': head(8, 19) + stem(10.7, 1, 18.5) + flag(11.4, 1) + flag(11.4, 5) + flag(11.4, 9),
}

/** A thin staff line, for the rests that sit on or hang from it. */
const line = (y: number) => `<rect x="4" y="${y}" width="16" height="1" opacity="0.6"/>`
/** The dot and stroke of an eighth rest, one per flag. */
const restFlag = (x: number, y: number) =>
  `<circle cx="${x}" cy="${y}" r="2"/><path d="M${x} ${y + 1.6} c2 0.9 4 0.2 5.6-2" fill="none" stroke="currentColor" stroke-width="1.5"/>`

const RESTS: Record<NoteValue, string> = {
  whole: line(9) + `<rect x="8" y="9.5" width="8" height="4"/>`,
  half: line(14) + `<rect x="8" y="10" width="8" height="4"/>`,
  // Zigzag: thin, thick, thin, then the hook.
  quarter:
    `<path d="M9.4 2.8 13.9 8.4M10.2 13.1l4 4.7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>` +
    `<path d="M13.9 8.4 10.2 13.1" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round"/>` +
    `<path d="M14.2 17.8c-3-1.5-5.4-0.4-2.6 3.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
  eighth: restFlag(10, 8) + `<path d="M15.6 6.3 11 20" fill="none" stroke="currentColor" stroke-width="1.5"/>`,
  '16th':
    restFlag(10.5, 5) +
    restFlag(9, 11) +
    `<path d="M16.1 3.3 10.5 21" fill="none" stroke="currentColor" stroke-width="1.5"/>`,
  '32nd':
    restFlag(11, 3) +
    restFlag(9.8, 9) +
    restFlag(8.6, 15) +
    `<path d="M16.6 1.3 10 22.5" fill="none" stroke="currentColor" stroke-width="1.5"/>`,
}

const plus = `<path d="M18 2.5v7M14.5 6h7" fill="none" stroke="currentColor" stroke-width="1.8"/>`
const arrow = (up: boolean, x = 12) =>
  up
    ? `<path d="M${x} 20V5M${x - 5} 10l5-5 5 5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`
    : `<path d="M${x} 4v15M${x - 5} 14l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`
/** "8" written small beside an arrow: an octave. */
const eight = `<text x="19.5" y="15.5" font-size="9" font-weight="700" text-anchor="middle" fill="currentColor" font-family="system-ui, sans-serif">8</text>`

const OTHERS: Record<string, string> = {
  'add-note': NOTES.quarter + plus,
  'add-rest': `<g transform="translate(-2 1)">${RESTS.quarter}</g>` + plus,
  pitch: `<path d="M8 10V3M4.5 6.5 8 3l3.5 3.5M16 14v7M12.5 17.5 16 21l3.5-3.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>${head(12, 12)}`,
  up: arrow(true),
  down: arrow(false),
  left: `<path d="M20 12H5M10 7l-5 5 5 5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
  right: `<path d="M4 12h15M14 7l5 5-5 5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
  // A note between two arrows: it moves sideways, in time.
  nudge:
    head(11, 16) +
    stem(13.7, 3, 15.5) +
    `<path d="M1.5 12h4.5M3.6 9.6 1.5 12l2.1 2.4M22.5 12H18M20.4 9.6l2.1 2.4-2.1 2.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>`,
  // A text cursor, and what follows pushed to the right.
  'mode-insert': `<path d="M6 4v16M3.5 4h5M3.5 20h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M11 12h10M17 8l4 4-4 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
  // A block written over another one.
  'mode-overwrite': `<rect x="2.5" y="5" width="11" height="10" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="2.5 2"/><rect x="9" y="9" width="12.5" height="10" rx="1.5"/>`,
  'octave-up': arrow(true, 9) + eight,
  'octave-down': arrow(false, 9) + eight,
  // An eraser, tilted.
  erase: `<path d="M14.6 3.6 21 10l-9.5 9.5H7.4L3 15.1zM9.8 8.4l6.4 6.4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/><path d="M12 19.5h9" stroke="currentColor" stroke-width="1.9"/>`,
  back: `<path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`,
  // A note above a double arrow: its length.
  duration:
    head(8, 13) +
    stem(10.7, 1.5, 12.5) +
    `<path d="M3 20h18M6 17l-3 3 3 3M18 17l3 3-3 3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
  'dotted-note': `<g transform="translate(-3 0)">${NOTES.quarter}</g><circle cx="17" cy="17.5" r="2.2"/>`,
  'dotted-rest': `<g transform="translate(-3 0)">${RESTS.quarter}</g><circle cx="18" cy="12" r="2.2"/>`,
  // The selection as a box, the new event on one side of it.
  before: `${head(6, 12)}<rect x="12" y="4.5" width="9" height="15" rx="2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="2.5 2"/>`,
  after: `<rect x="3" y="4.5" width="9" height="15" rx="2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="2.5 2"/>${head(18, 12)}`,
}

/** A tuplet bracket under its number (digits and a colon only, checked by the caller). */
function tuplet(text: string): string {
  const size = text.length <= 1 ? 11 : text.length <= 2 ? 10 : text.length <= 4 ? 8 : 6.5
  return (
    `<path d="M2.5 19v-4h19v4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>` +
    `<text x="12" y="${12 - (11 - size) / 3}" font-size="${size}" font-weight="700" text-anchor="middle" fill="currentColor" font-family="system-ui, sans-serif">${text}</text>`
  )
}

Object.assign(OTHERS, {
  // A sharp and a flat, both ways: the other name of the note.
  enharmonic:
    `<text x="6.5" y="13" font-size="12" font-weight="700" text-anchor="middle" fill="currentColor" font-family="system-ui, sans-serif">♯</text>` +
    `<text x="17.5" y="15" font-size="12" font-weight="700" text-anchor="middle" fill="currentColor" font-family="system-ui, sans-serif">♭</text>` +
    `<path d="M5 19.5h14M16.8 17.6l2.2 1.9-2.2 1.9M7.2 17.6 5 19.5l2.2 1.9" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>`,
  tuplet: tuplet('3'),
  'tuplet-other': tuplet('x:y'),
  // The bracket crossed out.
  'tuplet-remove':
    tuplet('3') + `<path d="M4 4l16 16" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>`,
  // Two quarter notes of the same pitch and the tie under them.
  tie:
    head(5.5, 12.5) +
    stem(8.2, 1, 12) +
    head(16.5, 12.5) +
    stem(19.2, 1, 12) +
    `<path d="M4 17c3 3.6 11.5 3.6 14.5 0" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>`,
})

/** A small number in the upper right corner (a voice). */
const corner = (text: string) =>
  `<text x="19" y="9" font-size="9.5" font-weight="700" text-anchor="middle" fill="currentColor" font-family="system-ui, sans-serif">${text}</text>`

/** A stem going down from the left end of a head centered at (x, y). */
const stemDown = (x: number, y: number, bottom: number) => stem(x - 4.1, y + 0.8, bottom)
/** A stem going up from the right end of a head centered at (x, y). */
const stemUp = (x: number, y: number, top: number) => stem(x + 2.7, top, y - 0.8)
const rightArrow = (x: number, y: number) =>
  `<path d="M${x} ${y}h4.4M${x + 2.2} ${y - 2.3}l2.3 2.3-2.3 2.3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`
/** Two staves (three lines each) and a note going from one to the other: down (1) or up (-1). */
const handMove = (direction: 1 | -1) => {
  const lines = (y: number) =>
    [0, 3, 6].map((dy) => `<rect x="2" y="${y + dy}" width="20" height="0.9" opacity="0.55"/>`).join('')
  const [from, to] = direction === 1 ? [4.5, 18.5] : [18.5, 4.5]
  const arrow = `<path d="M15 ${from}V${to - 3.2 * direction}M12.6 ${to - 4.6 * direction}l2.4 ${2.8 * direction} 2.4 ${-2.8 * direction}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`
  return lines(1.5) + lines(15.5) + head(8, from) + arrow
}
/** Drawn at 80 % around the center, for the symbols with two figures. */
const smaller = (body: string) => `<g transform="translate(12 12) scale(0.8) translate(-12 -12)">${body}</g>`
/** Two notes on one beat, as two voices: the upper one stem up, the lower one stem down. */
const twoVoices = (x: number) => head(x, 7) + stemUp(x, 7, 0.5) + head(x, 16) + stemDown(x, 16, 23.5)
/** The same two notes as a chord on one stem. */
const chord = (x: number) => head(x, 7) + head(x, 16) + stemUp(x, 16, 0.5)

Object.assign(OTHERS, {
  // Two notes on one beat: one stem up, one stem down.
  voice: twoVoices(10.5),
  // A note with its stem up (voices 1 and 3) or down (2 and 4), and the number of the voice.
  'voice-1': head(8, 17) + stemUp(8, 17, 3) + corner('1'),
  'voice-2': head(10, 7) + stemDown(10, 7, 21) + corner('2'),
  'voice-3': head(8, 17) + stemUp(8, 17, 3) + corner('3'),
  'voice-4': head(10, 7) + stemDown(10, 7, 21) + corner('4'),
  // A chord becomes two voices.
  split: smaller(chord(2.5) + rightArrow(9.3, 11.5) + twoVoices(21.5)),
  // Two voices become a chord.
  // A pale rest, struck through: hidden (or shown again).
  'hide-rest':
    `<g opacity="0.5">${RESTS.quarter}</g>` +
    `<path d="M5 20L19 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
  merge: smaller(twoVoices(2.6) + rightArrow(9.3, 11.5) + chord(19.3)),
  // A note leaving one staff for the other, under or over it: the other hand of the piano.
  'hand-down': handMove(1),
  'hand-up': handMove(-1),
})

const outline = (d: string, width = 1.8) =>
  `<path d="${d}" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`
/** A small quarter note, drawn on a sheet. */
const smallNote = (x: number, y: number) => `<g transform="translate(${x} ${y}) scale(0.55)">${NOTES.quarter}</g>`
const board = outline('M8 4.5H5.5v17h13v-17H16') + `<rect x="8" y="2.5" width="8" height="4" rx="1.2"/>`

Object.assign(OTHERS, {
  // Two sheets, one over the other.
  clipboard: outline('M15.5 7V3h-12v14H8') + outline('M8.5 7h12v14.5h-12z') + smallNote(8.3, 7.5),
  copy: outline('M15.5 7V3h-12v14H8') + outline('M8.5 7h12v14.5h-12zM14.5 10.8v7M11 14.3h7'),
  // Scissors.
  cut:
    `<circle cx="6.5" cy="18" r="2.8" fill="none" stroke="currentColor" stroke-width="1.8"/>` +
    `<circle cx="17.5" cy="18" r="2.8" fill="none" stroke="currentColor" stroke-width="1.8"/>` +
    outline('M8 15.6 16.5 3M16 15.6 7.5 3'),
  // A clipboard, and an arrow onto it.
  paste: board + outline('M12 9v8.5M8.8 14.5l3.2 3.2 3.2-3.2', 2),
})

/** A chord symbol written above a line of the staff (fixed texts of this module only). */
const symbol = (text: string, y = 12, size = 10) =>
  `<text x="12" y="${y}" font-size="${size}" font-weight="700" text-anchor="middle" fill="currentColor" font-family="system-ui, sans-serif">${text}</text>`
const staffLine = `<rect x="2" y="17" width="20" height="1.4"/><rect x="2" y="21" width="20" height="1.4"/>`
/** A measure, divided into equal parts by dotted lines. */
const measureBox = (parts: number) =>
  `<rect x="2.5" y="7" width="19" height="10" rx="1" fill="none" stroke="currentColor" stroke-width="1.6"/>` +
  Array.from({ length: parts - 1 }, (_, i) => {
    const x = 2.5 + (19 * (i + 1)) / parts
    return `<path d="M${x} 7.5v9" stroke="currentColor" stroke-width="1.2" stroke-dasharray="1.6 1.4"/>`
  }).join('')

Object.assign(OTHERS, {
  // "C7" above the staff.
  chords: symbol('C7') + staffLine,
  // Found from the notes: "C?" over the notes.
  'chords-detect': symbol('C?', 10.5) + head(8, 18.5) + head(16, 16.5),
  // Written by hand: "C7" and a pen.
  'chords-write':
    symbol('C7', 11, 9) +
    `<path d="M5 21.5l1-3.4 9.5-9.5 2.4 2.4-9.5 9.5z" transform="translate(4 -1)" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>`,
  'chords-erase':
    symbol('C7') + staffLine + `<path d="M4 20L20 4" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>`,
  'chords-grid-measure': measureBox(1),
  'chords-grid-half': measureBox(2),
  'chords-grid-beat': measureBox(4),
  'chords-style-standard': symbol('Cm', 15.5, 11),
  'chords-style-jazz': symbol('C−', 15.5, 11),
})

/** The SVG of a symbol (fixed markup of this module, never user text). */
export function glyph(name: GlyphName): string {
  const [kind, value] = name.split(/-(.+)/) as [string, NoteValue]
  const ratio = kind === 'tuplet' && /^\d{1,2}(:\d{1,2})?$/.test(value) ? tuplet(value) : undefined
  const body =
    ratio ??
    (kind === 'note' && value in NOTES ? NOTES[value] : kind === 'rest' && value in RESTS ? RESTS[value] : OTHERS[name])
  return `<svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor" aria-hidden="true">${body ?? ''}</svg>`
}
