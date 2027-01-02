import { describe, expect, it } from 'vitest'
import {
  BUTTON_SIZE,
  chordFormSide,
  clampBox,
  placeChordForm,
  DEFAULT_PREFS,
  initialNudgeValue,
  loadRadialPrefs,
  MOVE_SIZE,
  movePosition,
  radialItems,
  ringPositions,
  ringRadius,
  shortcutAction,
  validRatio,
} from './radial'

const storage = (value: unknown) => ({ getItem: () => JSON.stringify(value) })

describe('radial menu', () => {
  it('places the arrows around every ring without touching a button, on a 360 px screen', () => {
    for (let count = 2; count <= 10; count++) {
      const places = (['previous', 'next', 'up', 'down'] as const).map((direction) => movePosition(direction, count))
      for (const [i, place] of places.entries()) {
        for (const button of ringPositions(count)) {
          const apart = Math.hypot(place.x - button.x, place.y - button.y)
          expect(apart).toBeGreaterThan((BUTTON_SIZE + MOVE_SIZE) / 2)
        }
        for (const other of places.slice(i + 1)) {
          expect(Math.hypot(place.x - other.x, place.y - other.y)).toBeGreaterThan(MOVE_SIZE)
        }
        expect(Math.abs(place.x) + MOVE_SIZE / 2).toBeLessThanOrEqual(352 / 2)
        // No higher than the ring.
        expect(Math.abs(place.y) + MOVE_SIZE / 2).toBeLessThanOrEqual(ringRadius(count) + BUTTON_SIZE / 2 + 8)
      }
    }
  })

  it('offers insert or overwrite in every sub-menu that changes a length', () => {
    for (const level of ['note', 'rest', 'duration', 'nudge', 'tuplet'] as const) {
      const mode = radialItems(level, DEFAULT_PREFS).find((item) => item.key === 'mode')
      expect(mode?.toggle).toBeDefined()
    }
    const note = radialItems('note', DEFAULT_PREFS)
    expect(note.find((item) => item.key === 'quarter')?.action).toMatchObject({ kind: 'insert', mode: 'insert' })
    const toggled = note.find((item) => item.key === 'mode')!.toggle!
    expect(toggled.modes).toEqual({
      insert: 'overwrite',
      duration: 'overwrite',
      nudge: 'overwrite',
      tuplet: 'overwrite',
      paste: 'overwrite',
    })
    expect(radialItems('note', toggled).find((item) => item.key === 'half')?.action).toMatchObject({
      mode: 'overwrite',
    })
    // Each sub-menu keeps its own mode.
    expect(radialItems('duration', toggled).find((item) => item.key === 'dot')?.action).toEqual({
      kind: 'dot',
      mode: 'overwrite',
    })
  })

  it('nudges by the value of the first selected note, which a tap cycles through the note values', () => {
    let value = initialNudgeValue({ rests: false, first: 'eighth' })
    expect(initialNudgeValue(undefined)).toBe('quarter')
    const seen: string[] = []
    for (let i = 0; i < 6; i++) {
      const items = radialItems('nudge', DEFAULT_PREFS, { rests: false }, value)
      seen.push(value)
      expect(items.find((item) => item.key === 'nudge-later')?.action).toEqual({
        kind: 'nudge',
        direction: 1,
        value,
        mode: 'overwrite',
      })
      value = items.find((item) => item.key === 'nudge-value')!.cycle!
    }
    expect(seen).toEqual(['eighth', '16th', 'whole', 'half', 'quarter', 'eighth'])
    // Without a value given, the first value of the selection.
    expect(radialItems('nudge', DEFAULT_PREFS, { rests: true, first: 'half' })[1].action).toMatchObject({
      value: 'half',
    })
  })

  it('has no way back in the ring: the center of a sub-menu is its parent', () => {
    for (const level of ['pitch', 'note', 'rest', 'duration', 'nudge', 'tuplet'] as const) {
      expect(radialItems(level, DEFAULT_PREFS).map((item) => item.key)).not.toContain('back')
    }
  })

  it('loads the saved choices, and ignores what it does not know', () => {
    expect(loadRadialPrefs(storage({ where: 'before', modes: { duration: 'insert' }, nudgeValue: 'eighth' }))).toEqual({
      ...DEFAULT_PREFS,
      where: 'before',
      modes: { ...DEFAULT_PREFS.modes, duration: 'insert' },
    })
    expect(loadRadialPrefs(storage({ modes: { insert: 'sideways' }, value: 7 }))).toEqual(DEFAULT_PREFS)
    expect(loadRadialPrefs({ getItem: () => '{oops' })).toEqual(DEFAULT_PREFS)
  })

  it('offers the usual tuplets, another ratio, the last other one, and removes a tuplet', () => {
    const keys = (items: { key: string }[]) => items.map((item) => item.key)
    const plain = radialItems('tuplet', DEFAULT_PREFS)
    expect(keys(plain)).toEqual([
      'tuplet-3-2',
      'tuplet-5-4',
      'tuplet-6-4',
      'tuplet-7-4',
      'tuplet-2-3',
      'tuplet-4-3',
      'tuplet-other',
      'mode',
    ])
    expect(plain[0]).toMatchObject({
      glyph: 'tuplet-3',
      title: 'Triolet 3:2 : 3 notes dans le temps de 2',
      action: { kind: 'tuplet', actual: 3, normal: 2, mode: 'overwrite' },
    })
    expect(plain.find((item) => item.key === 'tuplet-other')?.form).toBe('tuplet')

    const chopin = radialItems(
      'tuplet',
      { ...DEFAULT_PREFS, ratio: { actual: 11, normal: 8 } },
      {
        rests: false,
        tuplet: { actual: 11, normal: 8 },
      },
    )
    expect(chopin.find((item) => item.key === 'tuplet-11-8')).toMatchObject({ glyph: 'tuplet-11:8', current: true })
    expect(chopin.find((item) => item.key === 'untuplet')?.action).toEqual({ kind: 'untuplet', mode: 'overwrite' })

    expect(validRatio({ actual: 11, normal: 8 })).toBe(true)
    expect(validRatio({ actual: 4, normal: 4 })).toBe(false)
    expect(validRatio({ actual: 1, normal: 2 })).toBe(false)
    expect(validRatio({ actual: 2.5, normal: 2 })).toBe(false)
    expect(loadRadialPrefs(storage({ ratio: { actual: 11, normal: 8 } })).ratio).toEqual({ actual: 11, normal: 8 })
    expect(loadRadialPrefs(storage({ ratio: { actual: 3, normal: 3 } })).ratio).toBeUndefined()
  })

  it('copies and cuts, and offers to paste once something is copied', () => {
    const keys = (items: { key: string }[]) => items.map((item) => item.key)
    expect(radialItems('root', DEFAULT_PREFS).find((item) => item.key === 'clipboard')?.open).toBe('clipboard')
    // The widest ring still fits on a small phone (320 px, less the margins of the zone).
    const root = radialItems('root', DEFAULT_PREFS).length
    expect(2 * (ringRadius(root) + BUTTON_SIZE / 2 + 6)).toBeLessThanOrEqual(312)
    expect(keys(radialItems('clipboard', DEFAULT_PREFS))).toEqual(['copy', 'cut'])
    const full = radialItems('clipboard', DEFAULT_PREFS, { rests: false, clipboard: '4 notes' })
    expect(keys(full)).toEqual(['paste', 'copy', 'cut', 'mode'])
    expect(full[0]).toMatchObject({
      title: 'Coller 4 notes à partir de la sélection (Ctrl+V)',
      action: { kind: 'paste', mode: 'overwrite' },
    })
    const insert = full.find((item) => item.key === 'mode')!.toggle!
    expect(insert.modes).toEqual({ ...DEFAULT_PREFS.modes, paste: 'insert' })
    expect(loadRadialPrefs(storage(insert)).modes.paste).toBe('insert')

    const press = (key: string, more = {}) =>
      shortcutAction({ key, ctrlKey: true, metaKey: false, altKey: false, ...more }, 'insert')
    expect(press('c')).toEqual({ kind: 'copy' })
    expect(press('X')).toEqual({ kind: 'cut' })
    expect(press('v')).toEqual({ kind: 'paste', mode: 'insert' })
    expect(press('c', { ctrlKey: false, metaKey: true })).toEqual({ kind: 'copy' })
    expect(press('c', { shiftKey: true })).toBeUndefined()
    expect(press('c', { ctrlKey: false })).toBeUndefined()
  })

  it('ties or unties from the duration sub-menu', () => {
    const tie = (tied?: boolean) =>
      radialItems('duration', DEFAULT_PREFS, { rests: false, ...(tied === undefined ? {} : { tied }) }).find(
        (item) => item.key === 'tie',
      )
    expect(tie()).toMatchObject({
      action: { kind: 'tie' },
      current: false,
      title: 'Lier à la note suivante de même hauteur',
    })
    expect(tie(true)).toMatchObject({ current: true, title: 'Délier' })
  })

  it('changes the voice, splits and merges stems, and marks the voice of the selection', () => {
    const items = radialItems('voice', DEFAULT_PREFS, { rests: false, voices: [2] })
    expect(items.map((item) => item.key)).toEqual(['voice-1', 'voice-2', 'voice-3', 'voice-4', 'split', 'merge'])
    expect(items.filter((item) => item.current).map((item) => item.key)).toEqual(['voice-2'])
    expect(items[0].action).toEqual({ kind: 'voice', voice: 1 })
    expect(radialItems('voice', DEFAULT_PREFS, { rests: false, voices: [1, 2] }).some((item) => item.current)).toBe(
      false,
    )
    expect(radialItems('root', DEFAULT_PREFS).find((item) => item.key === 'voice')?.open).toBe('voice')
    const key = (code: string, more: Partial<KeyboardEvent> = {}) =>
      shortcutAction({ key: 'x', code, ctrlKey: true, metaKey: false, altKey: true, ...more })
    expect(key('Digit2')).toEqual({ kind: 'voice', voice: 2 })
    expect(key('Numpad4')).toEqual({ kind: 'voice', voice: 4 })
    expect(key('Digit5')).toBeUndefined()
    expect(key('Digit1', { ctrlKey: false })).toBeUndefined()
  })

  it('moves notes to the other hand of the piano from the voice sub-menu, and with Ctrl+Shift+arrows', () => {
    expect(radialItems('voice', DEFAULT_PREFS, { rests: false }).some((item) => item.key === 'hand')).toBe(false)
    const hand = radialItems('voice', DEFAULT_PREFS, { rests: false, otherHand: 'gauche' }).find(
      (item) => item.key === 'hand',
    )
    expect(hand).toMatchObject({ action: { kind: 'hand' }, glyph: 'hand-down' })
    expect(hand?.title).toContain('main gauche')
    const arrow = (key: string, shiftKey: boolean) =>
      shortcutAction({ key, ctrlKey: true, metaKey: false, altKey: false, shiftKey })
    expect(arrow('ArrowDown', true)).toEqual({ kind: 'hand', direction: 1 })
    expect(arrow('ArrowUp', true)).toEqual({ kind: 'hand', direction: -1 })
    expect(arrow('ArrowUp', false)).toEqual({ kind: 'pitch', by: 'octave', direction: 1 })
  })

  it('hides or shows rests from the voice sub-menu, and with V', () => {
    expect(radialItems('voice', DEFAULT_PREFS, { rests: false }).some((item) => item.key === 'hide')).toBe(false)
    const hide = radialItems('voice', DEFAULT_PREFS, { rests: true, hiddenRests: false }).find(
      (item) => item.key === 'hide',
    )
    expect(hide).toMatchObject({ action: { kind: 'hide' }, current: false })
    expect(hide?.title).toContain('Cacher')
    const show = radialItems('voice', DEFAULT_PREFS, { rests: true, hiddenRests: true }).find(
      (item) => item.key === 'hide',
    )
    expect(show).toMatchObject({ current: true })
    expect(show?.title).toContain('Montrer')
    expect(shortcutAction({ key: 'v', ctrlKey: false, metaKey: false, altKey: false })).toEqual({ kind: 'hide' })
    expect(shortcutAction({ key: 'j', ctrlKey: false, metaKey: false, altKey: false })).toEqual({ kind: 'enharmonic' })
    // With Ctrl, V pastes.
    expect(shortcutAction({ key: 'v', ctrlKey: true, metaKey: false, altKey: false })?.kind).toBe('paste')
  })
})

