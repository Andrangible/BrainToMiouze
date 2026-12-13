/**
 * Import warnings, gathered by kind: « 12 notes de la voix 2 ignorées (mesures 3–8) » rather than
 * one line per note. Messages are for the user, in French.
 */

export interface WarningKind {
  /** Builds the message from the number of occurrences and the measures where they happened. */
  message: (count: number, where: string) => string
}

/** "mesure 3", "mesures 3–8, 12" (1-based, ranges collapsed); empty when no measure is known. */
export function formatMeasures(measures: Iterable<number>): string {
  const sorted = [...new Set(measures)].sort((a, b) => a - b)
  if (sorted.length === 0) return ''
  const ranges: string[] = []
  for (let i = 0; i < sorted.length; i++) {
    let j = i
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++
    ranges.push(j === i ? `${sorted[i]}` : `${sorted[i]}–${sorted[j]}`)
    i = j
  }
  return `${sorted.length > 1 ? 'mesures' : 'mesure'} ${ranges.join(', ')}`
}

export class ImportWarnings {
  private readonly entries = new Map<string, { kind: WarningKind; count: number; measures: Set<number> }>()

  /** Records one occurrence; `measure` is 1-based. `key` groups occurrences (kind and staff, say). */
  add(key: string, kind: WarningKind, measure?: number, count = 1): void {
    const entry = this.entries.get(key) ?? { kind, count: 0, measures: new Set<number>() }
    entry.count += count
    if (measure !== undefined) entry.measures.add(measure)
    this.entries.set(key, entry)
  }

  list(): string[] {
    return [...this.entries.values()].map(({ kind, count, measures }) => {
      const where = formatMeasures(measures)
      return kind.message(count, where ? ` (${where})` : '')
    })
  }
}

const plural = (count: number, one: string, many: string) => `${count} ${count > 1 ? many : one}`

/** In the staff named `staff`, or in the whole score when absent. */
const inStaff = (staff?: string) => (staff ? ` dans « ${staff} »` : '')

