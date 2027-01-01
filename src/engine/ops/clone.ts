/** Copies of events with new ids, for the operations that write the same music elsewhere (double, paste). */
import { restValuesToFill } from '../measure'
import { type Fraction, ZERO } from '../model/fraction'
import { newId } from '../model/ids'
import { transposeOctaves } from '../model/pitch'
import type { Event, Score, TupletRef } from '../model/types'

/**
 * Clones events with new ids, an octave shift if asked; the notes of a tuplet stay together. `ids` gives
 * the new id of each event copied, for the slurs and the trill lines.
 */
export class Cloner {
  readonly ids = new Map<string, string>()
  private readonly tuplets = new Map<string, TupletRef>()

  constructor(
    private readonly score: Score,
    private readonly octaves: number,
  ) {}

  event(event: Event): Event {
    let tuplet: TupletRef | undefined
    if (event.tuplet) {
      tuplet = this.tuplets.get(event.tuplet.id) ?? { ...event.tuplet, id: newId(this.score, 't') }
      this.tuplets.set(event.tuplet.id, tuplet)
    }
    const base = { id: newId(this.score, 'e'), value: event.value, dots: event.dots, ...(tuplet ? { tuplet } : {}) }
    this.ids.set(event.id, base.id)
    if (event.kind === 'rest') return { kind: 'rest', ...base }
    return {
      kind: 'note',
      ...base,
      heads: event.heads.map((head) => ({
        id: newId(this.score, 'n'),
        pitch: transposeOctaves(head.pitch, this.octaves),
        tieToNext: head.tieToNext,
      })),
      articulations: [...event.articulations],
      ...(event.ornament
        ? {
            ornament:
              event.ornament.type === 'trill'
                ? {
                    type: 'trill' as const,
                    ...(event.ornament.auxiliary
                      ? { auxiliary: transposeOctaves(event.ornament.auxiliary, this.octaves) }
                      : {}),
                    ...(event.ornament.lineEnd ? { lineEnd: event.ornament.lineEnd } : {}),
                  }
                : { ...event.ornament },
          }
        : {}),
      ...(event.tremolo ? { tremolo: event.tremolo } : {}),
      ...(event.graces
        ? { graces: event.graces.map((grace) => ({ pitch: transposeOctaves(grace.pitch, this.octaves) })) }
        : {}),
    }
  }

  /** Trill lines point to the copied events, or are dropped when their end was not copied. */
  fixTrillLines(events: Event[]): void {
    for (const event of events) {
      if (event.kind !== 'note' || event.ornament?.type !== 'trill' || !event.ornament.lineEnd) continue
      const mapped = this.ids.get(event.ornament.lineEnd)
      if (mapped) event.ornament.lineEnd = mapped
      else delete event.ornament.lineEnd
    }
  }
}

/** A whole-measure rest written out as plain rests (same id), to go elsewhere; any other event as it is. */
export function writtenOut(event: Event, measureLength: Fraction): Event[] {
  if (event.kind !== 'rest' || !event.fullMeasure) return [event]
  return restValuesToFill(ZERO, measureLength).map((value) => ({
    kind: 'rest',
    id: event.id,
    value,
    dots: 0,
    ...(event.hidden ? { hidden: true } : {}),
  }))
}
