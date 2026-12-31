/**
 * What the command bar offers without typing: the likely next commands, one tap each, and the previous
 * commands to send again (↑ in the command field, « Reprendre » in the history). Read from the history.
 */
import { PLAYED_MARK } from '../audio/anticipate'
import type { SessionEntry, SessionState } from './session'

export interface Suggestion {
  label: string
  /** Sent as if it had been typed; it names the take, so that it still means it later in the history. */
  command: string
}

/** « c1 », « c1 et c2 », « c1, c2 et c3 ». */
const listed = (ids: string[]) => [ids.slice(0, -1).join(', '), ids.at(-1)].filter(Boolean).join(' et ')

/** The takes an agent command wrote into the score. */
function writtenCaptures(entry: SessionEntry): string[] {
  const ids = entry.calls
    .filter((call) => call.ok && call.name === 'insert_capture')
    .map((call) => (call.input as { capture?: unknown } | undefined)?.capture)
  return [...new Set(ids.filter((id): id is string => typeof id === 'string'))]
}

/**
 * The likely next commands: after a take, write it; after its transcription, tidy it; after a failure,
 * try again. They follow the last step still in the score: undoing a transcription offers it again.
 */
export function suggestedCommands(
  state: Pick<SessionState, 'entries' | 'score'>,
  { hasSelection = false }: { hasSelection?: boolean } = {},
): Suggestion[] {
  const last = state.entries.findLast(
    (entry) => entry.status !== 'undone' && entry.kind !== 'undo' && entry.kind !== 'redo',
  )
  if (!last) return []
  const captures = state.score.captures ?? []
  const present = (ids: string[]) => ids.filter((id) => captures.some((capture) => capture.id === id))

  if (last.kind === 'capture') {
    const ids = present(last.captures ?? [])
    if (ids.length === 0) return []
    if (ids.length > 1)
      return [{ label: 'Transcrire', command: `Transcris les prises ${listed(ids)}, chacune sur sa portée` }]
    const [id] = ids
    const onSelection = {
      label: 'Appliquer le rythme à la sélection',
      command: `Applique le rythme de ${id} à la sélection`,
    }
    // Taps have no pitches: only their rhythm can be written, on notes to choose.
    const tapped = captures.find((capture) => capture.id === id)!.notes.every((note) => note.midi === undefined)
    if (tapped)
      return hasSelection ? [onSelection] : [{ label: 'Écrire le rythme', command: `Écris le rythme de ${id}` }]
    return [{ label: 'Transcrire', command: `Transcris la prise ${id}` }, ...(hasSelection ? [onSelection] : [])]
  }

  if (last.kind !== 'agent') return []
  if (last.status === 'failed') {
    const command = recallable(last)
    // The music played in the middle of the command is gone: sending it again would record anew.
    return command && !last.command.includes(PLAYED_MARK) ? [{ label: 'Réessayer', command }] : []
  }
  const written = present(writtenCaptures(last))
  if (written.length === 0) return []
  const takes = written.length > 1 ? `des prises ${listed(written)}` : `de la prise ${written[0]}`
  return [
    { label: 'Corriger le rythme', command: `Corrige le rythme ${takes} : plus simple et plus propre` },
    { label: 'Trouver les accords', command: 'Trouve les accords' },
  ]
}

/** An entry's command as it can be sent again; undefined for what did not go to the model. */
export function recallable(entry: Pick<SessionEntry, 'kind' | 'command'>): string | undefined {
  if (entry.kind !== 'agent') return undefined
  // Without the mark of the music played in the middle: « transcris ceci » then records again.
  return entry.command.replace(PLAYED_MARK, ' ').replace(/\s+/g, ' ').trim() || undefined
}

/** The previous commands, the last one first, each once (at its latest place). */
export function previousCommands(entries: readonly SessionEntry[]): string[] {
  const commands = entries.map(recallable).filter((command) => command !== undefined)
  return [...new Set(commands.reverse())]
}
