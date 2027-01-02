/**
 * Test page for handwriting (ink-test.html): tells what the pen sends to the browser, then records
 * symbols and measures copied with the pen, to compare ways of recognizing them on the person's own
 * hand. Not part of the app, and nothing is recognized here. Plan: TODO.md, « Écriture au stylet ».
 */
import { loadToolkit } from '../render/verovio'
import { saveFile } from '../ui/files'
import { type Cell, notationMei, type SessionNumber, sessionPages } from './plan'
import {
  addToProbe,
  describeProbe,
  emptyProbe,
  type InkExport,
  type InkPage,
  type Probe,
  strokesByCell,
} from './record'
import { clearAll, loadPages, loadProbes, savePage, saveProbe } from './store'
import { WritingStrip } from './strip'

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const device = navigator.userAgent

function showError(error: unknown): void {
  $('error').textContent = `Échec : ${error instanceof Error ? error.message : String(error)}`
}

/** Runs an action of a button, and says when it fails (storage full or refused, Verovio not loaded…). */
const attempt = (action: () => Promise<unknown>) => () => {
  $('error').textContent = ''
  action().catch(showError)
}

// 1. The device: what the pen sends, step by step.

const STEPS: [id: string, label: string, instruction: string][] = [
  ['hover', 'Survol', 'Promenez le stylet au-dessus du cadre sans le toucher, 2 secondes.'],
  ['strokes', 'Traits', 'Tracez cinq traits rapides, en appuyant plus ou moins fort.'],
  ['dots', 'Points', 'Faites cinq points brefs, comme des points de noire pointée.'],
  ['hold', 'Immobile', 'Posez le stylet et gardez-le immobile 2 secondes.'],
  ['button-before', 'Bouton avant', 'Tenez le bouton du stylet enfoncé, puis tracez deux traits.'],
  ['button-during', 'Bouton pendant', 'Commencez un trait, puis appuyez sur le bouton sans lever le stylet.'],
  ['eraser', 'Gomme', 'Si le stylet a une gomme, tracez deux traits avec elle.'],
  ['palm', 'Paume', 'Posez la main comme pour écrire, puis tracez quelques traits.'],
]

