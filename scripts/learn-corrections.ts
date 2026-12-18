/**
 * Offline trial: what can the engine learn from the corrections made to a transcribed take?
 * Compares the score written from the capture to the score after the user's corrections, attack by
 * attack, and classifies every change. Then the same against today's engine, re-run on the same take.
 *   npx tsx scripts/learn-corrections.ts projet.btm <entry of the insert_capture command>   (VIEW=1 FROM=9 TO=13: views of these measures)
 */
import { readFileSync } from 'node:fs'
import { eventLength } from '../src/engine/model/duration'
import { add, compare, frac, sub, toString, type Fraction, ZERO } from '../src/engine/model/fraction'
import { formatPitch, midiNumber } from '../src/engine/model/pitch'
import type { Score } from '../src/engine/model/types'
import { measureLength } from '../src/engine/model/duration'
import { measureVoices } from '../src/engine/voices'
import { insertCapture } from '../src/engine/ops/insertCapture'
import { scoreView } from '../src/engine/scoreView'
import { parseProject } from '../src/project/format'

interface Attack {
  staff: string
  voice: number
  measure: number
  beat: Fraction // offset in the measure
  pos: Fraction // absolute
  midi: number
  name: string
  dur: Fraction // whole tied chain
  tuplet: string
  value: string
}

function attacks(score: Score): Attack[] {
  const out: Attack[] = []
  for (const staff of score.staves) {
    const hand = staff.name.includes('gauche') ? 'MG' : staff.name.includes('droite') ? 'MD' : staff.name
    const open = new Map<string, Attack>() // voice:midi → attack still tied
    let start = ZERO
    staff.measures.forEach((m, mi) => {
      measureVoices(m).forEach((events, vi) => {
        let pos = ZERO
        for (const e of events) {
          const len = eventLength(e)
          if (e.kind === 'note') {
            for (const h of e.heads) {
              const midi = midiNumber(h.pitch)
              const key = `${vi}:${midi}`
              const prev = open.get(key)
              let a: Attack
              if (prev && compare(add(prev.pos, prev.dur), add(start, pos)) === 0) {
                prev.dur = add(prev.dur, len)
                a = prev
              } else {
                a = {
                  staff: hand,
                  voice: vi + 1,
                  measure: mi + 1,
                  beat: pos,
                  pos: add(start, pos),
                  midi,
                  name: formatPitch(h.pitch),
                  dur: len,
                  tuplet: e.tuplet ? `${e.tuplet.actual}:${e.tuplet.normal}` : '',
                  value: e.value + '.'.repeat(e.dots),
                }
                out.push(a)
              }
              if (h.tieToNext) open.set(key, a)
              else open.delete(key)
            }
          }
          pos = add(pos, len)
        }
      })
      start = add(start, measureLength(score.measures[mi].time))
    })
  }
  return out
}

function hiddenRests(score: Score): number {
  let n = 0
  for (const s of score.staves)
    for (const m of s.measures)
      for (const v of measureVoices(m)) for (const e of v) if (e.kind === 'rest' && e.hidden) n++
  return n
}

type Change = { kind: string; detail: string; where: string }
const EIGHTH = frac(1, 8)

function diff(a: Score, b: Score): Change[] {
  const A = attacks(a),
    B = attacks(b)
  const used = new Set<Attack>()
  const changes: Change[] = []
  const where = (x: Attack) => `${x.staff} m${x.measure} t${toString(add(frac(1), mul4(x.beat)))}`
  const unmatched: Attack[] = []
  for (const x of A) {
    const y = B.find((y) => !used.has(y) && y.staff === x.staff && y.midi === x.midi && compare(y.pos, x.pos) === 0)
    if (y) {
      used.add(y)
      compareMatched(x, y)
    } else unmatched.push(x)
  }
  for (const x of unmatched) {
    const cands = B.filter(
      (y) =>
        !used.has(y) && y.staff === x.staff && y.midi === x.midi && Math.abs(num(sub(y.pos, x.pos))) <= num(EIGHTH),
    )
    cands.sort((p, q) => Math.abs(num(sub(p.pos, x.pos))) - Math.abs(num(sub(q.pos, x.pos))))
    const y = cands[0]
    if (y) {
      used.add(y)
      const d = sub(y.pos, x.pos)
      changes.push({
        kind: 'attaque déplacée',
        detail: `${x.name} ${d.n > 0 ? '+' : ''}${toString(d)} de ronde${y.tuplet !== x.tuplet ? ` (n-olet ${x.tuplet || '–'} → ${y.tuplet || '–'})` : ''}`,
        where: where(x),
      })
      compareMatched(x, y, true)
    } else {
      // the same position with another pitch: pitch correction
      const z = B.find(
        (y) => !used.has(y) && y.staff === x.staff && compare(y.pos, x.pos) === 0 && Math.abs(y.midi - x.midi) <= 2,
      )
      if (z) {
        used.add(z)
        changes.push({ kind: 'hauteur corrigée', detail: `${x.name} → ${z.name}`, where: where(x) })
      } else changes.push({ kind: 'note effacée', detail: `${x.name} (${x.value})`, where: where(x) })
    }
  }
  for (const y of B)
    if (!used.has(y)) changes.push({ kind: 'note ajoutée', detail: `${y.name} (${y.value})`, where: where(y) })
  const h = hiddenRests(b) - hiddenRests(a)
  if (h) changes.push({ kind: 'silences cachés', detail: `${h > 0 ? '+' : ''}${h}`, where: '' })
  return changes

  function compareMatched(x: Attack, y: Attack, moved = false) {
    if (x.name !== y.name) changes.push({ kind: 'enharmonie', detail: `${x.name} → ${y.name}`, where: where(x) })
    if (compare(x.dur, y.dur) !== 0)
      changes.push({
        kind: compare(y.dur, x.dur) > 0 ? 'durée allongée' : 'durée raccourcie',
        detail: `${x.name} ${toString(x.dur)} → ${toString(y.dur)}`,
        where: where(x),
      })
    if (x.voice !== y.voice)
      changes.push({ kind: 'voix changée', detail: `${x.name} v${x.voice} → v${y.voice}`, where: where(x) })
    if (!moved && x.tuplet !== y.tuplet)
      changes.push({ kind: 'n-olet', detail: `${x.name} ${x.tuplet || '–'} → ${y.tuplet || '–'}`, where: where(x) })
  }
}
const num = (f: Fraction) => f.n / f.d
const mul4 = (f: Fraction) => frac(f.n * 4, f.d)

