/**
 * What the handwriting test page asks the person to write (ink-test.html): pages of a few cells, each
 * with one symbol, gesture or measure. Notation is written in a compact form, e.g. `q2^`, `(e3 e4)`,
 * `q.5#`, `qr`: a value (w h q e s), a dot, a rest (r) or staff positions joined by +, an accidental
 * (# b n), a stem direction (^ up, v down); parentheses beam notes. Pure, so that it can be tested.
 */

export type CellKind = 'symbol' | 'head' | 'group' | 'gesture' | 'measure'

/** A note already printed on the strip, that the writing completes, erases or circles. */
export interface PrintedNote {
  /** From the left edge of the cell, in staff spaces. */
  x: number
  /** Staff position: 0 on the bottom line, 1 in the space above it… 8 on the top line. */
  position: number
}

export interface Cell {
  kind: CellKind
  /** What is being written, the label of the recorded strokes: `q-up`, `sharp`, `head-hollow`, `measure`… */
  target: string
  /** Shown above the cell, in French. */
  label: string
  /** Width in staff spaces. */
  width: number
  /** The model to copy; none for a gesture. */
  notation?: string
  /** Staff position asked for, when it matters (heads, notes, accidentals, dots). */
  position?: number
  printed?: PrintedNote[]
}

export type SessionNumber = 1 | 2

/** Samples of each symbol in a session. */
export const REPEATS = 8
const SYMBOLS_PER_PAGE = 8

const UP = [1, 2, 3, 0, 2, -1, 3, 1]
const DOWN = [4, 5, 6, 7, 5, 8, 4, 6]
/** Lines and spaces in turn: the dot of a note on a line goes in the space above. */
const BESIDE = [2, 3, 1, 4, 5, 6, 0, 7]

const NOTE_NAMES = { h: 'Blanche', q: 'Noire', e: 'Croche', s: 'Double croche' }
const ACCIDENTALS = { '#': ['sharp', 'Dièse'], b: ['flat', 'Bémol'], n: ['natural', 'Bécarre'] } as const

/** The forms to write, each with its cell for a given repetition. */
function symbolForms(): ((repeat: number) => Cell)[] {
  const symbol = (cell: Omit<Cell, 'kind' | 'width'>): Cell => ({ kind: 'symbol', width: 10, ...cell })
  const forms: ((repeat: number) => Cell)[] = []
  for (const [value, name] of Object.entries(NOTE_NAMES)) {
    for (const [direction, mark, positions, where] of [
      ['up', '^', UP, 'en haut'],
      ['down', 'v', DOWN, 'en bas'],
    ] as const) {
      forms.push((repeat) => {
        const position = positions[repeat % positions.length]
        return symbol({
          target: `${value}-${direction}`,
          label: `${name}, hampe ${where}`,
          notation: `${value}${position}${mark}`,
          position,
        })
      })
    }
  }
  forms.push((repeat) => {
    const position = BESIDE[repeat % BESIDE.length]
    return symbol({ target: 'w', label: 'Ronde', notation: `w${position}`, position })
  })
  for (const [value, label] of [
    ['w', 'Pause'],
    ['h', 'Demi-pause'],
    ['q', 'Soupir'],
    ['e', 'Demi-soupir'],
    ['s', 'Quart de soupir'],
  ]) {
    forms.push(() => symbol({ target: `${value}-rest`, label, notation: `${value}r` }))
  }
  for (const [mark, [target, label]] of Object.entries(ACCIDENTALS)) {
    forms.push((repeat) => {
      const position = BESIDE[repeat % BESIDE.length]
      const printed = [{ x: 6, position }]
      return symbol({ target, label: `${label} seulement`, notation: `q${position}${mark}`, position, printed })
    })
  }
  forms.push((repeat) => {
    const position = BESIDE[repeat % BESIDE.length]
    const printed = [{ x: 4, position }]
    return symbol({ target: 'dot', label: 'Point seulement', notation: `q.${position}`, position, printed })
  })
  return forms
}