export const W = {
  otherVoices: (staff: string, max: number): WarningKind => ({
    message: (n, where) =>
      `${plural(n, 'note', 'notes')} d’une voix au-delà de la ${max}e ignorée${n > 1 ? 's' : ''}${inStaff(staff)}${where} : ${max} voix au plus par portée.`,
  }),
  grace: (staff: string): WarningKind => ({
    message: (n, where) =>
      `${plural(n, 'petite note ignorée', 'petites notes ignorées')} (sans note qui la suit dans sa voix)${inStaff(staff)}${where}.`,
  }),
  cue: (staff: string): WarningKind => ({
    message: (n, where) => `${plural(n, 'petite note ignorée', 'petites notes ignorées')}${inStaff(staff)}${where}.`,
  }),
  unreadable: (staff: string, reason: string): WarningKind => ({
    message: (_n, where) => `Mesure illisible remplacée par un silence${inStaff(staff)}${where} : ${reason}.`,
  }),
  overfull: (staff: string): WarningKind => ({
    message: (n, where) =>
      `Mesure trop pleine${inStaff(staff)}${where} : ${plural(n, 'note ou silence coupé', 'notes ou silences coupés')} en fin de mesure.`,
  }),
  incomplete: (): WarningKind => ({
    message: (_n, where) => `Mesure incomplète complétée par des silences${where}.`,
  }),
  pickup: (): WarningKind => ({
    message: () => 'Levée complétée par des silences au début de la mesure 1.',
  }),
  dynamicSnapped: (staff: string): WarningKind => ({
    message: (n, where) =>
      `${plural(n, 'nuance ou soufflet déplacé', 'nuances ou soufflets déplacés')} sur l’attaque précédente${inStaff(staff)}${where}.`,
  }),
  unknownDynamic: (mark: string): WarningKind => ({
    message: (n, where) => `Nuance « ${mark} » non prise en charge, ignorée (${n}×)${where}.`,
  }),
  approximatedDynamic: (mark: string, as: string): WarningKind => ({
    message: (n, where) => `Nuance « ${mark} » écrite « ${as} » (${n}×)${where}.`,
  }),
  openWedge: (staff: string): WarningKind => ({
    message: (n, where) =>
      `${plural(n, 'soufflet sans fin ignoré', 'soufflets sans fin ignorés')}${inStaff(staff)}${where}.`,
  }),
  unsupportedNotation: (name: string): WarningKind => ({
    message: (n, where) => `${name} : non pris en charge, ignoré (${n}×)${where}.`,
  }),
  ignoredText: (): WarningKind => ({
    message: (n) =>
      `${plural(n, 'texte, indication de tempo ou repère ignoré', 'textes, indications de tempo ou repères ignorés')}.`,
  }),
  repeats: (): WarningKind => ({
    message: (_n, where) => `Reprises et fins alternatives ignorées${where} : la partition est lue d’un seul tenant.`,
  }),
  lyrics: (): WarningKind => ({ message: (n) => `Paroles ignorées (${plural(n, 'syllabe', 'syllabes')}).` }),
  clefChange: (staff: string): WarningKind => ({
    message: (_n, where) => `Changement de clé ignoré${inStaff(staff)}${where} : une seule clé par portée.`,
  }),
  octaveClef: (staff: string): WarningKind => ({
    message: () => `Clé à l’octave de « ${staff} » écrite sans l’octave (les hauteurs réelles sont gardées).`,
  }),
  unknownClef: (staff: string): WarningKind => ({
    message: () => `Clé de « ${staff} » non prise en charge, remplacée par la clé habituelle de l’instrument.`,
  }),
  transposing: (staff: string): WarningKind => ({
    message: () => `« ${staff} » est un instrument transpositeur : la partie est écrite en sons réels.`,
  }),
  unknownInstrument: (staff: string, as: string): WarningKind => ({
    message: () =>
      `Instrument « ${staff} » inconnu de BrainToMiouze : la portée garde son nom, mais elle est jouée et vérifiée comme ${as}.`,
  }),
  asPiano: (staff: string): WarningKind => ({
    message: () => `« ${staff} » a plusieurs portées : importé comme un piano (main droite, main gauche).`,
  }),
  extraStaves: (staff: string, count: number): WarningKind => ({
    message: () => `« ${staff} » a ${count} portées : seules les deux premières sont gardées.`,
  }),
  addedLeftHand: (staff: string): WarningKind => ({
    message: () => `« ${staff} » n’avait qu’une portée : main gauche vide ajoutée.`,
  }),
  keyMismatch: (): WarningKind => ({
    message: (_n, where) =>
      `Armures ou chiffrages différents selon les parties${where} : ceux de la première partie sont gardés.`,
  }),
  keyMode: (mode: string): WarningKind => ({
    message: (_n, where) => `Mode « ${mode} » lu comme majeur${where}.`,
  }),
  time: (what: string): WarningKind => ({ message: (_n, where) => `${what}${where}.` }),
  microtone: (): WarningKind => ({
    message: (n, where) => `${plural(n, 'quart de ton arrondi', 'quarts de ton arrondis')} au demi-ton${where}.`,
  }),
  percussion: (staff: string): WarningKind => ({
    message: () =>
      `« ${staff} » : notes sans hauteur (percussions) écrites à la hauteur de leur position sur la portée.`,
  }),
  slurDropped: (staff: string): WarningKind => ({
    message: (n, where) =>
      `${plural(n, 'liaison ignorée', 'liaisons ignorées')}${inStaff(staff)}${where} (note de départ ou d’arrivée absente).`,
  }),
  chordedVoices: (staff: string): WarningKind => ({
    message: (n, where) =>
      `${plural(n, 'note superposée', 'notes superposées')} dans une même voix ignorée${n > 1 ? 's' : ''}${inStaff(staff)}${where}.`,
  }),
}
