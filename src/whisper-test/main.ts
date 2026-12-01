/**
 * Test page for Whisper in the browser (whisper-test.html): load a model on WebGPU or WebAssembly,
 * dictate or open audio files, and compare with the browser's speech recognition. Not part of the
 * app: it measures whether Whisper is fast and accurate enough on the person's devices.
 */
import { env } from '@huggingface/transformers'
// ONNX Runtime's WebAssembly files come from the app itself, not from a CDN (fixed version, no third party).
import ortMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url'
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url'
import { webSpeechInput } from '../speech/input'
import { loadWhisper, WHISPER_MODELS, WHISPER_VOCABULARY, type Whisper, type WhisperDevice } from '../speech/whisper'

env.allowLocalModels = false
if (env.backends.onnx.wasm) env.backends.onnx.wasm.wasmPaths = { mjs: ortMjs, wasm: ortWasm }
// ?models=<url>: another host for the model files, laid out like Hugging Face (tests, mirrors).
const modelsHost = new URLSearchParams(location.search).get('models')
if (modelsHost) env.remoteHost = modelsHost.endsWith('/') ? modelsHost : `${modelsHost}/`

const PHRASES = [
  'fa mi bécarre ré en noires mesure 3',
  'main droite sol fa mi bémol ré en noires mesure 1',
  'violoncelles do ré mi bémol fa sol en doubles croches mesure 3',
  'trille de flûte sol fa dièse pendant 2 mesures',
  'arpèges do mi bémol sol en triolets aux violoncelles',
  'si bémol la bécarre sol dièse la en croches à la flûte',
  'main gauche accords de do mineur en blanches mesures 1 et 2',
  'flûte do 7 en ronde',
  'double aux altos une octave plus bas',
  "crescendo jusqu'à forte à la mesure 2",
  'mets ça staccato',
  'ré bémol mi bécarre fa dièse sol en croches pointées',
]
const MAX_SECONDS = 30
const SAMPLE_RATE = 16000

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const modelSelect = $<HTMLSelectElement>('model')
const backendSelect = $<HTMLSelectElement>('backend')
const loadButton = $<HTMLButtonElement>('load')
const loadInfo = $('load-info')
const progressBar = $<HTMLProgressElement>('progress')
const recordButton = $<HTMLButtonElement>('record')
const filesInput = $<HTMLInputElement>('files')
const status = $('status')
const results = $('results')
const vocab = $<HTMLTextAreaElement>('vocab')
const useVocab = $<HTMLInputElement>('use-vocab')
const alsoPlain = $<HTMLInputElement>('also-plain')
const useBrowser = $<HTMLInputElement>('browser')

interface Row {
  source: string
  seconds: number
  vocab?: { text: string; ms: number }
  plain?: { text: string; ms: number }
  browser?: string
}

const rows: Row[] = []
const device: [string, string][] = []
let whisper: Whisper | undefined
let loaded = ''
let busy = false

const ms = (value: number) => `${(value / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} s`

function setStatus(text: string, error = false): void {
  status.textContent = text
  status.classList.toggle('error', error)
}

function updateButtons(): void {
  recordButton.disabled = !whisper || (busy && recording === undefined)
  filesInput.disabled = !whisper || busy
  loadButton.disabled = busy
}

async function describeDevice(): Promise<boolean> {
  const nav = navigator as Navigator & {
    gpu?: {
      requestAdapter(): Promise<{ info?: { vendor?: string; architecture?: string; description?: string } } | null>
    }
    deviceMemory?: number
    userAgentData?: { platform?: string; brands?: { brand: string; version: string }[] }
  }
  const brands = nav.userAgentData?.brands
    ?.filter((b) => !/not.a.brand/i.test(b.brand))
    .map((b) => `${b.brand} ${b.version}`)
  device.push(['Navigateur', brands?.join(', ') || navigator.userAgent])
  if (nav.userAgentData?.platform) device.push(['Système', nav.userAgentData.platform])
  device.push(['Cœurs', String(navigator.hardwareConcurrency ?? '?')])
  if (nav.deviceMemory) device.push(['Mémoire', `${nav.deviceMemory} Go ou plus`])
  let gpu = false
  try {
    const adapter = await nav.gpu?.requestAdapter()
    if (adapter) {
      gpu = true
      const info = adapter.info
      device.push([
        'WebGPU',
        [info?.vendor, info?.architecture, info?.description].filter(Boolean).join(' · ') || 'oui',
      ])
    } else device.push(['WebGPU', 'non disponible'])
  } catch {
    device.push(['WebGPU', 'non disponible'])
  }
  device.push([
    'WebAssembly',
    crossOriginIsolated ? 'plusieurs cœurs (page isolée)' : 'un seul cœur (rechargez la page pour l’isolation)',
  ])
  const list = $('device')
  for (const [term, value] of device) {
    const dt = document.createElement('dt')
    dt.textContent = term
    const dd = document.createElement('dd')
    dd.textContent = value
    list.append(dt, dd)
  }
  return gpu
}

function backendOf(): WhisperDevice {
  return backendSelect.value as WhisperDevice
}

