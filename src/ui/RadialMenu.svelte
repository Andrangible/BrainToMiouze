<script lang="ts">
  import { tick, untrack } from 'svelte'
  import { parseChordSymbol } from '../engine/model/chord'
  import type { NoteValue } from '../engine/model/types'
  import type { ChordAction } from '../session/chords'
  import type { ManualAction } from '../session/manual'
  import type { MoveDirection, SelectionMoves } from '../session/navigate'
  import { glyph, type GlyphName } from './glyphs'
  import {
    BUTTON_SIZE,
    type Box,
    clampBox,
    placeChordForm,
    clampCenter,
    initialNudgeValue,
    MOVE_SIZE,
    movePosition,
    radialItems,
    ringPositions,
    ringRadius,
    type RadialItem,
    type RadialLevel,
    type RadialPrefs,
    type Ratio,
    type SelectionDurations,
    TUPLET_PRESETS,
    validRatio,
  } from './radial'
  import { revealDelta } from './reveal'

  interface Props {
    /** Where the menu opens, in client coordinates (the tap on the selection, the right click). */
    x: number
    y: number
    /** The agent is working: the commands wait. */
    busy?: boolean
    prefs: RadialPrefs
    /** The selected notes or rests, for the duration and nudge sub-menus. */
    durations?: SelectionDurations
    /** Heights of the bars at the top and the bottom of the screen: the ring stays between them. */
    margins?: { top: number; bottom: number }
    /** What the arrows around the ring select (the figure before or after, the other notes of a chord). */
    moves?: SelectionMoves
    /** The selection is made of measures: the names of the arrows. */
    measures?: boolean
    onMove?: (direction: MoveDirection) => void
    onPrefs: (prefs: RadialPrefs) => void
    onAction: (action: ManualAction) => void
    /**
     * While the chord form is open with « Réécrire les notes » checked: what its OK would do, shown on the
     * score as a preview; undefined ends the preview (unchecked, Annuler, closed).
     */
    onPreview?: (action: ChordAction | undefined) => void
    /** Escape, or the selection erased. */
    onClose: () => void
    /** A press outside the buttons: the menu closes, and the press does not select (see App). */
    /**
     * A press outside the buttons: `press` when it starts (the press does not select, see App), `release`
     * when the menu closes. With a mouse or a pen both come at once; a finger closes it only when lifted
     * without moving or scrolling the page, so that the score can be scrolled with the menu open.
     */
    onOutside: (event: PointerEvent, phase: 'press' | 'release') => void
  }

  let {
    x,
    y,
    busy = false,
    prefs,
    durations,
    margins = { top: 0, bottom: 0 },
    moves = {},
    measures = false,
    onMove,
    onPrefs,
    onAction,
    onPreview,
    onClose,
    onOutside,
  }: Props = $props()

  let level = $state<RadialLevel>('root')
  /** The button of the root ring whose sub-menu is open: the sub-menu opens around it. */
  let parent = $state<{ index: number; glyph: GlyphName; title: string }>()
  /** How far a nudge goes: the first selected value each time the sub-menu opens, then cycled by a tap. */
  let nudgeValue = $state<NoteValue>('quarter')
  let menu = $state<HTMLDivElement>()
  /**
   * A form open in place of a ring: another tuplet ratio (its numbers start from the last one), or the chord
   * symbols of the selected measures, a field per beat.
   */
  let form = $state<false | 'tuplet' | 'chords'>(false)
  /**
   * A field per beat: its symbol, and the chords offered under it, the recommended one first (what the
   * engine proposes there when it looked for the chords, else what the notes of the beat make).
   */
  let chordFields = $state<{ measure: number; beat: string; text: string; suggestions: string[] }[][]>([])
  /** The form was filled by « Trouver »: the places where the notes make no clear chord. */
  let chordUnclear = $state<string[]>([])
  let chordDetected = $state(false)
  /** « Trouver » kept chords already written in some fields. */
  let chordKept = $state(false)
  /**
   * The chord form floats on the screen (the score scrolls under it), inside the zone of the score: the
   * selection on the screen when it opened, the side of it the form takes once its size is known, and
   * where it is. `y` is its top edge, or its bottom edge above the selection (it then grows away from it);
   * dragged by its title, it keeps its top edge.
   */
  let chordAnchor = $state<Box>()
  let chordSide = $state<'below' | 'above' | 'center'>()
  let chordHeight = $state(0)
  let chordWidth = $state(0)
  let chordPos = $state<{ left: number; y: number; up: boolean }>()
  let chordZone = $state<Box>()

  /** The box of the selected notes or measures drawn by the score, in client coordinates. */
  function selectionBox(): Box | undefined {
    const boxes = [...document.querySelectorAll('g.selected, g.selected-range')]
      .map((element) => element.getBoundingClientRect())
      .filter((box) => box.height > 0)
    if (boxes.length === 0) return undefined
    return {
      left: Math.min(...boxes.map((box) => box.left)),
      top: Math.min(...boxes.map((box) => box.top)),
      right: Math.max(...boxes.map((box) => box.right)),
      bottom: Math.max(...boxes.map((box) => box.bottom)),
    }
  }

  /**
   * The zone of the score on the screen, in client coordinates: between the bars (as they are now, or as
   * given), across the score's column (beside the history on a computer), above the history kept over the
   * command bar on a phone.
   */
  function scoreZone(edges: { top: number; bottom: number } = margins): Box {
    const margin = 4
    const score = document.querySelector('.score-area')?.getBoundingClientRect()
    const zone = {
      left: Math.max(0, score?.left ?? 0),
      top: edges.top,
      right: Math.min(innerWidth, score && score.width > 0 ? score.right : innerWidth),
      bottom: innerHeight - edges.bottom,
    }
    const history = document.querySelector('.history')?.getBoundingClientRect()
    if (
      history &&
      history.width > 0 &&
      history.left < zone.right &&
      history.right > zone.left &&
      history.top < zone.bottom &&
      history.bottom > zone.top
    ) {
      if (history.top > (zone.top + zone.bottom) / 2) zone.bottom = history.top
      else if (history.left > (zone.left + zone.right) / 2) zone.right = history.left
    }
    return {
      left: zone.left + margin,
      top: zone.top + margin,
      right: zone.right - margin,
      bottom: zone.bottom - margin,
    }
  }

  // Placed once its size is known, then kept in the zone as it grows or shrinks.
  $effect(() => {
    if (form !== 'chords' || chordHeight === 0 || chordWidth === 0) return
    const size = { width: chordWidth, height: chordHeight }
    untrack(() => {
      const zone = (chordZone ??= scoreZone())
      if (!chordSide) {
        const placed = placeChordForm(chordAnchor, size, zone)
        chordSide = placed.side
        const up = placed.side === 'above'
        chordPos = { left: placed.left, y: up ? placed.top + size.height : placed.top, up }
      } else if (chordPos) {
        const top = chordPos.up ? chordPos.y - size.height : chordPos.y
        const kept = clampBox({ left: chordPos.left, top }, size, zone)
        const y = chordPos.up ? kept.top + size.height : kept.top
        if (kept.left !== chordPos.left || y !== chordPos.y) chordPos = { ...chordPos, left: kept.left, y }
      }
    })
  })

  /** Dragging the form by its title: it follows the finger or the mouse, inside the zone of the score. */
  let drag: { id: number; dx: number; dy: number } | undefined
  function dragStart(event: PointerEvent): void {
    if (!chordPos || (event.pointerType === 'mouse' && event.button !== 0)) return
    const top = chordPos.up ? chordPos.y - chordHeight : chordPos.y
    drag = { id: event.pointerId, dx: event.clientX - chordPos.left, dy: event.clientY - top }
    chordZone = scoreZone()
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
    event.preventDefault()
  }
  function dragMove(event: PointerEvent): void {
    if (drag?.id !== event.pointerId || !chordZone) return
    const at = { left: event.clientX - drag.dx, top: event.clientY - drag.dy }
    const kept = clampBox(at, { width: chordWidth, height: chordHeight }, chordZone)
    chordPos = { left: kept.left, y: kept.top, up: false }
  }
  function dragEnd(event: PointerEvent): void {
    if (drag?.id === event.pointerId) drag = undefined
  }
  /** The field the suggestions are for: the last one focused. */
  let chordFocus = $state<{ row: number; field: number }>({ row: 0, field: 0 })
  const focusedField = $derived(chordFields[chordFocus.row]?.[chordFocus.field])
  /** Each field read as a chord symbol: the error, in French, of those that cannot be read. */
  const chordErrors = $derived(
    chordFields.map((row) =>
      row.map((field) => {
        if (field.text.trim() === '') return undefined
        try {
          parseChordSymbol(field.text)
          return undefined
        } catch (error) {
          return error instanceof Error ? error.message : String(error)
        }
      }),
    ),
  )
  const chordsOk = $derived(chordErrors.every((row) => row.every((error) => !error)))
  const chordError = $derived(chordErrors.flat().find(Boolean))
  let actual = $state<number | null>(5)
  let normal = $state<number | null>(4)
  const ratio = $derived<Ratio>({ actual: Number(actual), normal: Number(normal) })
  const ratioOk = $derived(actual !== null && normal !== null && validRatio(ratio))
  let firstField = $state<HTMLInputElement>()
  const rootItems = $derived(radialItems('root', prefs, durations))
  const rootPositions = $derived(ringPositions(rootItems.length))
  const items = $derived(level === 'root' ? [] : radialItems(level, prefs, durations, nudgeValue))
  const positions = $derived(ringPositions(items.length))
  // The bars as they were at the opening: a message that grows or shrinks a bar does not move the ring.
  const bars = untrack(() => ({ ...margins }))
  /**
   * The ring goes with the place where it opened in the page, so that it scrolls with the score, but stays
   * in the zone of the score on the screen (between the bars, off the history): scrolled away from its
   * place, it waits at the edge of the zone, still visible.
   */
  let anchor = $state.raw(untrack(() => ({ x: x + scrollX, y: y + scrollY })))
  let scroll = $state({ x: scrollX, y: scrollY })
  const zone = scoreZone(bars)
  const rootCenter = $derived(clampCenter({ x: anchor.x - scroll.x, y: anchor.y - scroll.y }, zone, rootItems.length))
  const subCenter = $derived.by(() => {
    if (!parent) return rootCenter
    const offset = rootPositions[parent.index]
    return clampCenter({ x: rootCenter.x + offset.x, y: rootCenter.y + offset.y }, zone, items.length)
  })

  /**
   * The arrows: previous and next always there (pale when they lead nowhere, so that the others do not
   * move), up and down only where notes are struck together.
   */
  const arrows = $derived(
    (
      [
        ['previous', 'left', measures ? 'Mesure précédente' : 'Note ou silence précédent'],
        ['next', 'right', measures ? 'Mesure suivante' : 'Note ou silence suivant'],
        ['up', 'up', 'Note du dessus, au même temps'],
        ['down', 'down', 'Note du dessous, au même temps'],
      ] as const
    ).filter(([direction]) => direction === 'previous' || direction === 'next' || moves.up || moves.down),
  )
  const arrowCount = $derived(level === 'root' ? rootItems.length : items.length)
  const arrowCenter = $derived(level === 'root' ? rootCenter : subCenter)

  /** The ring stays still this long after an arrow, so that the next tap falls on the same arrow. */
  const FOLLOW_MS = 600
  const GLIDE_MS = 200
  /** The buttons over the selection, by key: translucent, to show it. */
  let covering = $state.raw<ReadonlySet<string>>(new Set())
  /** The ring is joining the selection: a tap meant for an arrow must not run a command that slides under it. */
  let gliding = $state(false)
  let followTimer: ReturnType<typeof setTimeout> | undefined

  const centerOf = (box: Box) => ({ x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 })

  function findCovering(): void {
    const box = selectionBox()
    const over = [...(menu?.querySelectorAll<HTMLElement>('.ring button:not(.behind)') ?? [])].filter((button) => {
      if (!box) return false
      const center = centerOf(button.getBoundingClientRect())
      const dx = Math.max(box.left - center.x, 0, center.x - box.right)
      const dy = Math.max(box.top - center.y, 0, center.y - box.bottom)
      return Math.hypot(dx, dy) < button.offsetWidth / 2
    })
    covering = new Set(over.map((button) => button.dataset.key!))
  }

  // Looked for again when the ring or the selection moves, and once the score is drawn again after a command.
  $effect(() => {
    void [rootCenter, subCenter, level, moves, gliding]
    const frame = requestAnimationFrame(findCovering)
    const timer = setTimeout(findCovering, 300)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
    }
  })

  /** Selects the neighbour, brings it on the screen, and has the ring join it once the taps stop. */
  async function move(direction: MoveDirection): Promise<void> {
    clearTimeout(followTimer)
    onMove?.(direction)
    await tick()
    let box = selectionBox()
    if (!box || !menu) return
    const inHole = (at: Box) => {
      const center = centerOf(at)
      return (
        Math.hypot(center.x - rootCenter.x, center.y - rootCenter.y) < ringRadius(rootItems.length) - BUTTON_SIZE / 2
      )
    }
    if (!inHole(box)) {
      // The score scrolls under the ring, which stays where it is on the screen.
      const before = { x: scrollX, y: scrollY }
      const sheet = document.querySelector('[data-testid="score"]')
      sheet?.scrollBy(revealDelta({ top: box.left, bottom: box.right }, { top: zone.left, bottom: zone.right }, 40), 0)
      window.scrollBy(0, revealDelta(box, zone, ringRadius(rootItems.length) + BUTTON_SIZE / 2))
      scroll = { x: scrollX, y: scrollY }
      anchor = { x: anchor.x + scroll.x - before.x, y: anchor.y + scroll.y - before.y }
      await tick()
      box = selectionBox() ?? box
      if (!inHole(box)) followTimer = setTimeout(follow, FOLLOW_MS)
    }
  }

  function follow(): void {
    const box = selectionBox()
    if (!box) return
    const center = centerOf(box)
    gliding = true
    anchor = { x: center.x + scrollX, y: center.y + scrollY }
    followTimer = setTimeout(() => (gliding = false), GLIDE_MS + 50)
  }

  /** A finger or a pen held this long on a button shows its name, without its action (no hover on a touch screen). */
  const LONG_PRESS_MS = 500
  /** The name stays this long after the finger is lifted. */
  const TIP_MS = 2000
  /** A finger that moves further than this is not a long press. */
  const PRESS_SLOP = 10
  /** The name shown by a long press: above the button, or below it near the top bar; `left` keeps it on the screen. */
  let tip = $state<{ text: string; x: number; y: number; below: boolean; left?: number }>()
  let tipElement = $state<HTMLDivElement>()
  let press: { id: number; x: number; y: number; timer: ReturnType<typeof setTimeout> } | undefined
  let tipTimer: ReturnType<typeof setTimeout> | undefined
  /** The click that ends a long press does not run the button. */
  let longPressed = false

  function pressStart(event: PointerEvent): void {
    longPressed = false
    cancelPress()
    if (event.pointerType === 'mouse') return
    const button = event.currentTarget as HTMLButtonElement
    press = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      timer: setTimeout(() => {
        press = undefined
        longPressed = true
        showTip(button)
      }, LONG_PRESS_MS),
    }
  }

  function pressMove(event: PointerEvent): void {
    if (press?.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > PRESS_SLOP) {
      cancelPress()
    }
  }

  function pressEnd(): void {
    cancelPress()
    if (tip) {
      clearTimeout(tipTimer)
      tipTimer = setTimeout(() => (tip = undefined), TIP_MS)
    }
  }

  function cancelPress(): void {
    if (press) clearTimeout(press.timer)
    press = undefined
  }

  function showTip(button: HTMLButtonElement): void {
    clearTimeout(tipTimer)
    const box = button.getBoundingClientRect()
    const below = box.top - 48 < bars.top
    tip = {
      text: button.title,
      x: box.left + box.width / 2,
      y: below ? box.bottom + 8 : box.top - 8,
      below,
    }
  }

  // Kept on the screen: measured once shown, then moved sideways if it overflows.
  $effect(() => {
    if (!tip || tip.left !== undefined || !tipElement) return
    const width = tipElement.offsetWidth
    const left = Math.min(Math.max(tip.x - width / 2, 8), innerWidth - 8 - width)
    tip = { ...tip, left }
  })

  /** Runs a button's click, unless it ends a long press that showed its name. */
  function unlessLongPress(run: () => void): () => void {
    return () => {
      if (longPressed) {
        longPressed = false
        return
      }
      tip = undefined
      run()
    }
  }

  function pressHandlers(run: () => void) {
    return {
      onpointerdown: pressStart,
      onpointermove: pressMove,
      onpointerup: pressEnd,
      onpointercancel: pressEnd,
      // Android opens a context menu (or selects) on a long press: the name is shown instead.
      oncontextmenu: (event: MouseEvent) => event.preventDefault(),
      onclick: unlessLongPress(run),
    }
  }

  function back(): void {
    level = 'root'
    form = false
  }

  function choose(item: RadialItem, index: number): void {
    if (gliding) return
    clearTimeout(followTimer)
    if (item.form === 'chords') {
      const grid = item.detect
      const style = prefs.chordStyle
      // « Trouver » fills each stretch of the grid with the recommended chord (once while it goes on).
      let previous: string | undefined
      chordUnclear = []
      chordKept = false
      chordFields = (durations?.chords?.rows ?? []).map((row) =>
        row.slots.map((slot) => {
          const found = grid ? slot.found?.[grid]?.[style] : undefined
          // The chords already written stay: the proposals go where there is none.
          let text = slot.text
          if (grid) {
            if (text) chordKept = true
            else text = found?.[0] && found[0] !== previous ? found[0] : ''
            if (found) previous = found[0]
            if (found && found.length === 0)
              chordUnclear.push(`m. ${row.measure}${slot.beat === '1' ? '' : ` temps ${slot.beat}`}`)
          }
          return { measure: row.measure, beat: slot.beat, text, suggestions: found ?? slot.suggestions[style] }
        }),
      )
      chordDetected = !!grid
      // The first field the engine filled, else the first one.
      const rowIndex = Math.max(
        0,
        chordFields.findIndex((row) => row.some((field) => field.text !== '')),
      )
      chordFocus = {
        row: rowIndex,
        field: Math.max(0, chordFields[rowIndex]?.findIndex((field) => field.text !== '') ?? 0),
      }
      // The form goes beside the selection, not over it, once its size is known.
      chordAnchor = selectionBox()
      chordZone = scoreZone()
      chordSide = undefined
      chordPos = undefined
      form = 'chords'
    } else if (item.form) {
      actual = prefs.ratio?.actual ?? 5
      normal = prefs.ratio?.normal ?? 4
      form = 'tuplet'
    } else if (item.open) {
      parent = { index, glyph: item.glyph, title: item.title }
      if (item.open === 'nudge') nudgeValue = initialNudgeValue(durations)
      level = item.open
    } else if (item.cycle) nudgeValue = item.cycle
    else if (item.toggle) onPrefs(item.toggle)
    else if (item.action && !busy) {
      if (item.action.kind === 'insert') onPrefs({ ...prefs, value: item.action.value })
      onAction(item.action)
      // Erasing ends the work on the selection; a pitch, a duration or an insertion goes on from there.
      // After a copy or a cut, the next tap chooses where to paste; after a paste, the result is seen whole.
      if (['delete', 'copy', 'cut', 'paste'].includes(item.action.kind)) onClose()
    }
  }

  /** The other ratio: written as a tuplet, and offered in the ring next time. */
  function submitRatio(event: SubmitEvent): void {
    event.preventDefault()
    if (!ratioOk || busy) return
    const { actual, normal } = ratio
    if (!TUPLET_PRESETS.some((preset) => preset.actual === actual && preset.normal === normal)) {
      onPrefs({ ...prefs, ratio: { actual, normal } })
    }
    onAction({ kind: 'tuplet', actual, normal, mode: prefs.modes.tuplet })
    form = false
  }

  /** The symbols of the form replace those of the measures: an empty field has none. */
  function chordsAction(): ChordAction {
    const chords = chordFields
      .flat()
      .filter((field) => field.text.trim() !== '')
      .map((field) => ({ measure: field.measure, beat: Number(field.beat), symbol: field.text.trim() }))
    return { kind: 'chords-set', chords, ...(prefs.chordRespell ? { respell: true } : {}) }
  }

  function submitChords(event: SubmitEvent): void {
    event.preventDefault()
    if (!chordsOk || busy) return
    const action = chordsAction()
    clearTimeout(previewTimer)
    previewKey = ''
    onPreview?.(undefined)
    onAction(action)
    form = false
  }

  /** The preview on the score: shown at once when checked, then following the fields as they are typed. */
  let previewTimer: ReturnType<typeof setTimeout> | undefined
  let previewKey = ''
  /** How long typing waits before the preview follows it: each preview renders the score again. */
  const PREVIEW_DELAY_MS = 300
  $effect(() => {
    const on = form === 'chords' && !!prefs.chordRespell && !busy
    // A field being typed that cannot be read yet: the last preview stays.
    if (on && !chordsOk) return
    const action = on ? chordsAction() : undefined
    const key = action ? JSON.stringify(action) : ''
    clearTimeout(previewTimer)
    if (key === previewKey) return
    const run = () => {
      previewKey = key
      onPreview?.(action)
    }
    if (action && previewKey) previewTimer = setTimeout(run, PREVIEW_DELAY_MS)
    else run()
  })
  // The preview ends with the menu.
  $effect(() => () => {
    clearTimeout(previewTimer)
    if (previewKey) onPreview?.(undefined)
  })

  $effect(() => {
    // The chord form is hidden until it knows its side: nothing can take the focus before.
    if (form && firstField && (form !== 'chords' || chordSide)) {
      // The chord form starts on the field of the first chord proposed.
      const { row, field } = untrack(() => chordFocus)
      const start =
        (form === 'chords' && menu?.querySelector<HTMLInputElement>(`input[data-field="${row}-${field}"]`)) ||
        firstField
      // Once the form is shown (it was hidden while it measured itself).
      void tick().then(() => {
        start.focus()
        start.select()
      })
    }
  })

  // A press outside the buttons (the hole and the gaps between them included) closes the ring.
  $effect(() => {
    let held: { event: PointerEvent; x: number; y: number; scroll: { x: number; y: number }; moved: boolean }[] = []
    const outside = (event: PointerEvent) => {
      if (!menu || menu.contains(event.target as Node)) return
      onOutside(event, 'press')
      if (event.pointerType === 'touch') {
        held.push({ event, x: event.clientX, y: event.clientY, scroll: { x: scrollX, y: scrollY }, moved: false })
      } else onOutside(event, 'release')
    }
    const moving = (event: PointerEvent) => {
      for (const press of held) {
        if (
          press.event.pointerId === event.pointerId &&
          Math.hypot(event.clientX - press.x, event.clientY - press.y) > PRESS_SLOP
        )
          press.moved = true
      }
    }
    const lifted = (event: PointerEvent) => {
      const press = held.find((candidate) => candidate.event.pointerId === event.pointerId)
      held = held.filter((candidate) => candidate !== press)
      // A tap closes the menu; a finger that scrolled the score leaves it open.
      if (press && !press.moved && press.scroll.x === scrollX && press.scroll.y === scrollY && held.length === 0)
        onOutside(press.event, 'release')
    }
    // The browser took the finger to scroll or zoom: the menu stays.
    const cancelled = (event: PointerEvent) => {
      held = held.filter((candidate) => candidate.event.pointerId !== event.pointerId)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    const scrolled = () => (scroll = { x: scrollX, y: scrollY })
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('pointermove', moving, true)
    window.addEventListener('pointerup', lifted, true)
    window.addEventListener('pointercancel', cancelled, true)
    window.addEventListener('keydown', escape)
    window.addEventListener('scroll', scrolled, { passive: true })
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('pointermove', moving, true)
      window.removeEventListener('pointerup', lifted, true)
      window.removeEventListener('pointercancel', cancelled, true)
      window.removeEventListener('keydown', escape)
      window.removeEventListener('scroll', scrolled)
      cancelPress()
      clearTimeout(tipTimer)
      clearTimeout(followTimer)
    }
  })
