<script lang="ts">
  import { flushSync, tick } from 'svelte'
  import { isWiderThan, renderMusicXml } from '../render/verovio'
  import type { UISelection } from '../session/session'
  import {
    MARKER_RADIUS,
    pickByStroke,
    STROKE_START_DISTANCE,
    strokePath,
    TOUCH_MARKER_RADIUS,
    type Point,
  } from './strokes'
  import { type ColorMode, loadColorMode, nextColorMode, saveColorMode, type VoiceIds } from './voiceColors'
  import { canStep, clampZoom, effectiveZoom, loadZoom, saveZoom, scaleFor, stepZoom } from './zoom'

  interface Props {
    musicXml: string
    selection?: UISelection
    /** Elements written or modified by the last command. */
    highlightIds?: string[]
    /** The highlights are a preview (the chord form's respelling): shown whatever the colors chosen. */
    previewing?: boolean
    /** Hidden rests: drawn pale, as MuseScore shows invisible elements. */
    hiddenIds?: string[]
    /** Note heads and rests of voices 2 to 4, by voice: drawn in their voice's color when asked. */
    voiceIds?: VoiceIds
    /** Id of each measure of the first staff, in order: Verovio keeps it on the measure group. */
    measureIds: string[]
    /** Staff ids from top to bottom, matching the order of the staff groups in each measure. */
    staffIds: string[]
    /**
     * The selection made by drawing over these notes and rests (marker, lasso), added to `previous`
     * when given; by default, the notes themselves.
     */
    fromStroke?: (ids: string[], previous: UISelection | undefined) => UISelection | undefined
    /**
     * The radial menu, on the selection, at this point (client coordinates): a tap or a click on the
     * selection (the first one only selects), a right click or a long press (which select first).
     */
    onMenu?: (point: { x: number; y: number }) => void
    /** Opens or closes the handwriting strip, and whether it is open. */
    onWrite?: () => void
    writing?: boolean
  }

  let {
    musicXml,
    selection = $bindable(),
    highlightIds = [],
    previewing = false,
    hiddenIds = [],
    voiceIds = {},
    measureIds,
    staffIds,
    fromStroke = (ids, previous) => ({
      kind: 'notes',
      ids: [...new Set([...(previous?.kind === 'notes' ? previous.ids : []), ...ids])],
    }),
    onMenu,
    onWrite,
    writing = false,
  }: Props = $props()

  let container: HTMLDivElement
  let pagesElement = $state<HTMLDivElement>()
  let width = $state(0)
  let pages = $state<string[]>([])
  let error = $state<string | undefined>()
  /** Scale of the pages on screen (the zoom's scale once Verovio has rendered it): for tests. */
  let renderedScale = $state(0)

  // Zoom of the score only (the page keeps its size): a factor of the device's default scale, kept
  // in this browser. Each change renders the score again with Verovio, which reflows the measures.
  let zoom = $state(loadZoom())
  const scale = $derived(scaleFor(width, zoom))
  const zoomPercent = $derived(Math.round(effectiveZoom(width, zoom) * 100))
  /** Zoomed in past the narrowest page: the score scrolls sideways. */
  const wide = $derived(width > 0 && isWiderThan(width, scale))
  /** Pinch or Ctrl+wheel in progress: the current pages are scaled by CSS until the new rendering is ready. */
  let preview = $state<{ ratio: number; x: number; y: number; dx: number; dy: number } | undefined>()
  /** What stays in place on screen across a zoom: a note, or a staff of a measure, and its position. */
  let anchor: Anchor | undefined
  let generation = 0

  // Re-render when the score, the available width or the zoom changes (debounced while resizing).
  $effect(() => {
    const xml = musicXml
    const available = width
    const currentScale = scale
    if (available <= 0) return
    const timer = setTimeout(() => {
      const current = ++generation
      renderMusicXml(xml, { width: available, scale: currentScale })
        .then(async (result) => {
          if (current !== generation) return
          pages = result
          renderedScale = currentScale
          error = undefined
          preview = undefined
          await tick()
          restoreAnchor()
        })
        .catch((reason: unknown) => {
          if (current !== generation) return
          error = reason instanceof Error ? reason.message : String(reason)
          preview = undefined
        })
    }, 120)
    return () => clearTimeout(timer)
  })

  const byId = (id: string) => container.querySelector(`[id="${CSS.escape(id)}"]`)

  /** Staff group of a measure for a staff index (Verovio writes one group per staff, in order). */
  function staffGroups(measure: Element): Element[] {
    return [...measure.children].filter((child) => child.classList.contains('staff'))
  }

  /** Indexes of the staves of a measure range, top to bottom. */
  function rangeIndexes(range: Extract<UISelection, { kind: 'range' }>): number[] {
    const first = staffIds.indexOf(range.staffId)
    const last = staffIds.indexOf(range.lastStaffId ?? range.staffId)
    if (first < 0 || last < 0) return []
    return Array.from({ length: Math.abs(last - first) + 1 }, (_, index) => Math.min(first, last) + index)
  }

  /** The measure range between two staves (in any order) and two measures. */
  function rangeOf(staffA: string, staffB: string, from: number, to: number): UISelection {
    const [a, b] = [staffIds.indexOf(staffA), staffIds.indexOf(staffB)]
    const top = staffIds[Math.min(a, b)]
    const bottom = staffIds[Math.max(a, b)]
    return {
      kind: 'range',
      staffId: top,
      ...(bottom !== top ? { lastStaffId: bottom } : {}),
      from: Math.min(from, to),
      to: Math.max(from, to),
    }
  }

  const VOICE_CLASSES = ['voice-2', 'voice-3', 'voice-4']

  // Colors of the score (last command in blue, voices, or neither): a display choice, kept in this
  // browser like the zoom.
  let colorMode = $state<ColorMode>(loadColorMode())

  /** Name and tooltip of the button: the current state only. */
  const COLOR_LABELS: Record<ColorMode, string> = {
    changes: 'Couleurs : dernière commande',
    voices: 'Couleurs : voix',
    plain: 'Couleurs : aucune',
  }

  function cycleColors(): void {
    colorMode = nextColorMode(colorMode)
    saveColorMode(colorMode)
  }

  /** What a click, a tap or a stroke can select: Verovio's notes, rests and whole-measure rests. */
  const PICKABLE = 'g.note, g.rest, g.mRest'

  // Selection and last-change highlights, applied after each render.
  $effect(() => {
    void pages
    for (const cls of ['selected', 'selected-range', 'changed', 'hidden-rest', ...VOICE_CLASSES]) {
      container.querySelectorAll(`.${cls}`).forEach((element) => element.classList.remove(cls))
    }
    // Voice classes always, so that the colors button only changes a class of the score.
    for (const [voice, ids] of Object.entries(voiceIds)) {
      for (const id of ids) {
        const element = byId(id)
        if (!element) continue
        element.classList.add(`voice-${voice}`)
        // Stems and dots of a chord, beams and tuplet brackets: a group of the same voice holds them.
        for (const group of ['g.chord', 'g.beam', 'g.tuplet']) element.closest(group)?.classList.add(`voice-${voice}`)
      }
    }
    for (const id of highlightIds) byId(id)?.classList.add('changed')
    for (const id of hiddenIds) byId(id)?.classList.add('hidden-rest')
    if (selection?.kind === 'notes') {
      for (const id of selection.ids) byId(id)?.classList.add('selected')
    } else if (selection?.kind === 'range') {
      const indexes = rangeIndexes(selection)
      for (let number = selection.from; number <= selection.to; number++) {
        const measure = measureIds[number - 1] ? byId(measureIds[number - 1]) : null
        const groups = measure ? staffGroups(measure) : []
        for (const index of indexes) groups[index]?.classList.add('selected-range')
      }
    }
  })

  /** Max distance, in CSS pixels, between a click and a note or rest for it to be picked. */
  const PICK_RADIUS = 12
  /** A finger is less precise than a mouse. */
  const TOUCH_PICK_RADIUS = 24
  /** A note this close to a pinch keeps its place on screen (rather than its whole staff). */
  const ANCHOR_RADIUS = 40
  let pointerType = 'mouse'

  /** The note or rest under the pointer, or the nearest one within PICK_RADIUS (glyphs are small). */
  function pickNote(x: number, y: number, target: EventTarget | null, radius?: number): Element | undefined {
    const direct = target instanceof Element ? target.closest(PICKABLE) : null
    if (direct) return direct
    let best: { element: Element; distance: number } | undefined
    for (const element of container.querySelectorAll(PICKABLE)) {
      const box = element.getBoundingClientRect()
      const dx = Math.max(box.left - x, 0, x - box.right)
      const dy = Math.max(box.top - y, 0, y - box.bottom)
      const distance = Math.hypot(dx, dy)
      const reach = radius ?? (pointerType === 'touch' ? TOUCH_PICK_RADIUS : PICK_RADIUS)
      if (distance <= reach && (!best || distance < best.distance)) best = { element, distance }
    }
    return best?.element
  }

  /** The measure (1-based) and staff under the pointer, from the staff boxes of each measure. */
  function pickMeasure(x: number, y: number): { staffId: string; number: number } | undefined {
    for (const measure of container.querySelectorAll('g.measure')) {
      const number = measureIds.indexOf(measure.id) + 1
      if (number === 0) continue
      const groups = staffGroups(measure)
      for (const [index, group] of groups.entries()) {
        const box = group.getBoundingClientRect()
        const margin = Math.max(8, box.height * 0.4)
        if (x >= box.left && x <= box.right && y >= box.top - margin && y <= box.bottom + margin && staffIds[index]) {
          return { staffId: staffIds[index], number }
        }
      }
    }
    return undefined
  }

  interface Anchor {
    /** A note or rest id, or a measure id with the staff's rank in it. */
    id: string
    staffIndex?: number
    /** Screen point that keeps showing the same place of the element: (fx, fy) of its box. */
    x: number
    y: number
    fx: number
    fy: number
  }

  function anchorElement(anchor: Pick<Anchor, 'id' | 'staffIndex'>): Element | undefined {
    const element = byId(anchor.id) ?? undefined
    return element && anchor.staffIndex !== undefined ? staffGroups(element)[anchor.staffIndex] : element
  }

  function onScreen(box: DOMRect): boolean {
    return box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth
  }

  /**
   * The element to keep in place across a zoom: the selection when it is on screen (so that it stays
   * visible), otherwise the staff of the measure at the given point (pinch, wheel) or in the middle of
   * the visible part of the score (buttons). With pointFirst (a pinch), what is under the fingers wins.
   */
  function findAnchor(point?: { x: number; y: number }, pointFirst = false): Anchor | undefined {
    const at = (target: Pick<Anchor, 'id' | 'staffIndex'>, x?: number, y?: number): Anchor | undefined => {
      const box = anchorElement(target)?.getBoundingClientRect()
      if (!box || box.width === 0 || box.height === 0) return undefined
      x ??= box.left + box.width / 2
      y ??= box.top + box.height / 2
      // A point beside the element (a pinch in the blank below a zoomed-out score) keeps its nearest edge.
      const fx = Math.min(1, Math.max(0, (x - box.left) / box.width))
      const fy = Math.min(1, Math.max(0, (y - box.top) / box.height))
      return { ...target, x: box.left + fx * box.width, y: box.top + fy * box.height, fx, fy }
    }
    if (!pointFirst && selection?.kind === 'notes') {
      const id = selection.ids.find((id) => {
        const box = byId(id)?.getBoundingClientRect()
        return box && onScreen(box)
      })
      if (id) return at({ id })
    } else if (!pointFirst && selection?.kind === 'range') {
      const staffIndex = staffIds.indexOf(selection.staffId)
      for (let number = selection.from; number <= selection.to && staffIndex >= 0; number++) {
        const box = anchorElement({ id: measureIds[number - 1] ?? '', staffIndex })?.getBoundingClientRect()
        if (box && onScreen(box)) return at({ id: measureIds[number - 1], staffIndex })
      }
    }
    if (!point) {
      const box = container.getBoundingClientRect()
      const top = Math.max(box.top, 0)
      const bottom = Math.min(box.bottom, innerHeight)
      if (bottom <= top) return undefined
      point = { x: box.left + box.width / 2, y: (top + bottom) / 2 }
    }
    // A note or rest close to the point: the most precise anchor.
    const note = pickNote(point.x, point.y, null, ANCHOR_RADIUS)
    if (note?.id) return at({ id: note.id }, point.x, point.y)
    // Otherwise the staff nearest to the point, among the measures of the system under it.
    let best: { anchor: Pick<Anchor, 'id' | 'staffIndex'>; distance: number } | undefined
    for (const measure of container.querySelectorAll('g.measure')) {
      if (!measureIds.includes(measure.id)) continue
      for (const [staffIndex, group] of staffGroups(measure).entries()) {
        const box = group.getBoundingClientRect()
        const dx = Math.max(box.left - point.x, 0, point.x - box.right)
        const dy = Math.max(box.top - point.y, 0, point.y - box.bottom)
        const distance = Math.hypot(dx, dy)
        if (!best || distance < best.distance) best = { anchor: { id: measure.id, staffIndex }, distance }
      }
    }
    return best && at(best.anchor, point.x, point.y)
  }

  /** After a zoom, scrolls so that the anchor is back where it was on screen. */
  function restoreAnchor(): void {
    const target = anchor
    anchor = undefined
    const box = target && anchorElement(target)?.getBoundingClientRect()
    if (!target || !box) return
    const dx = box.left + target.fx * box.width - target.x
    const dy = box.top + target.fy * box.height - target.y
    if (Math.abs(dx) >= 1) container.scrollBy(dx, 0)
    if (Math.abs(dy) >= 1) window.scrollBy(0, dy)
  }

  /** Applies a new zoom factor: the anchor is taken now, while the score shows what the person sees. */
  function setZoom(next: number, point?: { x: number; y: number }, pointFirst = false): void {
    next = clampZoom(width, next)
    if (scaleFor(width, next) === scale) preview = undefined
    else anchor = findAnchor(point, pointFirst)
    zoom = next
    saveZoom(next)
  }

  /**
   * Shows a pinch or wheel zoom at once: the current pages scaled around the starting point (CSS
   * pixels), then moved by (dx, dy) so that the music stays under the fingers as they move.
   */
  function showPreview(ratio: number, point: { x: number; y: number }, dx = 0, dy = 0): void {
    const box = pagesElement?.getBoundingClientRect()
    if (!box) return
    // The origin is taken on the untransformed pages: undo the transform already shown.
    const x = preview ? preview.x : point.x - box.left
    const y = preview ? preview.y : point.y - box.top
    preview = { ratio, x, y, dx, dy }
  }

  /** Bounds a pinch or wheel ratio so that the zoom stays within the scale limits. */
  function boundRatio(ratio: number): number {
    return clampZoom(width, zoom * ratio) / zoom
  }

  // Pinch with two fingers: the browser does not zoom the page on the score (touch-action: pan-y);
  // the score is shown scaled during the gesture, then rendered again at the new size.
  const touches = new Map<number, { x: number; y: number }>()
  let pinch:
    { distance: number; start: { x: number; y: number }; center: { x: number; y: number }; ratio: number } | undefined
  /** Set from a pinch until every finger is lifted: no tap nor drag selection meanwhile. */
  let pinched = false

  function fingerDistance(): number {
    const [a, b] = [...touches.values()]
    return Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))
  }

  function endPinch(): void {
    if (!pinch) return
    const { ratio, start, center } = pinch
    pinch = undefined
    if (Math.abs(ratio - 1) < 0.02 || scaleFor(width, clampZoom(width, zoom * ratio)) === scale) {
      // No new size (a two-finger pan, or a zoom limit): scroll by what the fingers moved.
      preview = undefined
      if (wide) container.scrollBy(start.x - center.x, 0)
      window.scrollBy(0, start.y - center.y)
    }
    // What is under the fingers now stays under them (the selection does not win over the gesture).
    else setZoom(zoom * ratio, center, true)
  }

  // Ctrl+wheel (a trackpad pinch sends it) zooms the score instead of the page.
  let wheel: { ratio: number; point: { x: number; y: number }; timer?: ReturnType<typeof setTimeout> } | undefined

  function onwheel(event: WheelEvent): void {
    if (!event.ctrlKey) return
    event.preventDefault()
    const delta = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 16 : event.deltaY
    wheel ??= { ratio: 1, point: { x: event.clientX, y: event.clientY } }
    wheel.ratio = boundRatio(wheel.ratio * Math.exp(-delta / 400))
    showPreview(wheel.ratio, wheel.point)
    clearTimeout(wheel.timer)
    wheel.timer = setTimeout(() => {
      if (!wheel) return
      const { ratio, point } = wheel
      wheel = undefined
      setZoom(zoom * ratio, point)
    }, 250)
  }

  // Non-passive listeners: they cancel the browser's own scrolling and zooming during a pinch on the
  // score (a scroll would cancel the pointers) or a stroke, and the page zoom on Ctrl+wheel.
  $effect(() => {
    const element = container
    const stopMultiTouch = (event: TouchEvent) => {
      if ((event.touches.length > 1 || stroke) && event.cancelable) event.preventDefault()
    }
    // Safari's own pinch events.
    const stopGesture = (event: Event) => event.preventDefault()
    element.addEventListener('touchmove', stopMultiTouch, { passive: false })
    element.addEventListener('wheel', onwheel, { passive: false })
    element.addEventListener('gesturestart', stopGesture)
    element.addEventListener('gesturechange', stopGesture)
    return () => {
      element.removeEventListener('touchmove', stopMultiTouch)
      element.removeEventListener('wheel', onwheel)
      element.removeEventListener('gesturestart', stopGesture)
      element.removeEventListener('gesturechange', stopGesture)
    }
  })

  // Dragging across measures selects them (mouse, finger or pen), on one staff or down several. The
  // score keeps vertical scrolling on touch screens (touch-action), so a finger drag is mostly horizontal.
  let drag: { staffId: string; from: number; moved: boolean } | undefined

  // Drawing to select (marker, lasso): a pen always draws, while a finger keeps scrolling and zooming;
  // a finger draws in marker mode (two fingers then scroll and zoom); a mouse draws in marker mode,
  // with Alt, or from a blank part of the score (dragging from a measure still selects measures).
  /** Marker mode, from the button beside the zoom. */
  let markerMode = $state(false)
  /** A pen hovers over the score: the score stops panning under it (touch-action), so that it draws. */
  let penNear = $state(false)
  /** The line shown while drawing (SVG path, screen coordinates). */
  let strokeLine = $state<string>()
  let strokeWidth = $state(MARKER_RADIUS * 2)
  interface Stroke {
    pointerId: number
    pointerType: string
    points: Point[]
    /** Moved far enough to be a stroke: until then, it may be a tap or a click. */
    started: boolean
    /** Adds to the selection: Shift, or a stroke right after the previous one. */
    additive: boolean
  }
  let stroke: Stroke | undefined
  /** When the last stroke ended: a stroke soon after adds to its selection. */
  let lastStrokeEnd = -Infinity
  /** A stroke just ended: the click that follows selects nothing. */
  let stroked = false
  /** A stroke starting this soon after the previous one adds to the selection. */
  const ADD_WINDOW_MS = 1500

  function startsStroke(event: PointerEvent): boolean {
    if (event.pointerType === 'pen') return true
    if (event.pointerType === 'touch') return markerMode
    return (
      markerMode ||
      event.altKey ||
      (!pickNote(event.clientX, event.clientY, event.target) && !pickMeasure(event.clientX, event.clientY))
    )
  }

  function cancelStroke(): void {
    stroke = undefined
    strokeLine = undefined
  }

  /** Selects what the stroke went over, or nothing if it was a tap (the click then selects). */
  function finishStroke(): void {
    const done = stroke
    cancelStroke()
    if (!done?.started) return
    stroked = true
    setTimeout(() => (stroked = false))
    lastStrokeEnd = performance.now()
    // A note by its head (its stem may reach the next staff), a rest by its whole glyph.
    const targets = [...container.querySelectorAll(PICKABLE)]
      .filter((element) => element.id)
      .map((element) => ({
        id: element.id,
        box: (element.querySelector('.notehead') ?? element).getBoundingClientRect(),
      }))
    const radius = done.pointerType === 'touch' ? TOUCH_MARKER_RADIUS : MARKER_RADIUS
    const { ids } = pickByStroke(done.points, targets, radius)
    if (ids.length === 0) return
    const next = fromStroke(ids, done.additive ? selection : undefined)
    if (!next) return
    selection = next
  }

  function onpointerover(event: PointerEvent): void {
    if (event.pointerType !== 'pen' || penNear) return
    // At once, before the pen touches the screen: the browser reads touch-action when it does.
    penNear = true
    flushSync()
  }

  function onpointerleave(event: PointerEvent): void {
    if (event.pointerType === 'pen' && !stroke) penNear = false
  }

  /** The press that closed the radial menu (set by the app before this component sees it). */
  let closingPress: PointerEvent | undefined
  /** Its click only closes the menu: it clears the selection, or keeps it when it is on it, and selects nothing. */
  let closing = false

  /** The press `event`, outside the radial menu, closed it: its tap or click must not select. */
  export function closeMenuWith(event: PointerEvent): void {
    closingPress = event
  }

  function onpointerdown(event: PointerEvent): void {
    pointerType = event.pointerType
    closing = event === closingPress
    closingPress = undefined
    if (event.pointerType === 'touch') {
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (touches.size === 2) {
        // A second finger: a pinch (or a two-finger scroll), not a selection.
        drag = undefined
        cancelStroke()
        pinched = true
        const [a, b] = [...touches.values()]
        const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
        preview = undefined
        pinch = { distance: fingerDistance(), start: center, center, ratio: 1 }
      }
      if (touches.size > 1) return
    }
    if (event.button !== 0 || closing) return
    if (startsStroke(event)) {
      drag = undefined
      stroke = {
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        points: [{ x: event.clientX, y: event.clientY }],
        started: false,
        additive: event.shiftKey || performance.now() - lastStrokeEnd < ADD_WINDOW_MS,
      }
      return
    }
    if (pickNote(event.clientX, event.clientY, event.target)) return
    const hit = pickMeasure(event.clientX, event.clientY)
    drag = hit ? { staffId: hit.staffId, from: hit.number, moved: false } : undefined
  }

  function onpointermove(event: PointerEvent): void {
    if (touches.has(event.pointerId)) touches.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (pinch && touches.size >= 2) {
      const [a, b] = [...touches.values()]
      pinch.center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      pinch.ratio = boundRatio(fingerDistance() / pinch.distance)
      showPreview(pinch.ratio, pinch.start, pinch.center.x - pinch.start.x, pinch.center.y - pinch.start.y)
      return
    }
    if (stroke && event.pointerId === stroke.pointerId) {
      const coalesced = event.getCoalescedEvents?.() ?? []
      const points = (coalesced.length > 0 ? coalesced : [event]).map((e) => ({ x: e.clientX, y: e.clientY }))
      if (!stroke.started) {
        const [first] = stroke.points
        const last = points[points.length - 1]
        if (Math.hypot(last.x - first.x, last.y - first.y) < STROKE_START_DISTANCE) return
        stroke.started = true
        strokeWidth = 2 * (stroke.pointerType === 'touch' ? TOUCH_MARKER_RADIUS : MARKER_RADIUS)
        try {
          container.setPointerCapture(event.pointerId)
        } catch {
          // The pointer is already gone.
        }
      }
      stroke.points.push(...points)
      strokeLine = strokePath(stroke.points)
      return
    }
    if (!drag) return
    const hit = pickMeasure(event.clientX, event.clientY)
    if (!hit || (hit.number === drag.from && hit.staffId === drag.staffId && !drag.moved)) return
    drag.moved = true
    selection = rangeOf(drag.staffId, hit.staffId, drag.from, hit.number)
  }

  function onpointerup(event: PointerEvent): void {
    touches.delete(event.pointerId)
    if (pinch && touches.size < 2) endPinch()
    if (pinched) {
      // The click that may follow the last finger of a pinch selects nothing.
      if (touches.size === 0) setTimeout(() => (pinched = false))
      return
    }
    if (stroke && event.pointerId === stroke.pointerId) {
      finishStroke()
      if (event.pointerType === 'pen' && !container.matches(':hover')) penNear = false
      return
    }
    // The click that follows a drag must not replace the dragged range.
    if (drag?.moved) setTimeout(() => (drag = undefined))
    else drag = undefined
  }

  function onpointercancel(event: PointerEvent): void {
    touches.delete(event.pointerId)
    if (pinch && touches.size < 2) endPinch()
    if (touches.size === 0) pinched = false
    if (stroke?.pointerId === event.pointerId) cancelStroke()
    drag = undefined
    closing = false
  }

  /** Shift+click: the browser would also select the text of the score (staff names). */
  function onmousedown(event: MouseEvent): void {
    if (event.shiftKey) event.preventDefault()
  }

  function onclick(event: MouseEvent): void {
    if (drag?.moved || pinched || stroked) return
    const note = pickNote(event.clientX, event.clientY, event.target)
    const hit = pickMeasure(event.clientX, event.clientY)
    const onSelection = inSelection(note?.id, hit)
    if (closing) {
      closing = false
      if (!onSelection) selection = undefined
      return
    }
    // A second tap or click on the selection opens its menu; the first one only selects.
    if (onSelection && !event.shiftKey && onMenu) {
      onMenu({ x: event.clientX, y: event.clientY })
      return
    }
    if (note?.id) {
      const ids = event.shiftKey && selection?.kind === 'notes' ? [...new Set([...selection.ids, note.id])] : [note.id]
      selection = { kind: 'notes', ids }
      return
    }
    if (!hit) {
      selection = undefined
      return
    }
    if (event.shiftKey && selection?.kind === 'range') {
      // Shift+click extends the range: further measures, and down or up to the clicked staff.
      const indexes = [...rangeIndexes(selection), staffIds.indexOf(hit.staffId)]
      selection = rangeOf(
        staffIds[Math.min(...indexes)],
        staffIds[Math.max(...indexes)],
        Math.min(selection.from, hit.number),
        Math.max(selection.to, hit.number),
      )
    } else {
      selection = { kind: 'range', staffId: hit.staffId, from: hit.number, to: hit.number }
    }
  }

  /** Whether an element (a note or rest id) or a measure of a staff is in the current selection. */
  function inSelection(id: string | undefined, hit: { staffId: string; number: number } | undefined): boolean {
    if (selection?.kind === 'notes') return !!id && selection.ids.includes(id)
    if (selection?.kind !== 'range' || !hit) return false
    return (
      hit.number >= selection.from &&
      hit.number <= selection.to &&
      rangeIndexes(selection).includes(staffIds.indexOf(hit.staffId))
    )
  }

  /** Right click, or a long press: the menu of the selection, selecting what is under the pointer first. */
  function oncontextmenu(event: MouseEvent): void {
    if (closing) {
      // A long press that closed the menu: no browser menu, no new one.
      event.preventDefault()
      return
    }
    if (!onMenu) return
    const note = pickNote(event.clientX, event.clientY, event.target)
    const hit = note ? undefined : pickMeasure(event.clientX, event.clientY)
    if (!note && !hit && !selection) return
    event.preventDefault()
    if (note?.id && !inSelection(note.id, undefined)) selection = { kind: 'notes', ids: [note.id] }
    else if (hit && !inSelection(undefined, hit)) {
      selection = { kind: 'range', staffId: hit.staffId, from: hit.number, to: hit.number }
    }
    onMenu({ x: event.clientX, y: event.clientY })
  }
