/**
 * The debug export (settings → « Exporter les données de débogage »): one .zip with everything needed
 * to analyse a session afterwards — the project (score, history, undo steps), the exchanges with the
 * model, the dictation (text, other readings, and sound when kept), the recordings, the errors, the
 * device and the settings without API keys.
 */
import { strToU8, zipSync, type Zippable } from 'fflate'
import { SYSTEM_PROMPT } from '../agent/prompt'
import { toolSpecs } from '../agent/tools'
import { toMusicXml } from '../engine/export/musicxml'
import { serializeProject } from '../project/format'
import type { SessionEntry, SessionState } from '../session/session'
import type { StoredSound } from '../storage/db'
import type { DebugEvent, DictationSound } from './store'

export interface DebugExportInput {
  projectId: string
  session: SessionState
  /** Settings already without API keys (`settingsWithoutKeys`). */
  settings: unknown
  /** Sounds of the project's recordings. */
  sounds: StoredSound[]
  events: DebugEvent[]
  dictations: DictationSound[]
  device: Record<string, unknown>
  build: Record<string, unknown>
  now?: Date
}

const README = `Données de débogage de BrainToMiouze

info.json              appareil, version de l'application, réglages (sans les clés d'API)
projet.btm             le projet : partition, historique, étapes d'annulation (s'ouvre dans l'application)
partition.musicxml     la partition telle qu'elle est maintenant
historique.txt         l'historique, lisible : commandes, résumés, appels d'outils et leurs résultats
journal.jsonl          un événement par ligne : commandes, échanges avec le modèle (messages envoyés,
                       réponses), dictée (texte, autres lectures, erreurs), enregistrements, erreurs
agent/                 le prompt système et les outils envoyés au modèle
prises/                le son des enregistrements de musique du projet (WAV)
dictees/               le son des commandes dictées, si le réglage était activé, et liste.json
`

const json = (value: unknown) => strToU8(JSON.stringify(value, null, 2))
const pad = (value: number, size = 3) => String(value).padStart(size, '0')
const extension = (mimeType: string) =>
  mimeType.includes('ogg') ? 'ogg' : mimeType.includes('mp4') ? 'm4a' : mimeType.includes('wav') ? 'wav' : 'webm'

function entryText(entry: SessionEntry): string {
  const lines = [
    `#${entry.id} [${entry.kind}, ${entry.status}] ${entry.command}`,
    ...(entry.provider ? [`  fournisseur : ${entry.provider}`] : []),
    ...(entry.durationMs !== undefined
      ? [`  durée : ${entry.durationMs} ms, ${entry.requests ?? '?'} requête(s)`]
      : []),
    ...(entry.selection ? [`  sélection : ${entry.selection}`] : []),
    `  résumé : ${entry.summary}`,
    ...entry.warnings.map((warning) => `  avertissement : ${warning}`),
  ]
  for (const call of entry.calls) {
    lines.push(`  → ${call.name} ${JSON.stringify(call.input)}`)
    lines.push(`    ${call.ok ? 'ok' : 'ERREUR'} : ${call.result.replace(/\n/g, '\n    ')}`)
  }
  for (const question of entry.questions) lines.push(`  question : ${JSON.stringify(question)}`)
  return lines.join('\n')
}

export async function buildDebugZip(input: DebugExportInput): Promise<Uint8Array> {
  const now = input.now ?? new Date()
  const files: Zippable = {
    'LISEZMOI.txt': strToU8(README),
    'info.json': json({
      exportedAt: now.toISOString(),
      projectId: input.projectId,
      title: input.session.score.title,
      build: input.build,
      device: input.device,
      settings: input.settings,
      counts: {
        entries: input.session.entries.length,
        events: input.events.length,
        recordings: input.sounds.length,
        dictations: input.dictations.length,
      },
    }),
    'projet.btm': strToU8(serializeProject(input.session, input.projectId, now)),
    'historique.txt': strToU8(input.session.entries.map(entryText).join('\n\n') + '\n'),
    'journal.jsonl': strToU8(input.events.map((event) => JSON.stringify(event)).join('\n') + '\n'),
    agent: {
      'prompt-systeme.txt': strToU8(SYSTEM_PROMPT),
      'outils.json': json(toolSpecs()),
    },
  }
  if (input.session.score.staves.length > 0) files['partition.musicxml'] = strToU8(toMusicXml(input.session.score))

  if (input.sounds.length > 0) {
    const prises: Zippable = {}
    for (const sound of input.sounds)
      prises[`commande-${pad(sound.entryId)}-${sound.captureId}.wav`] = [sound.wav, { level: 0 }]
    files.prises = prises
  }

  if (input.dictations.length > 0) {
    const dictees: Zippable = {}
    const list = []
    for (const [index, sound] of input.dictations.entries()) {
      const name = `${pad(index + 1)}.${extension(sound.mimeType)}`
      dictees[name] = [new Uint8Array(await sound.blob.arrayBuffer()), { level: 0 }]
      list.push({
        file: name,
        at: sound.at,
        projectId: sound.projectId,
        text: sound.text,
        alternatives: sound.alternatives,
        durationMs: sound.durationMs,
      })
    }
    dictees['liste.json'] = json(list)
    files.dictees = dictees
  }

  return zipSync(files, { level: 6 })
}

/** What the browser says about the device, for info.json. */
export async function describeDevice(): Promise<Record<string, unknown>> {
  const nav = navigator as Navigator & {
    deviceMemory?: number
    userAgentData?: { platform?: string; mobile?: boolean; brands?: { brand: string; version: string }[] }
    gpu?: { requestAdapter(): Promise<{ info?: Record<string, unknown> } | null> }
  }
  let webgpu: unknown = 'non'
  try {
    const adapter = await nav.gpu?.requestAdapter()
    if (adapter) webgpu = adapter.info ? { ...adapter.info } : 'oui'
  } catch {
    webgpu = 'erreur'
  }
  return {
    userAgent: navigator.userAgent,
    platform: nav.userAgentData?.platform,
    mobile: nav.userAgentData?.mobile,
    brands: nav.userAgentData?.brands,
    language: navigator.language,
    cores: navigator.hardwareConcurrency,
    memoryGB: nav.deviceMemory,
    screen: { width: screen.width, height: screen.height, pixelRatio: devicePixelRatio },
    window: { width: innerWidth, height: innerHeight },
    touch: matchMedia('(pointer: coarse)').matches,
    installed: matchMedia('(display-mode: standalone)').matches,
    online: navigator.onLine,
    speechRecognition: 'SpeechRecognition' in window || 'webkitSpeechRecognition' in window,
    webgpu,
  }
}