describe('radial menu: chord symbols', () => {
  const keys = (items: { key: string }[]) => items.map((item) => item.key)

  it('proposes chords by the grid kept in the form, writes them in a form, and erases them when there are some', () => {
    const info = { staff: 'Flûte', rows: [], any: false, byNotes: false }
    const items = radialItems('chords', DEFAULT_PREFS, { rests: false, chords: info })
    expect(keys(items)).toEqual(['chords-detect', 'chords-grid', 'chords-style', 'chords-form'])
    // « Trouver » opens the form filled with the chords proposed, to check before OK.
    expect(items[0]).toMatchObject({ form: 'chords', detect: 'measure' })
    expect(items[0].action).toBeUndefined()
    const half = items[1].toggle!
    expect(half.chordGrid).toBe('half')
    const jazz = radialItems('chords', half)[2].toggle!
    expect(radialItems('chords', jazz)[0]).toMatchObject({ form: 'chords', detect: 'half' })
    expect(items[3].form).toBe('chords')
    // Notes selected: one chord over them, no grid; symbols already there: they can be erased.
    const notes = radialItems('chords', DEFAULT_PREFS, { rests: false, chords: { ...info, any: true, byNotes: true } })
    expect(keys(notes)).toEqual(['chords-detect', 'chords-style', 'chords-form', 'chords-clear'])
    expect(radialItems('root', DEFAULT_PREFS).some((item) => item.open === 'chords')).toBe(true)
  })

  it('keeps the grid and the style, and ignores what it does not know', () => {
    expect(loadRadialPrefs(storage({ chordGrid: 'beat', chordStyle: 'jazz' }))).toMatchObject({
      chordGrid: 'beat',
      chordStyle: 'jazz',
    })
    expect(loadRadialPrefs(storage({ chordGrid: 'bar', chordStyle: 'pop' }))).toEqual(DEFAULT_PREFS)
    expect(loadRadialPrefs(storage({ chordRespell: true })).chordRespell).toBe(true)
    expect(loadRadialPrefs(storage({ chordRespell: 'yes' })).chordRespell).toBeUndefined()
  })
})