/** Every position from just below the staff to just above it, filled and hollow. */
function headCells(): Cell[] {
  return Array.from({ length: 11 }, (_, index) => index - 1).flatMap((position) =>
    (['filled', 'hollow'] as const).map((fill): Cell => ({
      kind: 'head',
      target: `head-${fill}`,
      label: fill === 'filled' ? 'Tête noire seule' : 'Tête blanche seule',
      width: 8,
      notation: `${fill === 'filled' ? 'q' : 'h'}${position}-`,
      position,
    })),
  )
}

const GROUPS: [target: string, label: string, notations: string[]][] = [
  ['beam-e', 'Deux croches ligaturées', ['(e1^ e3^)', '(e5v e4v)', '(e2^ e2^)', '(e7v e5v)', '(e0^ e3^)']],
  [
    'beam-s',
    'Quatre doubles croches',
    ['(s0^ s1^ s2^ s3^)', '(s7v s6v s5v s4v)', '(s2^ s1^ s2^ s0^)', '(s4v s5v s4v s6v)', '(s1^ s1^ s3^ s3^)'],
  ],
  ['chord', 'Accord en noire', ['q0+2^', 'q4+6v', 'q0+2+4^', 'q5+7v', 'q1+5v']],
]

function groupCells(): Cell[] {
  return GROUPS.flatMap(([target, label, notations]) =>
    notations.map((notation): Cell => ({ kind: 'group', target, label, width: 16, notation })),
  )
}

function gestureCells(): Cell[] {
  const positions = [2, 5, 3, 6, 1]
  return positions.flatMap((position): Cell[] => [
    {
      kind: 'gesture',
      target: 'scribble',
      label: 'Gribouillez la note du milieu pour l’effacer',
      width: 16,
      printed: [
        { x: 3.5, position: 3 },
        { x: 8, position },
        { x: 12.5, position: 4 },
      ],
    },
    {
      kind: 'gesture',
      target: 'lasso',
      label: 'Entourez les deux notes de gauche',
      width: 16,
      printed: [
        { x: 3.5, position },
        { x: 7, position: position + 1 },
        { x: 12.5, position: 3 },
      ],
    },
  ])
}

/** Whole measures in 4/4, with the symbols above in context. */
export const MEASURES = [
  'q2 q3 q4 q5',
  'h4 q3 qr',
  'q1 (e2 e3) h4',
  'q.5 e4 q3 q2',
  'hr q6 q5#',
  '(e1 e2) (e3 e4) q5 qr',
  'e3 er q4 h2b',
  'w3',
  'q4 (s3 s4 s5 s6) h5',
  'h.2 q4n',
  'er e5 q.4 e3 q2',
  'q0+2 q1+3 h2+4',
]

function measureCells(session: SessionNumber): Cell[] {
  return MEASURES.map((notation): Cell => ({
    kind: 'measure',
    target: 'measure',
    label: 'Mesure à recopier',
    width: 32,
    // The second session asks for other pitches, so that it tests more than the first one's examples.
    notation: session === 1 ? notation : shiftNotation(notation, 1),
  }))
}

/** The same rhythm, every note moved by some staff positions. */
export function shiftNotation(notation: string, by: number): string {
  return notation.replace(/\d+/g, (position) => String(Number(position) + by))
}

/** A repeatable shuffle (mulberry32): the same session asks for the same pages on every device. */
export function shuffled<T>(items: readonly T[], seed: number): T[] {
  let state = seed
  const random = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const result = [...items]
  for (let index = result.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1))
    ;[result[index], result[other]] = [result[other], result[index]]
  }
  return result
}

function chunks<T>(items: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  )
}

/**
 * The pages of a session, symbols in random order (repetitions drawn in a row look too much alike).
 * The other pages are spread among them, so that a session stopped early has some of everything.
 */