</script>

{#snippet ring(list: RadialItem[], places: { x: number; y: number }[], behind: boolean)}
  {#each list as item, index (item.key)}
    <button
      type="button"
      role="menuitem"
      class:open={!!item.open}
      class:toggle={item.toggle || item.cycle}
      class:current={item.current}
      class:danger={item.action?.kind === 'delete'}
      class:behind
      class:covering={!behind && covering.has(item.key)}
      disabled={!behind && !!item.action && busy}
      aria-label={behind ? `${item.title} (toucher pour fermer le sous-menu)` : item.title}
      title={behind ? `${item.title} (toucher : fermer le sous-menu)` : item.title}
      data-key={item.key}
      style:transform="translate({places[index].x}px, {places[index].y}px)"
      {...pressHandlers(() => (behind ? back() : choose(item, index)))}
    >
      {@html glyph(item.glyph)}
    </button>
  {/each}
{/snippet}

<div
  class="radial-menu"
  role="menu"
  aria-label="Commandes de la sélection"
  data-testid="radial-menu"
  data-level={level}
  bind:this={menu}
  style:--size="{BUTTON_SIZE}px"
>
  <!-- The root ring stays, faded, behind a sub-menu: it shows where one is; a tap on it closes the sub-menu. -->
  <div class="ring" class:gliding style:left="{rootCenter.x}px" style:top="{rootCenter.y}px">
    {@render ring(rootItems, rootPositions, level !== 'root')}
  </div>
  {#if level !== 'root' && parent && form === 'chords'}
    <!-- Wider than a ring: it floats on the screen, inside the zone of the score, and moves by its title. -->
    <form
      class="ratio chords"
      class:up={chordPos?.up}
      style:visibility={chordPos ? undefined : 'hidden'}
      style:left="{chordPos?.left ?? 0}px"
      style:top="{chordPos?.y ?? 0}px"
      style:width={chordZone ? `${Math.min(26 * 16, chordZone.right - chordZone.left)}px` : undefined}
      style:max-height={chordZone ? `${chordZone.bottom - chordZone.top}px` : undefined}
      bind:offsetHeight={chordHeight}
      bind:offsetWidth={chordWidth}
      data-side={chordSide}
      data-testid="chords-form"
      onsubmit={submitChords}
    >
      <p
        class="title drag"
        title="Glisser pour déplacer la fiche"
        data-testid="chords-form-handle"
        onpointerdown={dragStart}
        onpointermove={dragMove}
        onpointerup={dragEnd}
        onpointercancel={dragEnd}
      >
        <span class="grip" aria-hidden="true">⠿</span>Accords au-dessus de {durations?.chords?.staff ?? 'la portée'}
      </p>
      <div class="rows">
        {#each chordFields as row, r (row[0]?.measure ?? r)}
          <div class="row">
            <span class="measure">m. {row[0]?.measure}</span>
            {#each row as field, f (field.beat)}
              <input
                bind:this={
                  () => (r === 0 && f === 0 ? firstField : undefined),
                  (element) => {
                    if (r === 0 && f === 0) firstField = element
                  }
                }
                bind:value={field.text}
                data-field="{r}-{f}"
                class:invalid={!!chordErrors[r]?.[f]}
                type="text"
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                placeholder="temps {field.beat}"
                aria-label="Mesure {field.measure}, temps {field.beat}"
                title={chordErrors[r]?.[f] ?? `Mesure ${field.measure}, temps ${field.beat}`}
                onfocus={() => (chordFocus = { row: r, field: f })}
              />
            {/each}
          </div>
        {/each}
      </div>
      {#if focusedField && focusedField.suggestions.length > 0}
        <!-- The chords the notes of the focused beat make: a tap writes one in its field. -->
        <div class="suggestions" data-testid="chord-suggestions">
          <span class="label">m. {focusedField.measure}, temps {focusedField.beat} :</span>
          {#each focusedField.suggestions as suggestion, i (suggestion)}
            <button
              type="button"
              class="plain chip"
              class:recommended={i === 0}
              aria-pressed={focusedField.text.trim() === suggestion}
              title="Écrire {suggestion} à la mesure {focusedField.measure}, temps {focusedField.beat}{i === 0
                ? ' (recommandé)'
                : ''}"
              onclick={() => (focusedField.text = suggestion)}
            >
              {#if i === 0}<span class="star" aria-hidden="true">★</span>{/if}{suggestion}
            </button>
          {/each}
        </div>
      {/if}
      <label class="respell">
        <input
          type="checkbox"
          checked={!!prefs.chordRespell}
          onchange={(event) => onPrefs({ ...prefs, chordRespell: event.currentTarget.checked })}
        />
        Réécrire les notes selon les accords (enharmonie : fa♯ plutôt que sol♭ sous D7)
      </label>
      <p class="hint">
        {chordError ??
          (chordDetected
            ? `Accords proposés, ★ recommandé : touchez une case pour voir les autres lectures, puis OK.${
                chordKept ? ' Les accords déjà écrits restent : touchez ★ pour le recommandé.' : ''
              }${chordUnclear.length > 0 ? ` Pas d’accord clair : ${chordUnclear.join(', ')}.` : ''}`
            : 'Un accord par temps, ou rien : A7, C-, Cm, B♭^7, F♯h7, Co7, G7alt, C69, A7/E, sib7…')}
      </p>
      <div class="actions">
        <button type="button" class="plain" title="Fermer sans rien écrire" onclick={() => (form = false)}>
          Annuler
        </button>
        <button type="submit" class="plain ok" disabled={!chordsOk || busy}>OK</button>
      </div>
    </form>
  {:else if level !== 'root' && parent && form}
    <form
      class="ratio"
      style:left="{subCenter.x}px"
      style:top="{subCenter.y}px"
      data-testid="tuplet-form"
      onsubmit={submitRatio}
    >
      <div class="fields">
        <input
          bind:this={firstField}
          bind:value={actual}
          type="number"
          inputmode="numeric"
          min="2"
          max="64"
          aria-label="Nombre de notes du n-olet"
        />
        <span>pour</span>
        <input
          bind:value={normal}
          type="number"
          inputmode="numeric"
          min="1"
          max="64"
          aria-label="Dans le temps de combien de notes"
        />
      </div>
      <p class="hint">
        {ratioOk
          ? `${ratio.actual} notes dans le temps de ${ratio.normal}`
          : 'Deux nombres entiers différents, de 2 à 64 notes'}
      </p>
      <div class="actions">
        <button type="button" class="plain" onclick={() => (form = false)}>Annuler</button>
        <button type="submit" class="plain ok" disabled={!ratioOk || busy}>OK</button>
      </div>
    </form>
  {:else if level !== 'root' && parent}
    <div class="ring" class:gliding style:left="{subCenter.x}px" style:top="{subCenter.y}px">
      {@render ring(items, positions, false)}
      <!-- The center of a sub-menu: the button that opened it, which leads back. -->
      <button
        type="button"
        role="menuitem"
        class="back"
        class:covering={covering.has('back')}
        aria-label="Retour"
        title="Retour ({parent.title})"
        data-key="back"
        {...pressHandlers(back)}
      >
        {@html glyph(parent.glyph)}
      </button>
    </div>
  {/if}
  {#if onMove && !(level !== 'root' && form)}
    <!-- Around the open ring: the selection moves on without closing the menu. -->
    <div
      class="ring arrows"
      class:gliding
      style:left="{arrowCenter.x}px"
      style:top="{arrowCenter.y}px"
      style:--size="{MOVE_SIZE}px"
    >
      {#each arrows as [direction, symbol, title] (direction)}
        {@const place = movePosition(direction, arrowCount)}
        <button
          type="button"
          role="menuitem"
          class:covering={covering.has(`move-${direction}`)}
          disabled={!moves[direction]}
          aria-label={title}
          {title}
          data-key="move-{direction}"
          style:transform="translate({place.x}px, {place.y}px)"
          {...pressHandlers(() => void move(direction))}
        >
          {@html glyph(symbol)}
        </button>
      {/each}
    </div>
  {/if}
  {#if tip}
    <div
      class="tip"
      class:below={tip.below}
      role="tooltip"
      data-testid="radial-tip"
      bind:this={tipElement}
      style:left="{tip.left ?? tip.x}px"
      style:top="{tip.y}px"
      style:visibility={tip.left === undefined ? 'hidden' : undefined}
    >
      {tip.text}
    </div>
  {/if}
</div>

<style>
  .radial-menu {
    display: contents;
  }

  .ring {
    position: fixed;
    z-index: 20;
    width: 0;
    height: 0;
    /* A tap in the hole or between the buttons reaches the score. */
    pointer-events: none;
  }

  /* Dark buttons, a little transparent: they stand out on the white score, which shows through. */
  .ring button {
    position: absolute;
    left: calc(var(--size) / -2);
    top: calc(var(--size) / -2);
    width: var(--size);
    height: var(--size);
    border-radius: 50%;
    border: 2px solid transparent;
    background: rgb(38 38 42 / 0.84);
    color: #fff;
    box-shadow: 0 2px 10px rgb(0 0 0 / 0.35);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    cursor: pointer;
    pointer-events: auto;
    touch-action: manipulation;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    animation: appear 0.12s ease-out;
  }

  /* The selection is under this button: it shows through. */
  .ring button.covering:not(:hover, :focus-visible) {
    opacity: 0.5;
  }

  .ring.gliding {
    transition:
      left 0.2s ease-out,
      top 0.2s ease-out;
  }

  /* The arrows: outlined, to tell them from the commands. */
  .arrows button {
    background: rgb(74 74 82 / 0.84);
    border-color: rgb(255 255 255 / 0.55);
  }

  .ring button :global(svg) {
    display: block;
  }

  .ring button:hover:not(:disabled),
  .ring button:focus-visible {
    background: rgb(58 58 64 / 0.9);
    outline: none;
  }

  .ring button:active:not(:disabled) {
    background: var(--accent);
  }

  /* Sub-menus and back: a lighter grey. */
  button.open {
    background: rgb(74 74 82 / 0.84);
  }

  button.open:hover:not(:disabled) {
    background: rgb(90 90 99 / 0.9);
  }

  /* The center of a sub-menu: its parent, lit, to go back. */
  button.back {
    background: rgb(74 74 82 / 0.9);
    border-color: var(--accent);
  }

  /* The root ring behind a sub-menu: pale and blurred, still there to show the way. */
  button.behind {
    opacity: 0.32;
    filter: blur(1.2px);
    box-shadow: none;
    transition:
      opacity 0.12s,
      filter 0.12s;
  }

  button.behind:hover {
    opacity: 0.6;
    filter: none;
  }

  button.toggle {
    border: 2px dashed #8fb3ff;
    color: #cfe0ff;
  }

  button.current {
    border-color: #8fb3ff;
  }

  button.danger {
    color: #ff9a8a;
  }

  .ring button:disabled:not(.behind) {
    opacity: 0.5;
    cursor: default;
  }

  /* The name of a button, shown by a long press: above it, or below it near the top bar. */
  .tip {
    position: fixed;
    z-index: 22;
    max-width: min(18em, calc(100vw - 16px));
    transform: translateY(-100%);
    padding: 6px 10px;
    border-radius: 8px;
    background: rgb(20 20 24 / 0.94);
    color: #fff;
    font-size: 0.85rem;
    line-height: 1.3;
    box-shadow: 0 2px 8px rgb(0 0 0 / 0.4);
    pointer-events: none;
    user-select: none;
    -webkit-user-select: none;
  }

  .tip.below {
    transform: none;
  }

  /* The other tuplet ratio: a small dark card where the ring was. */
  .ratio {
    position: fixed;
    z-index: 21;
    transform: translate(-50%, -50%);
    background: rgb(38 38 42 / 0.94);
    color: #fff;
    border-radius: 14px;
    box-shadow: 0 2px 12px rgb(0 0 0 / 0.4);
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    align-items: center;
    animation: appear 0.12s ease-out;
  }

  .fields {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 1rem;
  }

  .fields input {
    width: 3.4em;
    font-size: 1.25rem;
    text-align: center;
    padding: 6px 4px;
    border-radius: 8px;
    border: 1px solid #8fb3ff;
    background: rgb(255 255 255 / 0.95);
    color: #111;
  }

  /* The chord symbols, a row per measure and a field per beat. */
  /* Beside the selection: it grows away from it. */
  .chords {
    position: fixed;
    transform: none;
    box-sizing: border-box;
    width: min(26em, calc(100vw - 16px));
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  .chords.up {
    transform: translateY(-100%);
  }

  .drag {
    align-self: stretch;
    text-align: center;
    cursor: move;
    touch-action: none;
    user-select: none;
  }

  .grip {
    margin-right: 6px;
    opacity: 0.6;
  }

  .title {
    margin: 0;
    font-size: 0.9rem;
    font-weight: 600;
  }

  .rows {
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-height: min(50vh, 22em);
    overflow-y: auto;
    width: 100%;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .measure {
    min-width: 2.6em;
    font-size: 0.8rem;
    color: #cfd6e4;
  }

  .row input {
    flex: 1 1 0;
    width: 0;
    min-width: 0;
    font-size: 1rem;
    padding: 6px 4px;
    text-align: center;
    border-radius: 8px;
    border: 1px solid #8fb3ff;
    background: rgb(255 255 255 / 0.95);
    color: #111;
  }

  .row input::placeholder {
    color: #9aa3b5;
    font-size: 0.8rem;
  }

  .chords .hint {
    max-width: 22em;
  }

  /* The chords the notes suggest for the focused field. */
  .suggestions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 4px;
  }

  .suggestions .label {
    font-size: 0.8rem;
    color: #cfd6e4;
  }

  .chip {
    padding: 4px 10px;
    border-radius: 14px;
    font-size: 0.95rem;
  }

  .chip .star {
    margin-right: 3px;
    color: #ffd166;
  }

  .respell {
    display: flex;
    gap: 6px;
    align-items: flex-start;
    font-size: 0.8rem;
    color: #e6ebf5;
    max-width: 22em;
  }

  .chip[aria-pressed='true'] {
    outline: 2px solid #8fb3ff;
  }

  .row input.invalid {
    border: 2px solid #ff7a66;
  }

  .hint {
    margin: 0;
    font-size: 0.8rem;
    color: #cfd6e4;
    max-width: 14em;
    text-align: center;
  }

  .actions {
    display: flex;
    gap: 8px;
  }

  .plain {
    min-width: 5em;
    min-height: 40px;
    border-radius: 20px;
    border: 1px solid #8fb3ff;
    background: transparent;
    color: #fff;
    font-size: 0.95rem;
    cursor: pointer;
  }

  .plain.ok {
    background: var(--accent);
    border-color: var(--accent);
  }

  .plain:disabled {
    opacity: 0.45;
    cursor: default;
  }

  @keyframes appear {
    from {
      opacity: 0;
      scale: 0.6;
    }
  }
</style>