async function load(): Promise<void> {
  const choice = WHISPER_MODELS.find((model) => model.id === modelSelect.value)!
  const backend = backendOf()
  busy = true
  whisper = undefined
  updateButtons()
  const files = new Map<string, { loaded: number; total: number }>()
  progressBar.hidden = false
  progressBar.value = 0
  loadInfo.textContent = 'Téléchargement…'
  setStatus('')
  const started = performance.now()
  try {
    whisper = await loadWhisper({
      model: choice.id,
      device: backend,
      dtype: backend === 'webgpu' ? choice.dtype.webgpu : choice.dtype.wasm,
      onProgress: ({ file, loaded, total }) => {
        files.set(file, { loaded, total })
        const all = [...files.values()]
        const total_ = all.reduce((sum, f) => sum + f.total, 0)
        const loaded_ = all.reduce((sum, f) => sum + f.loaded, 0)
        if (total_ > 0) progressBar.value = loaded_ / total_
        loadInfo.textContent = `Téléchargement : ${Math.round(loaded_ / 1e6)} Mo sur ${Math.round(total_ / 1e6)} Mo`
      },
    })
    // A first run compiles the model (WebGPU shaders): measured apart, so that phrases are timed fairly.
    loadInfo.textContent = 'Préparation…'
    const warm = performance.now()
    await whisper.transcribe(new Float32Array(SAMPLE_RATE), { prompt: '' })
    loaded = `${choice.label}, ${backend === 'webgpu' ? 'WebGPU' : 'WebAssembly'}`
    loadInfo.textContent = `${loaded} : chargé en ${ms(warm - started)}, préparé en ${ms(performance.now() - warm)}`
    setStatus('Prêt. Touchez « Dicter », lisez une phrase, puis « Terminer ».')
  } catch (error) {
    whisper = undefined
    loadInfo.textContent = ''
    setStatus(
      `Échec du chargement : ${error instanceof Error ? error.message : String(error)}. ` +
        'Essayez l’autre mode de calcul ou un autre modèle.',
      true,
    )
  } finally {
    progressBar.hidden = true
    busy = false
    updateButtons()
  }
}

/** Mono 16 kHz samples from any audio the browser can decode (recording, m4a, wav…). */
async function decode(data: ArrayBuffer): Promise<Float32Array> {
  const context = new AudioContext()
  try {
    const buffer = await context.decodeAudioData(data)
    const offline = new OfflineAudioContext(1, Math.ceil(buffer.duration * SAMPLE_RATE), SAMPLE_RATE)
    const source = offline.createBufferSource()
    source.buffer = buffer
    source.connect(offline.destination)
    source.start()
    const rendered = await offline.startRendering()
    return rendered.getChannelData(0).slice(0, MAX_SECONDS * SAMPLE_RATE)
  } finally {
    void context.close()
  }
}

async function transcribe(source: string, audio: Float32Array, browser?: Promise<string | undefined>): Promise<void> {
  const row: Row = { source, seconds: audio.length / SAMPLE_RATE }
  rows.push(row)
  render()
  const run = async (prompt: string) => {
    const started = performance.now()
    const text = await whisper!.transcribe(audio, { prompt })
    return { text, ms: performance.now() - started }
  }
  setStatus(`Transcription de « ${source} »…`)
  if (useVocab.checked) {
    row.vocab = await run(vocab.value)
    render()
  }
  if (alsoPlain.checked || !useVocab.checked) {
    row.plain = await run('')
    render()
  }
  if (browser) {
    // The browser's recognition may never end (no network, microphone taken): 5 s at most after Whisper.
    const late = new Promise<string>((resolve) => setTimeout(() => resolve('(pas de réponse)'), 5000))
    row.browser = (await Promise.race([browser, late])) ?? '(rien)'
    render()
  }
}

let recording: { stop: () => void } | undefined

async function record(): Promise<void> {
  if (recording) {
    recording.stop()
    return
  }
  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  } catch (error) {
    setStatus(`Micro refusé ou absent : ${error instanceof Error ? error.message : String(error)}`, true)
    return
  }
  busy = true
  const recorder = new MediaRecorder(stream)
  const chunks: Blob[] = []
  recorder.ondataavailable = (event) => chunks.push(event.data)
  const stopped = new Promise<void>((resolve) => (recorder.onstop = () => resolve()))

  // The browser's recognition listens to the same phrase, when asked and available.
  const speech = useBrowser.checked ? webSpeechInput('fr-FR') : undefined
  let browser: Promise<string | undefined> | undefined
  if (speech) {
    browser = new Promise((resolve) => {
      let text: string | undefined
      speech.start({
        onInterim: () => {},
        onFinal: (heard, alternatives) => {
          text = alternatives.length ? `${heard} [autres lectures : ${alternatives.join(' / ')}]` : heard
        },
        onEnd: () => resolve(text),
        onError: (message) => {
          text = `(erreur : ${message})`
        },
      })
    })
  }

  const timer = setTimeout(() => recording?.stop(), MAX_SECONDS * 1000)
  recording = {
    stop: () => {
      clearTimeout(timer)
      recording = undefined
      if (recorder.state !== 'inactive') recorder.stop()
      speech?.stop()
      stream.getTracks().forEach((track) => track.stop())
      recordButton.textContent = '🎤 Dicter'
    },
  }
  recorder.start()
  recordButton.textContent = '⏹ Terminer'
  setStatus(`Parlez… (${MAX_SECONDS} s au plus)`)
  updateButtons()
  await stopped
  updateButtons()
  try {
    const audio = await decode(await new Blob(chunks, { type: recorder.mimeType }).arrayBuffer())
    await transcribe(`Dictée ${rows.length + 1}`, audio, browser)
    setStatus('Prêt pour la phrase suivante.')
  } catch (error) {
    setStatus(`Échec : ${error instanceof Error ? error.message : String(error)}`, true)
  } finally {
    busy = false
    updateButtons()
  }
}