function setUpProbes(): void {
  const pad = $('pad')
  let current: { step: string; probe: Probe } | undefined
  /** Time of the last move of each pointer in contact. */
  const contacts = new Map<number, number | undefined>()

  const show = (step: string, probe: Probe) => {
    $(`probe-${step}`).textContent = describeProbe(probe)
  }
  for (const [step, label] of STEPS) {
    const button = document.createElement('button')
    button.textContent = label
    button.addEventListener('click', () => {
      current = { step, probe: emptyProbe() }
      contacts.clear()
      pad.textContent = STEPS.find(([id]) => id === step)![2]
      for (const other of $('steps').querySelectorAll('button')) other.classList.toggle('primary', other === button)
      show(step, current.probe)
    })
    const result = document.createElement('span')
    result.id = `probe-${step}`
    result.className = 'hint'
    $('steps').append(button, result)
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  const listen = (event: Event) => {
    event.preventDefault()
    if (!current) return
    const pointer = event as PointerEvent
    const { step, probe } = current
    if (event.type === 'pointerdown') contacts.set(pointer.pointerId, undefined)
    addToProbe(
      probe,
      {
        type: event.type,
        pointerType: pointer.pointerType ?? '',
        button: pointer.button,
        buttons: pointer.buttons,
        pressure: pointer.pressure ?? 0,
        tiltX: pointer.tiltX ?? 0,
        tiltY: pointer.tiltY ?? 0,
        timeStamp: event.timeStamp,
        points: pointer.getCoalescedEvents?.().length || 1,
      },
      contacts.has(pointer.pointerId),
      contacts.get(pointer.pointerId),
    )
    if (event.type === 'pointermove' && contacts.has(pointer.pointerId))
      contacts.set(pointer.pointerId, event.timeStamp)
    if (event.type === 'pointerup' || event.type === 'pointercancel') contacts.delete(pointer.pointerId)
    show(step, probe)
    clearTimeout(timer)
    timer = setTimeout(
      attempt(() => saveProbe({ step, device, at: new Date().toISOString(), probe })),
      300,
    )
  }
  for (const type of ['pointerover', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'contextmenu'])
    pad.addEventListener(type, listen)

  loadProbes()
    .then((probes) => {
      for (const { step, probe } of probes) if (!current && document.getElementById(`probe-${step}`)) show(step, probe)
    })
    .catch(showError)
}

// 2. Writing.

let session: SessionNumber = 1
let pages: Cell[][] = []
let index = 0
/** Pages already recorded, both sessions. */
let recorded: InkPage[] = []
/** « Valider » pressed once with cells left empty: a second press accepts them. */
let warned = false
/** Only the last page asked for gets its models. */
let shown = 0

const strip = new WritingStrip($<HTMLCanvasElement>('ink'), $('models'), 16, updateButtons)

function updateButtons(): void {
  // Called by the strip while it is being built too.
  const some = (strip?.strokes.length ?? 0) > 0
  $<HTMLButtonElement>('undo').disabled = !some
  $<HTMLButtonElement>('clear').disabled = !some
  const scroll = strip?.scroll ?? { offset: 0, max: 0 }
  $<HTMLButtonElement>('left').disabled = scroll.offset <= 0
  $<HTMLButtonElement>('right').disabled = scroll.offset >= scroll.max - 1
  if (warned) {
    warned = false
    $('page-info').textContent = ''
  }
}

const doneIn = (number: SessionNumber) => recorded.filter((page) => page.session === number)

function updateProgress(): void {
  for (const number of [1, 2] as const) {
    $(`session-${number}-info`).textContent = `${doneIn(number).length} / ${sessionPages(number).length} pages`
  }
  $<HTMLButtonElement>('export').disabled = recorded.length === 0
}

async function showPage(next: number): Promise<void> {
  index = next
  const turn = ++shown
  const finished = index >= pages.length
  $('writing').hidden = false
  $('board').hidden = finished
  $('page-title').textContent = finished
    ? `Séance ${session} terminée, merci ! Exportez les tracés ci-dessous.`
    : `Séance ${session}, page ${index + 1} sur ${pages.length}`
  if (finished) return
  const cells = pages[index]
  const models = cells.map((cell) => {
    const model = document.createElement('div')
    model.className = 'model'
    const label = document.createElement('span')
    label.textContent = cell.label
    const notation = document.createElement('div')
    model.append(label, notation)
    return { model, notation }
  })
  $('models').replaceChildren(...models.map(({ model }) => model))
  strip.show(cells)
  $<HTMLButtonElement>('previous').disabled = index === 0
  const toolkit = await loadToolkit()
  if (turn !== shown) return
  toolkit.setOptions({
    inputFrom: 'mei',
    scale: 65,
    breaks: 'none',
    adjustPageWidth: true,
    adjustPageHeight: true,
    header: 'none',
    footer: 'none',
    pageMarginLeft: 20,
    pageMarginRight: 20,
    pageMarginTop: 20,
    pageMarginBottom: 20,
  })
  cells.forEach((cell, rank) => {
    if (!cell.notation) return
    if (!toolkit.loadData(notationMei(cell.notation))) throw new Error(`modèle illisible (${cell.notation})`)
    models[rank].notation.innerHTML = toolkit.renderToSVG(1)
  })
}

async function validate(): Promise<void> {
  const cells = pages[index]
  const empty = strokesByCell(cells, strip.strokes).flatMap((strokes, rank) => (strokes.length ? [] : [rank]))
  if (empty.length && !warned) {
    strip.reveal(empty[0])
    $('page-info').textContent =
      empty.length === 1
        ? 'Une case est vide. Touchez encore « Valider » pour la laisser ainsi.'
        : `${empty.length} cases sont vides. Touchez encore « Valider » pour les laisser ainsi.`
    warned = true
    return
  }
  const page: InkPage = {
    session,
    index,
    at: new Date().toISOString(),
    device,
    space: strip.space,
    pixelRatio: devicePixelRatio,
    cells,
    strokes: strip.strokes,
    ...strip.counts,
  }
  await savePage(page)
  recorded = [...recorded.filter((other) => other.session !== session || other.index !== index), page]
  updateProgress()
  await showPage(index + 1)
}

async function start(number: SessionNumber): Promise<void> {
  session = number
  pages = sessionPages(number)
  // Where it was left: the first page not recorded yet.
  const done = new Set(doneIn(number).map((page) => page.index))
  const next = pages.findIndex((_, rank) => !done.has(rank))
  await showPage(next < 0 ? pages.length : next)
  $('writing').scrollIntoView({ block: 'start' })
}

// 3. The recordings.

async function exportAll(): Promise<void> {
  const data: InkExport = {
    format: 'btm-ink',
    version: 1,
    exportedAt: new Date().toISOString(),
    pages: await loadPages(),
    probes: await loadProbes(),
  }
  const name = `encre-${data.exportedAt.slice(0, 16).replace(/[:T]/g, '-')}.json`
  const notice = await saveFile(JSON.stringify(data), name, 'application/json', {
    title: 'Tracés au stylet',
    downloadedHint: 'joignez-le à la conversation avec Claude.',
  })
  $('export-info').textContent = notice ?? ''
}

async function eraseAll(): Promise<void> {
  if (!confirm('Effacer tous les tracés et les essais de cet appareil ?')) return
  await clearAll()
  location.reload()
}

setUpProbes()
for (const number of [1, 2] as const)
  $(`session-${number}`).addEventListener(
    'click',
    attempt(() => start(number)),
  )
$('undo').addEventListener('click', () => strip.undo())
$('clear').addEventListener('click', () => strip.clear())
$('left').addEventListener('click', () => strip.turn(-1))
$('right').addEventListener('click', () => strip.turn(1))
$('validate').addEventListener('click', attempt(validate))
$('previous').addEventListener(
  'click',
  attempt(() => showPage(index - 1)),
)
$<HTMLSelectElement>('size').addEventListener('change', (event) => {
  strip.space = Number((event.target as HTMLSelectElement).value)
})
$('export').addEventListener('click', attempt(exportAll))
$('erase').addEventListener('click', attempt(eraseAll))
addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z') return
  event.preventDefault()
  strip.undo()
})
loadPages()
  .then((pages) => {
    recorded = pages
    updateProgress()
  })
  .catch(showError)
