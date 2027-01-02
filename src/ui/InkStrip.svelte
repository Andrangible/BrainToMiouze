<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import { toMusicXml } from '../engine/export/musicxml'
  import type { Score } from '../engine/model/types'
  import {
    addStroke,
    clearInk,
    emptyBook,
    eraseInk,
    type InkBook,
    placeStroke,
    redoInk,
    type StripMeasure,
    undoInk,
  } from '../ink/book'
  import { type InkPoint, inkPoint, PenInput } from '../ink/pen'
  import { headerScore, stripScore } from '../ink/stripScore'
  import { renderStrip, STRIP_SPACE } from '../render/verovio'

  interface Props {
    score: Score
    staffId: string
    /** Measure (0-based) to bring into view, each time it changes. */
    measure?: number
    /** What is written on this staff. */
    book?: InkBook
    onBook: (book: InkBook) => void
    onClose: () => void
  }

  let { score, staffId, measure, book = emptyBook, onBook, onClose }: Props = $props()

  /** Size of a staff space, in CSS pixels: smaller on a low screen, to leave room for the score. */
  const SPACE = innerHeight < 700 ? 13 : 16
  /** Least room above and below the staff, and most, in staff spaces. */
  const ROOM = 5
  const MAX_ROOM = 8
  /** Room after the last barline. */
  const TAIL = 3
  const INK = '#1746b0'

  let print = $state<HTMLDivElement>()
  let header = $state<HTMLDivElement>()
  let canvas = $state<HTMLCanvasElement>()
  let viewWidth = $state(0)
  let printed = $state('')
  let printedHeader = $state('')
  let headerWidth = $state(0)
  let error = $state<string>()
  let offset = $state(0)
  let eraser = $state(false)

  interface Layout {
    measures: StripMeasure[]
    /** Where the music starts, after the clef and key signature (which are beside the strip). */
    start: number
    /** Top line of the staff from the top of the drawing, and size of the drawing. */
    top: number
    width: number
    height: number
  }
  // In staff spaces.
  let layout = $state.raw<Layout>({ measures: [], start: 0, top: 0, width: 0, height: 4 })
  let headerTop = $state(0)
  const end = $derived((layout.measures.at(-1)?.right ?? 0) + TAIL)
  const above = $derived(Math.min(MAX_ROOM, Math.max(ROOM, Math.ceil(layout.top))))
  const below = $derived(Math.min(MAX_ROOM, Math.max(ROOM, Math.ceil(layout.height - layout.top - 4))))
  const height = $derived((above + 4 + below) * SPACE)
  const maxOffset = $derived(Math.max(0, (end - layout.start) * SPACE - viewWidth))
  /** Left edge of the view, in staff spaces from the start of the printed staff. */
  const viewLeft = $derived(layout.start + offset / SPACE)

  const staff = $derived(score.staves.find((staff) => staff.id === staffId))
  /** Ranks of the first and last measures in view. */
  const shown = $derived.by(() => {
    const right = viewLeft + viewWidth / SPACE
    const ranks = layout.measures.flatMap((m, rank) => (m.right > viewLeft + 1 && m.left < right - 1 ? [rank] : []))
    return ranks.length ? { from: ranks[0], to: ranks[ranks.length - 1] } : undefined
  })
  const place = $derived(
    !staff
      ? ''
      : !shown
        ? staff.name
        : `${staff.name}, ${shown.from === shown.to ? `mesure ${shown.from + 1}` : `mesures ${shown.from + 1} à ${shown.to + 1}`}`,
  )

  const musicXml = $derived.by(() => {
    const only = stripScore(score, staffId)
    return only ? toMusicXml(only) : ''
  })
  const headerXml = $derived.by(() => {
    const only = headerScore(score, staffId, shown?.from ?? 0)
    return only ? toMusicXml(only) : ''
  })

  const drawing = (root: HTMLElement) => root.querySelector<SVGSVGElement>('svg.definition-scale')
  /** Units of the drawing in a staff space. */
  const UNITS = STRIP_SPACE * 10

  /** The top line of a staff of the drawing: its start, its end and its height, in staff spaces. */
  function topLine(staff: Element | null): { left: number; right: number; y: number } | undefined {
    const box = staff?.querySelector<SVGPathElement>(':scope > path')?.getBBox()
    return box && { left: box.x / UNITS, right: (box.x + box.width) / UNITS, y: box.y / UNITS }
  }

  function sizeDrawing(root: HTMLElement): { width: number; height: number } {
    const outer = root.querySelector('svg')!
    const box = outer.viewBox.baseVal
    outer.style.width = `${(box.width / STRIP_SPACE) * SPACE}px`
    outer.style.height = `${(box.height / STRIP_SPACE) * SPACE}px`
    return { width: box.width / STRIP_SPACE, height: box.height / STRIP_SPACE }
  }

  function readLayout(root: HTMLElement): Layout {
    const size = sizeDrawing(root)
    const svg = drawing(root)!
    let top = 0
    const measures = [...svg.querySelectorAll('g.measure')].flatMap((group): StripMeasure[] => {
      const line = topLine(group.querySelector('g.staff'))
      if (!line) return []
      top = line.y
      return [{ id: group.id, left: line.left, right: line.right }]
    })
    const first = svg.querySelector('g.measure')
    const signs = ['g.clef', 'g.keySig'].flatMap((name) => {
      const sign = first?.querySelector<SVGGElement>(name)
      const box = sign?.getBBox()
      // Printed once, beside the strip.
      if (sign) sign.style.visibility = 'hidden'
      return box?.width ? [(box.x + box.width) / UNITS] : []
    })
    return { ...size, measures, top, start: Math.max(0, ...signs) + 0.3 }
  }

  let generation = 0
  /** The place to come back to when the staff is printed again: a measure, and how far past its start. */
  let anchor: { id: string; past: number } | undefined
  let shownStaff: string | undefined
  let revealed: string | undefined

  $effect(() => {
    const xml = musicXml
    const id = staffId
    if (!xml) return
    const current = ++generation
    renderStrip(xml)
      .then(async (svg) => {
        if (current !== generation) return
        printed = svg
        error = undefined
        await tick()
        if (current !== generation || !print) return
        // Before the new layout: its offsets mean nothing in the previous one.
        const back = id === shownStaff ? anchor : undefined
        layout = readLayout(print)
        shownStaff = id
        const measure = back && layout.measures.find((measure) => measure.id === back.id)
        if (measure) scrollTo((measure.left + back.past - layout.start) * SPACE)
        else scrollTo(offset)
        follow()
      })
      .catch((reason: unknown) => {
        if (current === generation) error = reason instanceof Error ? reason.message : String(reason)
      })
  })

  $effect(() => {
    const xml = headerXml
    if (!xml) return
    let stale = false
    renderStrip(xml)
      .then(async (svg) => {
        if (stale) return
        printedHeader = svg
        await tick()
        if (stale || !header) return
        sizeDrawing(header)
        const svgRoot = drawing(header)!
        headerTop = topLine(svgRoot.querySelector('g.staff'))?.y ?? 0
        const right = ['g.clef', 'g.keySig'].map((name) => {
          const box = svgRoot.querySelector<SVGGElement>(name)?.getBBox()
          return box?.width ? (box.x + box.width) / UNITS : 0
        })
        headerWidth = (Math.max(...right) + 0.3) * SPACE
      })
      .catch(() => undefined)
    return () => (stale = true)
  })

  function scrollTo(next: number): void {
    offset = Math.min(maxOffset, Math.max(0, next))
    const left = layout.start + offset / SPACE
    const first = layout.measures.find((measure) => measure.right > left)
    anchor = first && { id: first.id, past: left - first.left }
  }

  function goTo(rank: number): void {
    const target = layout.measures[rank]
    if (target) scrollTo(rank === 0 ? 0 : (target.left - layout.start) * SPACE)
  }

  /** Brings the measure asked for into view, once, unless it is already there as a whole. */
  function follow(): void {
    const wanted = measure === undefined ? undefined : `${staffId} ${measure}`
    if (shownStaff !== staffId || wanted === revealed) return
    revealed = wanted
    const target = measure === undefined ? undefined : layout.measures[measure]
    if (!target) return
    const [left, right] = [target.left - viewLeft, target.right - viewLeft]
    if (left < -0.1 || right > viewWidth / SPACE) goTo(measure!)
  }

  $effect(() => {
    void [measure, staffId]
    untrack(follow)
  })

  $effect(() => {
    void maxOffset
    untrack(() => scrollTo(offset))
  })

  function turn(direction: 1 | -1): void {
    if (input?.writing || !layout.measures.length) return
    // The first measure that starts at the left edge or after it.
    const next = layout.measures.findIndex(
      (measure, rank) => (rank === 0 ? layout.start : measure.left) >= viewLeft - 0.1,
    )
    const from = next < 0 ? layout.measures.length : next
    if (direction < 0) goTo(from - 1)
    else goTo(layout.measures[from] && layout.measures[from].left <= viewLeft + 0.1 ? from + 1 : Math.max(from, 1))
  }

  // Ink.
  let input: PenInput | undefined
  let writing: InkPoint[] | undefined
  let startedAt = 0
  /** Something was already erased since the eraser landed. */
  let erased = false
  /** Where the eraser was: a quick move leaves gaps between its points. */
  let eraserAt: [x: number, y: number] = [0, 0]
  let root = $state<HTMLElement>()

  function at(event: PointerEvent): [x: number, y: number] {
    const box = canvas!.getBoundingClientRect()
    return [(event.clientX - box.left) / SPACE + viewLeft, (event.clientY - box.top) / SPACE - above]
  }

  onMount(() => {
    input = new PenInput(canvas!, {
      write: (points, first) => {
        if (first) {
          writing = []
          startedAt = points[0].timeStamp
          // Ctrl+Z is then about the ink.
          root?.focus({ preventScroll: true })
        }
        for (const point of points) writing?.push(inkPoint(...at(point), point.timeStamp - startedAt, point))
        draw()
      },
      lift: () => {
        const stroke = writing && placeStroke(writing, layout.measures)
        writing = undefined
        if (stroke) onBook(addStroke(book, stroke))
        draw()
      },
      cancel: () => {
        writing = undefined
        draw()
      },
      erase: (event, first) => {
        if (first) {
          erased = false
          eraserAt = at(event)
          root?.focus({ preventScroll: true })
        }
        const [[fromX, fromY], [x, y]] = [eraserAt, at(event)]
        eraserAt = [x, y]
        const steps = Math.max(1, Math.ceil(Math.hypot(x - fromX, y - fromY) / 0.4))
        let next = book
        for (let step = 1; step <= steps; step++) {
          const along = step / steps
          const after = eraseInk(
            next,
            fromX + along * (x - fromX),
            fromY + along * (y - fromY),
            layout.measures,
            erased,
          )
          if (after !== next) erased = true
          next = after
        }
        if (next !== book) onBook(next)
      },
      offset: () => offset,
      scrollTo,
    })
    return () => cancelAnimationFrame(frame)
  })

  $effect(() => {
    if (input) input.eraser = eraser
  })

  let frame = 0
  function draw(): void {
    frame ||= requestAnimationFrame(() => {
      frame = 0
      paint()
    })
  }

  $effect(() => {
    void [book, layout, offset, viewWidth, height]
    draw()
  })

  function paint(): void {
    if (!canvas) return
    const ratio = devicePixelRatio
    const [width, tall] = [Math.round(viewWidth * ratio), Math.round(height * ratio)]
    if (canvas.width !== width) canvas.width = width
    if (canvas.height !== tall) canvas.height = tall
    const context = canvas.getContext('2d')!
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.clearRect(0, 0, width, tall)
    // From here on, in staff spaces from the start of the printed staff.
    context.setTransform(SPACE * ratio, 0, 0, SPACE * ratio, -viewLeft * SPACE * ratio, above * SPACE * ratio)
    context.lineCap = context.lineJoin = 'round'
    context.strokeStyle = INK
    context.lineWidth = 0.16
    const trace = (points: InkPoint[], left: number) => {
      if (!points.length) return
      context.beginPath()
      context.moveTo(points[0][0] + left, points[0][1])
      // A lone point still shows: a line of no length, with round ends.
      for (const [x, y] of points.length > 1 ? points.slice(1) : points) context.lineTo(x + left, y)
      context.stroke()
    }
    const lefts = new Map(layout.measures.map((measure) => [measure.id, measure.left]))
    for (const stroke of book.strokes) {
      const left = lefts.get(stroke.measureId)
      if (left !== undefined) trace(stroke.points, left)
    }
    if (writing) trace(writing, 0)
  }

  /** While the strip has the focus (it was just written on), the keyboard is about the ink, not the score. */
  function onkeydown(event: KeyboardEvent): void {
    if (event.altKey) return
    event.stopPropagation()
    if (!(event.ctrlKey || event.metaKey)) return
    const key = event.key.toLowerCase()
    if (key !== 'z' && key !== 'y') return
    event.preventDefault()
    if (input?.writing) return
    onBook(key === 'y' || event.shiftKey ? redoInk(book) : undoInk(book))
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section class="strip" aria-label="Bande d’écriture" data-testid="ink-strip" tabindex="-1" bind:this={root} {onkeydown}>
  <div class="bar">
    <span class="place" data-testid="ink-place">{place}</span>
    <span class="hint">Encre seulement : elle n’est pas encore transformée en notes, ni enregistrée.</span>
    <div class="tools">
      <button
        type="button"
        aria-label="Annuler le trait"
        title="Annuler le trait"
        disabled={!book.past.length}
        onclick={() => onBook(undoInk(book))}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3" /></svg>
      </button>
      <button
        type="button"
        aria-label="Rétablir le trait"
        title="Rétablir le trait"
        disabled={!book.future.length}
        onclick={() => onBook(redoInk(book))}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3" /></svg>
      </button>
      <button
        type="button"
        class:active={eraser}
        aria-pressed={eraser}
        aria-label="Gomme"
        title="Gomme : efface les traits touchés (la gomme du stylet aussi)"
        onclick={() => (eraser = !eraser)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 15 9-10 7 6-8 9H8zM9 9.5l7 6M4 20h16" /></svg>
      </button>
      <button type="button" class="text" disabled={!book.strokes.length} onclick={() => onBook(clearInk(book))}>
        Tout effacer
      </button>
      <button
        type="button"
        aria-label="Mesure précédente"
        title="Mesure précédente"
        disabled={offset <= 0}
        onclick={() => turn(-1)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7" /></svg>
      </button>
      <button
        type="button"
        aria-label="Mesure suivante"
        title="Mesure suivante"
        disabled={offset >= maxOffset}
        onclick={() => turn(1)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
      </button>
      <button type="button" aria-label="Fermer la bande" title="Fermer la bande (l’encre reste)" onclick={onClose}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </button>
    </div>
  </div>
  {#if error}<p class="error">Erreur de rendu : {error}</p>{/if}
  <div class="paper" style:height="{height}px">
    <div class="header" aria-hidden="true" style:width="{headerWidth}px">
      <div class="print" bind:this={header} style:top="{(above - headerTop) * SPACE}px">{@html printedHeader}</div>
    </div>
    <div class="view" bind:clientWidth={viewWidth}>
      <div
        class="print"
        data-testid="ink-print"
        bind:this={print}
        style:top="{(above - layout.top) * SPACE}px"
        style:transform="translateX({-viewLeft * SPACE}px)"
      >
        {@html printed}
      </div>
      {#each layout.measures as measure, rank (measure.id)}
        <span
          class="number"
          aria-hidden="true"
          style:transform="translateX({(Math.max(measure.left, rank === 0 ? layout.start : 0) - viewLeft) * SPACE}px)"
        >
          {rank + 1}
        </span>
      {/each}
      <canvas
        bind:this={canvas}
        class:erasing={eraser}
        aria-label="Encre : le stylet ou la souris écrit, le doigt fait défiler"
      ></canvas>
    </div>
  </div>
</section>

<style>
  .strip {
    border-top: 1px solid var(--border);
    background: var(--panel);
    outline: none;
    user-select: none;
    -webkit-user-select: none;
  }

  .bar {
    display: flex;
    align-items: center;
    gap: 4px 12px;
    padding: 4px 16px;
    font-size: 0.85rem;
  }

  .place {
    font-weight: 600;
    white-space: nowrap;
  }

  .hint {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--muted);
  }

  .tools {
    display: flex;
    gap: 4px;
    margin-left: auto;
  }

  .tools button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 40px;
    height: 36px;
    padding: 0 8px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: transparent;
    color: var(--text);
    cursor: pointer;
    white-space: nowrap;
  }

  .tools button:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .tools button.active {
    background: var(--selected);
    border-color: var(--selected);
    color: #fff;
  }

  .tools svg {
    width: 20px;
    height: 20px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .error {
    margin: 0;
    padding: 4px 16px;
    color: var(--danger);
  }

  /* White paper in both themes, like the score. */
  .paper {
    display: flex;
    background: var(--surface);
    color: #000;
    border-block: 1px solid var(--border);
  }

  .header,
  .view {
    position: relative;
    overflow: hidden;
  }

  .header {
    flex: none;
  }

  .view {
    flex: 1;
    min-width: 0;
  }

  .print {
    position: absolute;
    left: 0;
    pointer-events: none;
  }

  .print :global(svg) {
    display: block;
  }

  /* One writes over the rests. */
  .print :global(g.rest),
  .print :global(g.mRest) {
    opacity: 0.35;
  }

  .number {
    position: absolute;
    top: 2px;
    left: 4px;
    font-size: 0.75rem;
    color: #6b6b70;
    pointer-events: none;
  }

  canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    touch-action: none;
    cursor: crosshair;
  }

  canvas.erasing {
    cursor: cell;
  }

  @media (max-width: 700px) {
    .bar {
      flex-wrap: wrap;
      padding: 4px 8px;
    }

    .hint {
      display: none;
    }
  }
</style>
