/**
 * « Envoyer à l'analyse »: the debug data written unzipped into a folder of the debug destination
 * (a GitHub repository today), one folder per upload, with a NOTE.md that starts with what the person
 * wrote and sums up the session, so that an analysis can start from there without unpacking anything.
 */
import { strToU8 } from 'fflate'
import type { RemoteFolder, WriteReceipt } from '../cloud/folder'
import type { SessionEntry } from '../session/session'
import { debugFiles, type DebugExportInput } from './export'

/** `sessions/2026-12-14-033215-telephone`: sorted by date (UTC, like the .zip names), then the device. */
export function uploadFolder(now: Date, device: Record<string, unknown>): string {
  const stamp = now.toISOString().slice(0, 19).replace('T', '-').replace(/:/g, '')
  const kind =
    device.mobile === true || (device.mobile === undefined && device.touch === true) ? 'telephone' : 'ordinateur'
  return `sessions/${stamp}-${kind}`
}

const oneLine = (text: string, max = 120) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}
const cell = (text: string, max?: number) => oneLine(text, max).replace(/\|/g, '\\|')

function entryRow(entry: SessionEntry): string {
  const state = entry.status === 'failed' ? '❌ échec' : entry.status === 'undone' ? '↩ annulée' : 'ok'
  const failedCalls = entry.calls.filter((call) => !call.ok).length
  const calls = entry.calls.length ? `${entry.calls.length}${failedCalls ? ` (${failedCalls} en erreur)` : ''}` : ''
  return `| ${entry.id} | ${entry.kind} | ${state} | ${cell(entry.command, 80)} | ${calls} | ${cell(entry.summary, 160)} |`
}

/** NOTE.md: the person's message first, then what an analysis looks at first. */
export function debugNote(input: DebugExportInput, note: string, now: Date): string {
  const entries = input.session.entries
  const failed = entries.filter((entry) => entry.status === 'failed')
  const errors = input.events.filter((event) => event.kind === 'error')
  const device = input.device
  const build = input.build
  const settings = input.settings as { active?: string; byKind?: Record<string, { model?: string }> } | undefined
  const model = settings?.active
    ? `${settings.active} ${settings.byKind?.[settings.active]?.model || '(modèle par défaut)'}`
    : '?'
  const lines = [
    `# Envoi de débogage du ${now.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    '',
    '## Message',
    '',
    note.trim() || '(aucun message)',
    '',
    '## Résumé',
    '',
    `- Application : ${[build.commit, build.builtAt].filter(Boolean).join(', ') || '?'}${build.url ? ` (${build.url})` : ''}`,
    `- Appareil : ${[device.platform, device.mobile ? 'téléphone' : undefined, device.installed ? 'application installée' : undefined].filter(Boolean).join(', ') || '?'}`,
    `- Navigateur : ${device.userAgent ?? '?'}`,
    `- Agent : ${model}`,
    `- Projet : « ${input.session.score.title || 'sans titre'} » (${input.projectId}), ${input.session.score.staves.length} portée(s)`,
    `- Commandes : ${entries.length}, dont ${failed.length} en échec`,
    `- Journal : ${input.events.length} événements, dont ${errors.length} erreur(s) ; ${input.sounds.length} prise(s) ; ${input.dictations.length} dictée(s) enregistrée(s)`,
  ]
  if (entries.length > 0) {
    const shown = entries.slice(-40)
    lines.push('', '## Commandes', '')
    if (shown.length < entries.length) lines.push(`Les ${shown.length} dernières ; toutes dans historique.txt.`, '')
    lines.push('| # | Sorte | État | Commande | Appels | Résumé |', '| --- | --- | --- | --- | --- | --- |')
    lines.push(...shown.map(entryRow))
  }
  if (errors.length > 0) {
    lines.push('', '## Erreurs du journal', '')
    for (const event of errors.slice(-20)) lines.push(`- ${event.at} : ${oneLine(JSON.stringify(event.data), 300)}`)
  }
  lines.push('', 'Fichiers : voir LISEZMOI.txt.', '')
  return lines.join('\n')
}

export interface DebugUpload {
  folder: string
  bytes: number
  receipt: WriteReceipt
}

export async function uploadDebug(
  destination: RemoteFolder,
  input: DebugExportInput,
  note: string,
  onProgress?: (done: number, total: number) => void,
): Promise<DebugUpload> {
  const now = input.now ?? new Date()
  const folder = uploadFolder(now, input.device)
  const files = [
    { path: 'NOTE.md', data: strToU8(debugNote(input, note, now)) },
    ...(await debugFiles({ ...input, now })),
  ]
  const title = oneLine(note, 60)
  const receipt = await destination.write(
    files.map((file) => ({ path: `${folder}/${file.path}`, data: file.data })),
    { message: `Debug upload ${folder.slice('sessions/'.length)}${title ? `: ${title}` : ''}`, onProgress },
  )
  return { folder, bytes: files.reduce((sum, file) => sum + file.data.length, 0), receipt }
}