export function sessionPages(session: SessionNumber): Cell[][] {
  const seed = session * 1000
  const symbols = symbolForms().flatMap((form) => Array.from({ length: REPEATS }, (_, repeat) => form(repeat)))
  const symbolPages = chunks(shuffled(symbols, seed), SYMBOLS_PER_PAGE)
  const kinds = [
    chunks(shuffled(headCells(), seed + 1), SYMBOLS_PER_PAGE),
    chunks(shuffled(groupCells(), seed + 2), 5),
    chunks(gestureCells(), 5),
    chunks(shuffled(measureCells(session), seed + 3), 3),
  ]
  // One page of each kind in turn.
  const others = [0, 1, 2, 3].flatMap((rank) => kinds.flatMap((kind) => (kind[rank] ? [kind[rank]] : [])))
  const pages: Cell[][] = []
  const total = symbolPages.length + others.length
  for (let index = 0, used = 0; index < total; index++) {
    const due = Math.floor(((index + 1) * others.length) / total)
    if (due > used) pages.push(others[used++])
    else pages.push(symbolPages[index - used])
  }
  return pages
}

export interface NotationEvent {
  /** 1, 2, 4, 8 or 16. */
  value: number
  dotted: boolean
  /** Empty for a rest. */
  positions: number[]
  accidental?: '#' | 'b' | 'n'
  stem?: 'up' | 'down' | 'none'
  beamStart: boolean
  beamEnd: boolean
}

const VALUES: Record<string, number> = { w: 1, h: 2, q: 4, e: 8, s: 16 }
const TOKEN = /^(\()?([whqes])(\.)?(r|-?\d+(?:\+-?\d+)*)([#bn])?([\^v-])?(\))?$/

export function parseNotation(notation: string): NotationEvent[] {
  return notation.split(' ').map((token) => {
    const match = TOKEN.exec(token)
    if (!match) throw new Error(`Unreadable notation: ${token}`)
    const [, open, value, dot, what, accidental, stem, close] = match
    return {
      value: VALUES[value],
      dotted: !!dot,
      positions: what === 'r' ? [] : what.split('+').map(Number),
      ...(accidental ? { accidental: accidental as NotationEvent['accidental'] } : {}),
      ...(stem ? { stem: stem === '^' ? 'up' : stem === 'v' ? 'down' : 'none' } : {}),
      beamStart: !!open,
      beamEnd: !!close,
    }
  })
}

const STEPS = 'cdefgab'
const MEI_ACCIDENTALS = { '#': 's', b: 'f', n: 'n' }

/** A staff position in treble clef, as MEI attributes. */
function meiPitch(position: number): string {
  // The bottom line is E4, two steps above C4.
  const step = position + 2
  return `pname="${STEPS[((step % 7) + 7) % 7]}" oct="${4 + Math.floor(step / 7)}"`
}

/** The model of a cell for Verovio: a lone staff, without clef, as full or as empty as the notation. */
export function notationMei(notation: string): string {
  const layer = parseNotation(notation)
    .map((event) => {
      const length = `dur="${event.value}"${event.dotted ? ' dots="1"' : ''}`
      const stem = event.stem === 'none' ? ' stem.visible="false"' : event.stem ? ` stem.dir="${event.stem}"` : ''
      const accidental = event.accidental ? ` accid="${MEI_ACCIDENTALS[event.accidental]}"` : ''
      const notes = event.positions.map((position) => meiPitch(position))
      const content =
        notes.length === 0
          ? `<rest ${length}/>`
          : notes.length === 1
            ? `<note ${length} ${notes[0]}${accidental}${stem}/>`
            : `<chord ${length}${stem}>${notes.map((note) => `<note ${note}/>`).join('')}</chord>`
      return `${event.beamStart ? '<beam>' : ''}${content}${event.beamEnd ? '</beam>' : ''}`
    })
    .join('')
  return (
    '<?xml version="1.0" encoding="UTF-8"?><mei xmlns="http://www.music-encoding.org/ns/mei" meiversion="5.0">' +
    '<meiHead><fileDesc><titleStmt><title/></titleStmt><pubStmt/></fileDesc></meiHead>' +
    '<music><body><mdiv><score><scoreDef><staffGrp>' +
    '<staffDef n="1" lines="5" clef.shape="G" clef.line="2" clef.visible="false"/>' +
    `</staffGrp></scoreDef><section><measure n="1" right="invis"><staff n="1"><layer n="1">${layer}</layer></staff>` +
    '</measure></section></score></mdiv></body></mei>'
  )
}
