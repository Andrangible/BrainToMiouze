/**
 * Two versions of one project, changed on two devices: what each one did since they were the same, for
 * the person who chooses between them. The histories tell it: the entries both have come from before,
 * the following ones are each version's own, and the undo snapshots give the score they started from.
 */
import { changedMeasures } from '../debug/scoreDiff'
import { renameSession, type SessionEntry, type SessionState } from './session'

export interface VersionChanges {
  /** The commands of this version only, oldest first. */
  commands: string[]
  /** Measures they changed (1-based); absent when unknown or none. */
  measures?: { from: number; to: number }
  title: string
  /** Size of the score, to tell the versions apart when the histories do not. */
  staves: number
  total: number
}

const sameEntry = (a: SessionEntry, b: SessionEntry | undefined) =>
  !!b && a.id === b.id && a.kind === b.kind && a.command === b.command && a.summary === b.summary

/** Number of history entries both versions have, from the start. */
export function sharedEntries(a: SessionState, b: SessionState): number {
  const length = a.entries.findIndex((entry, i) => !sameEntry(entry, b.entries[i]))
  return length < 0 ? a.entries.length : length
}

export function versionChanges(version: SessionState, other: SessionState): VersionChanges {
  const own = version.entries.slice(sharedEntries(version, other))
  const ids = new Set(own.map((entry) => entry.id))
  const { score } = version
  // An undo of a shared command leaves no snapshot of its own: the measures are then not told.
  const before = own.some((entry) => entry.kind === 'undo' || entry.kind === 'redo')
    ? undefined
    : version.undoStack.find((snapshot) => ids.has(snapshot.entryId))?.before
  return {
    commands: own.filter((entry) => entry.status !== 'failed').map((entry) => entry.command),
    measures: before && changedMeasures(before, score),
    title: score.title,
    staves: score.staves.length,
    total: score.measures.length,
  }
}

/** Measures that differ between the two versions, on any staff. */
export const differingMeasures = (a: SessionState, b: SessionState) => changedMeasures(a.score, b.score)

/** The version not chosen, as a score of its own: « Sursis (Pixel 9 Pro, 1 janv. à 10:05) ». */
export function keptAside(version: SessionState, device: string, when: string): SessionState {
  return renameSession(version, `${version.score.title} (${[device, when].filter(Boolean).join(', ')})`)
}

/** Keys (`entry id:capture id`) of the takes both versions have: their sounds fit either one. */
export function sharedTakes(a: SessionState, b: SessionState): string[] {
  return a.entries
    .filter((entry) => b.entries.some((other) => sameEntry(entry, other)))
    .flatMap((entry) => (entry.captures ?? []).map((capture) => `${entry.id}:${capture}`))
}
