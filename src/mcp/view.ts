/**
 * The score inside a Claude conversation (MCP App): the page with the last change, undo, listening, and a
 * selection by clicking notes, given to Claude with the next message. It only draws: the server holds the score.
 */
import { App } from '@modelcontextprotocol/ext-apps'
import { strFromU8, unzlibSync } from 'fflate'
import { MCP_VERSION } from './version'

interface ViewState {
  file: string
  /** The version drawn: pages, listening and selection stay on it. */
  version: string
  /** Whether the score is still as this version shows it. */
  current: boolean
  title: string
  pages: number
  page: number
  changed: string[]
  canUndo: boolean
  canRedo: boolean
  svg?: string
}

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const button = (id: string) => byId<HTMLButtonElement>(id)
const sheet = byId('page')
const status = byId('status')

const app = new App(
  { name: 'BrainToMiouze', version: MCP_VERSION },
  { availableDisplayModes: ['inline', 'fullscreen'] },
)
let state: ViewState | undefined
/** The file this view shows, from the result it was opened with. */
let file = ''
/** The version Claude showed here; undefined in a conversation from before 0.1.4, which did not keep it. */
let original: string | undefined
/** The person asked for the score as it is now, in a view that shows an earlier one. */
let asNow = false
const selected = new Set<string>()

/** Calls a tool of the server; an error becomes a message under the score. */
async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await app.callServerTool({ name, arguments: { file, ...args } })
  const first = result.content?.[0]
  const message = first?.type === 'text' ? first.text : ''
  if (result.isError) throw new Error(message.replace(/^Error: /, ''))
  return { message, data: result.structuredContent as unknown }
}

function attempt(action: () => Promise<void>): void {
  status.textContent = ''
  action().catch((error: unknown) => {
    status.textContent = error instanceof Error ? error.message : String(error)
  })
}

const element = (id: string) => sheet.querySelector(`[id="${CSS.escape(id)}"]`)

function paint(): void {
  if (!state) return
  byId('title').textContent = state.title
  byId('count').textContent = state.pages > 0 ? `${state.page + 1} / ${state.pages}` : ''
  button('previous').disabled = state.page <= 0
  button('next').disabled = state.page >= state.pages - 1
  button('undo').disabled = !state.canUndo
  button('redo').disabled = !state.canRedo
  button('listen').disabled = state.pages === 0
  // An earlier version says so, and leads to the present one and back.
  const past = !state.current
  byId('when').hidden = !past && !asNow
  byId('when-text').textContent = past
    ? 'Version affichée à ce moment-là ; la partition a changé depuis.'
    : 'Partition telle qu’elle est maintenant.'
  button('other').textContent = past ? 'Voir la version actuelle' : 'Revenir à la version d’alors'
}

/** Draws a page of a version (the score as it is now without one); without a number, the page with the last change. */
async function draw(version?: string, page?: number): Promise<void> {
  const { data } = await call('view_page', { ...(version && { version }), ...(page !== undefined && { page }) })
  state = data as ViewState
  // The drawing comes from Verovio through our own server; parsed as SVG, scripts in it would not run.
  sheet.replaceChildren()
  if (state.svg) {
    const svg = strFromU8(unzlibSync(Uint8Array.from(atob(state.svg), (c) => c.charCodeAt(0))))
    const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement
    // Scaled to the width of the conversation.
    const width = parseFloat(parsed.getAttribute('width') ?? '')
    const height = parseFloat(parsed.getAttribute('height') ?? '')
    if (width && height && !parsed.hasAttribute('viewBox')) parsed.setAttribute('viewBox', `0 0 ${width} ${height}`)
    parsed.removeAttribute('width')
    parsed.removeAttribute('height')
    sheet.append(document.importNode(parsed, true))
  } else {
    sheet.textContent = 'Partition vide : aucune portée.'
  }
  for (const id of state.changed) element(id)?.classList.add('changed')
  for (const id of selected) element(id)?.classList.add('selected')
  paint()
}

/** Claude reads the selection with the user's next message. */
async function tellSelection(): Promise<void> {
  const ids = [...selected]
  const { message } = await call('view_selection', { version: state?.version, ids })
  await app.updateModelContext({
    content: [
      {
        type: 'text',
        text: message
          ? `Current selection in the displayed score "${state?.title ?? ''}" (file ${file}): ${message}${
              state?.current === false
                ? ' This is an earlier version, displayed higher in the conversation: the score has changed since. Read it again: these notes may have moved or be gone.'
                : ''
            }`
          : 'No note is selected in the displayed score.',
      },
    ],
  })
  status.textContent =
    ids.length === 0
      ? ''
      : ids.length > 1
        ? `${ids.length} éléments sélectionnés : parlez-en à Claude.`
        : '1 élément sélectionné : parlez-en à Claude.'
}

/** How far from a note head or a rest a click still picks it, in CSS pixels, as in the app: glyphs are small. */
const PICK_RADIUS = 12
const TOUCH_PICK_RADIUS = 24

