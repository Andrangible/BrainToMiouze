import { describe, expect, it } from 'vitest'
import { loadToolkit } from '../render/verovio'
import { MEASURES, notationMei, parseNotation, REPEATS, sessionPages, shiftNotation } from './plan'
import { addToProbe, describeProbe, emptyProbe, type InkStroke, strokesByCell } from './record'

describe('the pages to write', () => {
  const cells = (session: 1 | 2) => sessionPages(session).flat()

  it('ask for each symbol the same number of times, in another order in the second session', () => {
    for (const session of [1, 2] as const) {
      const counts = new Map<string, number>()
      for (const cell of cells(session))
        if (cell.kind === 'symbol') counts.set(cell.target, (counts.get(cell.target) ?? 0) + 1)
      expect(counts.size).toBe(18)
      expect([...counts.values()].every((count) => count === REPEATS)).toBe(true)
    }
    expect(cells(1).map((cell) => cell.target)).not.toEqual(cells(2).map((cell) => cell.target))
    expect(sessionPages(1)).toEqual(sessionPages(1))
  })

  it('spread the other kinds among the symbols', () => {
    const pages = sessionPages(1)
    expect(pages.flat()).toHaveLength(18 * REPEATS + 22 + 15 + 10 + MEASURES.length)
    const firstHalf = new Set(pages.slice(0, pages.length / 2).map((page) => page[0].kind))
    expect([...firstHalf].sort()).toEqual(['gesture', 'group', 'head', 'measure', 'symbol'])
  })

  it('hold full measures', () => {
    for (const notation of MEASURES) {
      const length = parseNotation(notation).reduce((sum, e) => sum + (e.dotted ? 1.5 : 1) / e.value, 0)
      expect(length, notation).toBe(1)
    }
    expect(shiftNotation('q.5 (e0 e2+4) er', 1)).toBe('q.6 (e1 e3+5) er')
  })

  it('have a model that Verovio draws, with every note, rest, dot and accidental', async () => {
    const toolkit = await loadToolkit()
    toolkit.setOptions({ inputFrom: 'mei' })
    const notations = new Set([...cells(1), ...cells(2)].flatMap((cell) => cell.notation ?? []))
    for (const notation of notations) {
      expect(toolkit.loadData(notationMei(notation)), notation).toBeTruthy()
      const svg = toolkit.renderToSVG(1)
      const events = parseNotation(notation)
      const count = (name: string) => svg.match(new RegExp(`class="${name}"`, 'g'))?.length ?? 0
      expect(count('notehead'), notation).toBe(events.reduce((sum, e) => sum + e.positions.length, 0))
      expect(count('rest'), notation).toBe(events.filter((e) => !e.positions.length).length)
      expect(count('accid'), notation).toBe(events.filter((e) => e.accidental).length)
      expect(count('beam'), notation).toBe(events.filter((e) => e.beamStart).length)
      expect(count('dots'), notation).toBe(events.filter((e) => e.dotted).length)
      // The G clef's glyph: the group stays, empty.
      expect(svg, notation).not.toContain('E050')
    }
  })

  it('place notes in treble clef', () => {
    expect(notationMei('q0')).toContain('pname="e" oct="4"')
    expect(notationMei('q-2')).toContain('pname="c" oct="4"')
    expect(notationMei('q5')).toContain('pname="c" oct="5"')
  })
})

describe('the recorded strokes', () => {
  const stroke = (...xs: number[]): InkStroke => ({ pointer: 'pen', points: xs.map((x) => [x, 2, 0, 0.5, 0, 0]) })

  it('belong to the cell their middle is in', () => {
    const [a, b, c] = [stroke(1, 5), stroke(9, 14), stroke(25)]
    expect(strokesByCell([{ width: 10 }, { width: 10 }], [a, b, c])).toEqual([[a], [b, c]])
  })
})

describe('the device test', () => {
  it('sums up what the pen sent', () => {
    const probe = emptyProbe()
    const event = { pointerType: 'pen', button: -1, buttons: 0, pressure: 0, tiltX: 0, tiltY: 0, points: 1 }
    expect(describeProbe(probe)).toBe('rien reçu')
    addToProbe(probe, { ...event, type: 'pointermove', timeStamp: 0 }, false)
    addToProbe(probe, { ...event, type: 'pointerdown', button: 0, buttons: 1, timeStamp: 10 }, true)
    const move = { ...event, type: 'pointermove', buttons: 1, pressure: 0.4, tiltX: 20, points: 4 }
    addToProbe(probe, { ...move, timeStamp: 20 }, true)
    addToProbe(probe, { ...move, pressure: 0.6, timeStamp: 36 }, true, 20)
    addToProbe(probe, { ...event, type: 'contextmenu', timeStamp: 40 }, true)
    expect(describeProbe(probe)).toBe(
      'survol vu (buttons 0) · 1 contact (button 0) · 250 points/s · pression 0.4 à 0.6 · ' +
        'buttons 1 pendant le trait · inclinaison reçue · menu contextuel demandé',
    )
  })
})