function summarize(title: string, changes: Change[]) {
  console.log(`\n### ${title} : ${changes.length} changements`)
  const by = new Map<string, Change[]>()
  for (const c of changes) by.set(c.kind, [...(by.get(c.kind) ?? []), c])
  // Changes by measure, spelling aside (one line per staff): where the two scores differ in notes, rhythm or voices.
  const perMeasure = new Map<string, number>()
  for (const c of changes) {
    const at = c.where.match(/^(\S+ m\d+)/)?.[1]
    if (at && c.kind !== 'enharmonie') perMeasure.set(at, (perMeasure.get(at) ?? 0) + 1)
  }
  if (perMeasure.size)
    console.log(`  par mesure (sans les enharmonies) : ${[...perMeasure].map(([m, n]) => `${m} ${n}`).join(', ')}`)
  for (const [k, cs] of [...by].sort((p, q) => q[1].length - p[1].length)) {
    console.log(
      `- ${k} (${cs.length}) : ${cs
        .slice(0, 12)
        .map((c) => `${c.detail}${c.where ? ` [${c.where}]` : ''}`)
        .join(' ; ')}${cs.length > 12 ? ' …' : ''}`,
    )
  }
}

const [file, entryArg] = process.argv.slice(2)
const { session } = parseProject(readFileSync(file, 'utf8'))
const captureEntry = Number(entryArg)
const snap = session.undoStack.find((s) => s.entryId === captureEntry)!
const generated = snap.after
const final = session.score

console.log(`Notes : écrites ${attacks(generated).length}, finales ${attacks(final).length}`)
summarize('Prise écrite → partition corrigée', diff(generated, final))

// Step by step, with the command that made each change
console.log('\n## Par commande')
for (const s of session.undoStack) {
  if (s.entryId <= captureEntry) continue
  const e = session.entries.find((x) => x.id === s.entryId)!
  const ch = diff(s.before, s.after)
  if (!ch.length) continue
  const kinds = new Map<string, number>()
  for (const c of ch) kinds.set(c.kind, (kinds.get(c.kind) ?? 0) + 1)
  console.log(`#${e.id} [${e.kind}] ${e.command.slice(0, 70)} → ${[...kinds].map(([k, n]) => `${k} ${n}`).join(', ')}`)
  for (const c of ch.slice(0, 8)) console.log(`     ${c.kind}: ${c.detail} [${c.where}]`)
}

// Today's engine on the same take
const call = session.entries.find((e) => e.id === captureEntry)!.calls.find((c) => c.name === 'insert_capture')!
const today = structuredClone(snap.before)
insertCapture(today, call.input as never)
console.log(`\n## Moteur d'aujourd'hui, même prise, mêmes paramètres`)
summarize('Prise écrite (12 déc.) → moteur d’aujourd’hui', diff(generated, today))
summarize('Moteur d’aujourd’hui → partition corrigée', diff(today, final))
if (process.env.VIEW) {
  console.log('\n--- écrite\n' + scoreView(generated, { from: +(process.env.FROM ?? 1), to: +(process.env.TO ?? 4) }))
  console.log('\n--- corrigée\n' + scoreView(final, { from: +(process.env.FROM ?? 1), to: +(process.env.TO ?? 4) }))
  console.log('\n--- aujourd’hui\n' + scoreView(today, { from: +(process.env.FROM ?? 1), to: +(process.env.TO ?? 4) }))
}