describe('radial menu: chord form placement', () => {
  const area = { top: 60, bottom: 800 }
  it('goes below the selection, else above, else where there is more room', () => {
    expect(chordFormSide({ top: 100, bottom: 200 }, 300, area)).toBe('below')
    expect(chordFormSide({ top: 500, bottom: 700 }, 300, area)).toBe('above')
    expect(chordFormSide({ top: 300, bottom: 400 }, 500, area)).toBe('below')
    expect(chordFormSide({ top: 500, bottom: 650 }, 500, area)).toBe('above')
    expect(chordFormSide(undefined, 300, area)).toBe('center')
    // A selection scrolled out of sight: the form stays by the ring.
    expect(chordFormSide({ top: -400, bottom: -300 }, 300, area)).toBe('center')
  })

  it('places the chord form beside the selection, inside the zone of the score, and keeps it there', () => {
    const zone = { left: 0, top: 60, right: 600, bottom: 800 }
    const size = { width: 400, height: 300 }
    // Below the selection, centred on it, then moved back inside the zone.
    expect(placeChordForm({ left: 100, top: 100, right: 200, bottom: 200 }, size, zone)).toEqual({
      left: 0,
      top: 210,
      side: 'below',
    })
    expect(placeChordForm({ left: 300, top: 600, right: 500, bottom: 700 }, size, zone)).toEqual({
      left: 200,
      top: 290,
      side: 'above',
    })
    expect(placeChordForm(undefined, size, zone)).toEqual({ left: 100, top: 280, side: 'center' })
    // Dragged past an edge: stopped by it; bigger than the zone: at its top left corner.
    expect(clampBox({ left: 500, top: 0 }, size, zone)).toEqual({ left: 200, top: 60 })
    expect(clampBox({ left: -50, top: 900 }, size, zone)).toEqual({ left: 0, top: 500 })
    expect(clampBox({ left: 50, top: 50 }, { width: 700, height: 900 }, zone)).toEqual({ left: 0, top: 60 })
  })
})
