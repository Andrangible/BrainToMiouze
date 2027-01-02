/**
 * Measures the handwriting rules on recordings of the pen test page (ink-test.html):
 * npx tsx scripts/ink-bench.ts encre.json [--session 1|2]. Recordings stay out of the repository.
 */
import { readFileSync } from 'node:fs'
import { recognizeInk } from '../src/ink/recognize'
import { type Cell, parseNotation } from '../src/ink-test/plan'
import { type InkExport, strokesByCell } from '../src/ink-test/record'

const args = process.argv.slice(2)
const session = args.includes('--session') ? Number(args[args.indexOf('--session') + 1]) : undefined
const files = args.filter((arg, index) => !arg.startsWith('--') && args[index - 1] !== '--session')
const ACCIDENTALS = { '#': 'sharp', b: 'flat', n: 'natural' } as const

interface Read {
  /** What is written, without the pitches. */
  shape: string
  positions: number[]
}

function expected(cell: Cell): Read {
  const { kind, target, position } = cell
  if (kind === 'gesture') return { shape: target === 'lasso' ? 'loop loop' : target, positions: [] }
  if (['sharp', 'flat', 'natural'].includes(target)) return { shape: target, positions: [position!] }
  if (target === 'dot') return { shape: target, positions: [] }
  if (target === 'head-filled') return { shape: 'head', positions: [position!] }
  // A hollow head alone is a whole note.
  const events = parseNotation(target === 'head-hollow' ? `w${position}` : cell.notation!)
  return {
    shape: events
      .map(
        (e) =>
          `${e.value}${e.dotted ? '.' : ''}${e.positions.length || 'r'}${e.accidental ? ACCIDENTALS[e.accidental] : ''}`,
      )
      .join(' '),
    positions: events.flatMap((e) => e.positions),
  }
}

function read(cell: Cell, strokes: ReturnType<typeof strokesByCell>[number]): Read {
  const result = recognizeInk(strokes.map((stroke) => stroke.points.map(([x, y]) => ({ x, y }))))
  return {
    shape: [
      ...result.events.map((e) => `${e.value}${e.dotted ? '.' : ''}${e.positions.length || 'r'}${e.accidental ?? ''}`),
      ...result.marks.map((mark) => mark.kind),
      ...result.gestures.map((gesture) => gesture.kind),
      ...result.unread.map(() => '?'),
    ].join(' '),
    positions: [
      ...result.events.flatMap((e) => e.positions),
      ...(cell.target === 'dot' ? [] : result.marks.map((mark) => mark.position)),
    ],
  }
}

const totals = new Map<string, { cells: number; shapes: number; heads: number; pitches: number }>()
let elapsed = 0
for (const file of files) {
  const data = JSON.parse(readFileSync(file, 'utf8')) as InkExport
  for (const page of data.pages.filter((page) => !session || page.session === session)) {
    strokesByCell(page.cells, page.strokes).forEach((strokes, rank) => {
      const cell = page.cells[rank]
      const want = expected(cell)
      const started = performance.now()
      const got = read(cell, strokes)
      elapsed += performance.now() - started
      const total = totals.get(cell.target) ?? { cells: 0, shapes: 0, heads: 0, pitches: 0 }
      totals.set(cell.target, total)
      total.cells++
      const shape = want.shape === got.shape
      if (shape) {
        total.shapes++
        total.heads += want.positions.length
        total.pitches += want.positions.filter((position, index) => position === got.positions[index]).length
      }
      const pitches = want.positions.join() === got.positions.join()
      if (!shape || !pitches)
        console.log(
          `s${page.session} p${page.index + 1}.${rank + 1} ${cell.target} ${cell.notation ?? ''}: ` +
            (shape ? `hauteurs ${want.positions} lues ${got.positions}` : `« ${want.shape} » lu « ${got.shape} »`),
        )
    })
  }
}
const rows = [...totals].map(([target, t]) => ({
  symbole: target,
  cases: t.cells,
  justes: t.shapes,
  hauteurs: t.heads ? `${t.pitches}/${t.heads}` : '',
}))
console.table(rows)
const sum = (pick: (t: { cells: number; shapes: number; heads: number; pitches: number }) => number) =>
  [...totals.values()].reduce((total, t) => total + pick(t), 0)
console.log(
  `Symboles justes : ${sum((t) => t.shapes)}/${sum((t) => t.cells)}, hauteurs : ${sum((t) => t.pitches)}/${sum((t) => t.heads)}, ` +
    `${(elapsed / sum((t) => t.cells)).toFixed(2)} ms par case`,
)