/** The note or rest under the pointer, else the nearest one close enough. */
function pick(event: MouseEvent): Element | undefined {
  const direct = (event.target as Element).closest('g.note, g.rest, g.mRest')
  if (direct) return direct
  let distance = (event as PointerEvent).pointerType === 'touch' ? TOUCH_PICK_RADIUS : PICK_RADIUS
  let nearest: Element | undefined
  for (const candidate of sheet.querySelectorAll('g.note, g.rest, g.mRest')) {
    // The head alone: the box of a note also holds its stem.
    const box = (candidate.querySelector('.notehead') ?? candidate).getBoundingClientRect()
    const dx = Math.max(box.left - event.clientX, 0, event.clientX - box.right)
    const dy = Math.max(box.top - event.clientY, 0, event.clientY - box.bottom)
    const away = Math.hypot(dx, dy)
    if (away <= distance) [nearest, distance] = [candidate, away]
  }
  return nearest
}

sheet.addEventListener('click', (event) => {
  const target = pick(event)
  const had = selected.size > 0
  if (!target?.id) {
    selected.clear()
    if (!had) return
  } else if (!selected.delete(target.id)) selected.add(target.id)
  for (const shown of sheet.querySelectorAll('g.selected')) shown.classList.remove('selected')
  for (const id of selected) element(id)?.classList.add('selected')
  attempt(tellSelection)
})

// ---- Listening: a small synthesizer, since a view loads nothing from the network.
let audio: AudioContext | undefined

function stopListening(): void {
  void audio?.close()
  audio = undefined
  button('listen').textContent = 'Écouter'
}

async function listen(): Promise<void> {
  if (audio) return stopListening()
  const context = new AudioContext()
  audio = context
  button('listen').textContent = 'Arrêter'
  const { data } = await call('view_notes', { version: state?.version })
  const { notes } = data as { notes: [number, number, number, number][] }
  if (audio !== context) return
  await context.resume()
  const output = new DynamicsCompressorNode(context)
  output.connect(context.destination)
  const start = context.currentTime + 0.1
  let end = 0
  for (const [midi, time, duration, velocity] of notes) {
    const from = start + time
    const until = from + duration
    end = Math.max(end, time + duration)
    const tone = new OscillatorNode(context, { type: 'triangle', frequency: 440 * 2 ** ((midi - 69) / 12) })
    const level = 0.25 * (velocity / 127) ** 1.5
    const gain = new GainNode(context, { gain: 0 })
    gain.gain.setValueAtTime(0, from)
    gain.gain.linearRampToValueAtTime(level, from + 0.01)
    gain.gain.exponentialRampToValueAtTime(level * 0.35 + 0.0001, until)
    gain.gain.linearRampToValueAtTime(0, until + 0.08)
    tone.connect(gain).connect(output)
    tone.start(from)
    tone.stop(until + 0.1)
  }
  setTimeout(() => audio === context && stopListening(), (end + 0.5) * 1000)
}

// ---- Buttons
button('previous').onclick = () => attempt(() => draw(state?.version, (state?.page ?? 0) - 1))
button('next').onclick = () => attempt(() => draw(state?.version, (state?.page ?? 0) + 1))
button('listen').onclick = () =>
  attempt(() =>
    listen().catch((error: unknown) => {
      stopListening()
      throw error
    }),
  )

async function step(direction: 'undo' | 'redo'): Promise<void> {
  const { message } = await call('view_step', { version: state?.version, direction }).catch(async (error: unknown) => {
    // Changed since: the view says so, and its buttons follow.
    await draw(state?.version, state?.page)
    throw error
  })
  selected.clear()
  await draw()
  // Claude would otherwise go on from the score it last read.
  await app.updateModelContext({
    content: [
      {
        type: 'text',
        text: `The user pressed ${direction} in the displayed score ${file} (${message}). Read the score again before the next change.`,
      },
    ],
  })
  status.textContent = message
}
button('undo').onclick = () => attempt(() => step('undo'))
button('redo').onclick = () => attempt(() => step('redo'))
button('other').onclick = () =>
  attempt(async () => {
    const toNow = state?.current !== true
    if (audio) stopListening()
    if (selected.size > 0) {
      selected.clear()
      await tellSelection()
    }
    await draw(toNow ? undefined : original)
    // Back is offered only when there is another version to go back to.
    asNow = toNow && original !== undefined && original !== state?.version
    paint()
  })

let fullscreen = false
button('full').onclick = () =>
  attempt(async () => {
    const { mode } = await app.requestDisplayMode({ mode: fullscreen ? 'inline' : 'fullscreen' })
    showMode(mode)
  })
function showMode(mode: string | undefined): void {
  fullscreen = mode === 'fullscreen'
  button('full').textContent = fullscreen ? 'Réduire' : 'Plein écran'
}

app.onhostcontextchanged = (context) => {
  if (context.displayMode) showMode(context.displayMode)
}
// The result can come before the end of the handshake, when tools cannot be called yet.
app.ontoolresult = (result) =>
  attempt(async () => {
    // An error, or a score without staves, has nothing to draw.
    const shown = result.structuredContent as (Pick<ViewState, 'file'> & Partial<ViewState>) | undefined
    if (!shown) return
    file = shown.file
    original = shown.version
    await connected
    await draw(original)
  })

byId('version').textContent = MCP_VERSION
const connected = app.connect()
await connected
const context = app.getHostContext()
button('full').hidden = !context?.availableDisplayModes?.includes('fullscreen')
showMode(context?.displayMode)