async function transcribeFiles(): Promise<void> {
  const files = [...(filesInput.files ?? [])].sort((a, b) => a.name.localeCompare(b.name))
  if (files.length === 0) return
  busy = true
  updateButtons()
  try {
    for (const file of files) await transcribe(file.name, await decode(await file.arrayBuffer()))
    setStatus(`${files.length} fichier(s) transcrit(s).`)
  } catch (error) {
    setStatus(`Échec : ${error instanceof Error ? error.message : String(error)}`, true)
  } finally {
    filesInput.value = ''
    busy = false
    updateButtons()
  }
}

function render(): void {
  results.replaceChildren(
    ...rows.map((row) => {
      const tr = document.createElement('tr')
      const cell = (text: string, className?: string) => {
        const td = document.createElement('td')
        td.textContent = text
        if (className) td.className = className
        tr.append(td)
        return td
      }
      cell(`${row.source} (${row.seconds.toFixed(1)} s)`, 'time')
      const whisperCell = cell('')
      for (const [label, result] of [
        ['avec vocabulaire', row.vocab],
        ['sans vocabulaire', row.plain],
      ] as const) {
        if (!result) continue
        const div = document.createElement('div')
        div.textContent = `${result.text} `
        const time = document.createElement('span')
        time.className = 'hint'
        time.textContent = `(${label}, ${ms(result.ms)})`
        div.append(time)
        whisperCell.append(div)
      }
      if (!row.vocab && !row.plain) whisperCell.textContent = '…'
      cell(row.browser ?? '')
      return tr
    }),
  )
}

function report(): string {
  const lines = [
    'Essai de Whisper',
    ...device.map(([term, value]) => `${term} : ${value}`),
    `Modèle : ${loaded || '—'}`,
  ]
  lines.push(loadInfo.textContent ?? '', '')
  for (const row of rows) {
    lines.push(`${row.source} (${row.seconds.toFixed(1)} s)`)
    if (row.vocab) lines.push(`  Whisper avec vocabulaire (${ms(row.vocab.ms)}) : ${row.vocab.text}`)
    if (row.plain) lines.push(`  Whisper sans vocabulaire (${ms(row.plain.ms)}) : ${row.plain.text}`)
    if (row.browser) lines.push(`  Navigateur : ${row.browser}`)
  }
  return lines.join('\n')
}

async function copy(): Promise<void> {
  const text = report()
  try {
    await navigator.clipboard.writeText(text)
    $('copy-info').textContent = 'Copié.'
  } catch {
    // Clipboard refused: show the text to select by hand.
    const area = document.createElement('textarea')
    area.value = text
    area.rows = 12
    $('copy-info').replaceChildren(area)
    area.select()
  }
}

async function start(): Promise<void> {
  for (const model of WHISPER_MODELS) modelSelect.add(new Option(model.label, model.id))
  vocab.value = WHISPER_VOCABULARY
  $('phrases').append(
    ...PHRASES.map((phrase) => {
      const li = document.createElement('li')
      li.textContent = phrase
      return li
    }),
  )
  const gpu = await describeDevice()
  const sizes = () => WHISPER_MODELS.find((m) => m.id === modelSelect.value)!.size
  const fillBackends = () => {
    const current = backendSelect.value
    backendSelect.replaceChildren()
    if (gpu) backendSelect.add(new Option(`WebGPU, carte graphique (${sizes().webgpu})`, 'webgpu'))
    backendSelect.add(new Option(`WebAssembly, processeur (${sizes().wasm})`, 'wasm'))
    if (current) backendSelect.value = current
    if (!backendSelect.value) backendSelect.selectedIndex = 0
  }
  fillBackends()
  modelSelect.addEventListener('change', fillBackends)
  if (!webSpeechInput('fr-FR')) {
    useBrowser.checked = false
    useBrowser.disabled = true
  }
  loadButton.addEventListener('click', () => void load())
  recordButton.addEventListener('click', () => void record())
  filesInput.addEventListener('change', () => void transcribeFiles())
  $('copy').addEventListener('click', () => void copy())
  updateButtons()
}

void start()

// The service worker makes this page cross-origin isolated (WebAssembly on several cores).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`)
}