</script>

<div class="score-frame">
  <!-- Zoom buttons: above the score, then at the top of the screen while the page scrolls. -->
  <div class="zoom-bar">
    {#if onWrite}
      <button
        type="button"
        class="marker"
        class:active={writing}
        aria-pressed={writing}
        aria-label="Écrire au stylet"
        title="Écrire au stylet : une bande agrandie de la portée choisie"
        onclick={onWrite}
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <path d="M20.7 3.3a2.4 2.4 0 0 0-3.4 0L6 14.6 3.5 20.5 9.4 18 20.7 6.7a2.4 2.4 0 0 0 0-3.4z" />
        </svg>
      </button>
    {/if}
    <button
      type="button"
      class="marker"
      class:active={markerMode}
      aria-pressed={markerMode}
      aria-label="Marqueur"
      title="Marqueur : surligner des notes pour les sélectionner, ou les entourer (deux doigts pour défiler). Maj, ou un trait aussitôt après, ajoute à la sélection. Le stylet surligne toujours."
      onclick={() => (markerMode = !markerMode)}
    >
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
        <path d="M14.7 3.3l6 6-9.4 9.4H5.3v-6zM7.3 13.5v3.2h3.2l7.4-7.4-3.2-3.2z" />
        <path d="M3 20h18v2H3z" />
      </svg>
    </button>
    <button
      type="button"
      class="marker colors"
      data-testid="score-colors"
      data-mode={colorMode}
      aria-label={COLOR_LABELS[colorMode]}
      title={COLOR_LABELS[colorMode]}
      onclick={cycleColors}
    >
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
        <ellipse
          cx="7"
          cy="8"
          rx="3.4"
          ry="2.5"
          transform="rotate(-20 7 8)"
          fill={colorMode === 'changes' ? 'var(--accent)' : colorMode === 'voices' ? '#1e9b4f' : 'currentColor'}
        />
        <path
          d="M9.9 7.2h1.3V1.5H9.9z"
          fill={colorMode === 'changes' ? 'var(--accent)' : colorMode === 'voices' ? '#1e9b4f' : 'currentColor'}
        />
        <ellipse
          cx="16"
          cy="16"
          rx="3.4"
          ry="2.5"
          transform="rotate(-20 16 16)"
          fill={colorMode === 'voices' ? '#8e3fb5' : 'currentColor'}
        />
        <path d="M12.8 16.2h1.3v5.8h-1.3z" fill={colorMode === 'voices' ? '#8e3fb5' : 'currentColor'} />
      </svg>
    </button>
    <div class="zoom" role="group" aria-label="Zoom de la partition">
      <button
        type="button"
        aria-label="Dézoomer la partition"
        title="Dézoomer (Ctrl+molette, ou pincer)"
        disabled={!canStep(width, zoom, -1)}
        onclick={() => setZoom(stepZoom(width, zoom, -1))}
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M5 11h14v2H5z" /></svg>
      </button>
      <button
        type="button"
        class="level"
        data-testid="zoom-level"
        aria-label="Taille par défaut ({zoomPercent} %)"
        title="Taille par défaut"
        onclick={() => setZoom(1)}
      >
        {zoomPercent} %
      </button>
      <button
        type="button"
        aria-label="Zoomer la partition"
        title="Zoomer (Ctrl+molette, ou écarter deux doigts)"
        disabled={!canStep(width, zoom, 1)}
        onclick={() => setZoom(stepZoom(width, zoom, 1))}
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z" />
        </svg>
      </button>
    </div>
  </div>
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div
    class="score-view"
    class:wide
    class:zooming={!!preview}
    class:drawing={markerMode || penNear}
    class:voice-colors={colorMode === 'voices'}
    class:show-changes={colorMode === 'changes' || previewing}
    data-testid="score"
    data-scale={renderedScale}
    bind:this={container}
    bind:clientWidth={width}
    {onclick}
    {oncontextmenu}
    {onmousedown}
    {onpointerover}
    {onpointerleave}
    {onpointerdown}
    {onpointermove}
    {onpointerup}
    {onpointercancel}
  >
    {#if error}
      <p class="message">Erreur de rendu : {error}</p>
    {:else if pages.length === 0}
      <p class="message">Chargement de Verovio…</p>
    {:else}
      <div
        class="pages"
        bind:this={pagesElement}
        style:transform={preview ? `translate(${preview.dx}px, ${preview.dy}px) scale(${preview.ratio})` : undefined}
        style:transform-origin={preview ? `${preview.x}px ${preview.y}px` : undefined}
      >
        {#each pages as page, index (index)}
          <div class="page">{@html page}</div>
        {/each}
      </div>
    {/if}
  </div>
  {#if strokeLine}
    <svg class="stroke-layer" aria-hidden="true" data-testid="stroke">
      <path d={strokeLine} stroke-width={strokeWidth} />
    </svg>
  {/if}
</div>

<style>
  .zoom-bar {
    position: sticky;
    /* Under the toolbar, which stays at the top of the screen. */
    top: calc(var(--top-h, 0px) + 6px);
    z-index: 1;
    display: flex;
    justify-content: flex-end;
    margin-bottom: 6px;
    pointer-events: none;
  }

  .zoom,
  .marker {
    border: 1px solid var(--border);
    background: var(--panel);
    box-shadow: 0 1px 4px rgb(0 0 0 / 0.1);
    pointer-events: auto;
  }

  .marker {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 32px;
    margin-right: 8px;
    border-radius: 999px;
    color: var(--text);
    fill: currentColor;
    cursor: pointer;
  }

  .marker.active {
    background: var(--selected);
    border-color: var(--selected);
    color: #fff;
  }

  .zoom {
    display: flex;
    align-items: center;
    border-radius: 999px;
    overflow: hidden;
  }

  .zoom button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 36px;
    height: 30px;
    padding: 0 6px;
    border: none;
    background: transparent;
    color: var(--text);
    fill: currentColor;
    cursor: pointer;
    font-size: 0.8rem;
    font-variant-numeric: tabular-nums;
  }

  .zoom button.level {
    min-width: 52px;
    color: var(--muted);
  }

  .zoom button:disabled {
    opacity: 0.4;
    cursor: default;
  }

  /*
   * Vertical scrolling stays with the browser; a pinch zooms the score, not the page. A score wider
   * than the screen (zoomed in on a phone) also scrolls sideways under the finger.
   */
  .score-view {
    touch-action: pan-y;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    /* A zoomed-out score stays a large target for a pinch (elsewhere, the browser zooms the page). */
    min-height: max(200px, 50dvh);
    overflow-x: auto;
    color: #000;
  }

  .score-view.wide {
    touch-action: pan-x pan-y;
  }

  /* Marker mode, or a pen over the score: one finger or the pen draws; two fingers scroll and zoom. */
  .score-view.drawing {
    touch-action: none;
    cursor: crosshair;
  }

  /* Shift+click and strokes must not select the text of the score (staff names). */
  .score-view,
  .zoom-bar {
    user-select: none;
    -webkit-user-select: none;
  }

  .stroke-layer {
    position: fixed;
    inset: 0;
    width: 100vw;
    height: 100dvh;
    z-index: 2;
    pointer-events: none;
    overflow: visible;
  }

  .stroke-layer path {
    fill: none;
    stroke: var(--selected);
    stroke-opacity: 0.35;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  /* During a pinch, the scaled pages must not add scrollbars. */
  .score-view.zooming {
    overflow: hidden;
  }

  .page :global(svg) {
    display: block;
    max-width: 100%;
    height: auto;
  }

  .score-view.wide .page :global(svg) {
    max-width: none;
  }

  .score-view :global(g.note),
  .score-view :global(g.rest) {
    cursor: pointer;
  }

  /* Hidden rests: pale, like MuseScore's invisible elements (the exported file leaves them out). */
  .score-view :global(g.hidden-rest) {
    opacity: 0.3;
  }

  /*
   * Voices in colors (voice 1 stays black). :where() keeps them less specific than a previewed change
   * and the selection, written after them, which win.
   */
  .score-view.voice-colors :global(g:where(.voice-2)) {
    fill: #1e9b4f;
    color: #1e9b4f;
  }

  .score-view.voice-colors :global(g:where(.voice-3)) {
    fill: #8e3fb5;
    color: #8e3fb5;
  }

  .score-view.voice-colors :global(g:where(.voice-4)) {
    fill: #a0661b;
    color: #a0661b;
  }

  /* The last command's notes, unless another color choice (a preview of the chord form always shows). */
  .score-view.show-changes :global(g.changed) {
    fill: var(--accent);
    color: var(--accent);
  }

  .score-view :global(g.selected),
  .score-view :global(g.selected-range) {
    fill: var(--selected);
    color: var(--selected);
  }

  .message {
    padding: 16px;
    color: #6b6b70;
  }
</style>
