<script lang="ts">
  import { beatAt, type BeatPosition } from '../audio/beat'
  import type { BeatClock } from '../audio/input'

  // A dot per beat of the measure, lit in turn with the count-in clicks, the first one larger: during
  // the count-in and the recording, it shows the tempo without a click the microphone would hear.

  let { clock }: { clock: BeatClock } = $props()

  let position = $state<BeatPosition | undefined>()

  $effect(() => {
    const current = clock
    let frame = 0
    const tick = () => {
      const next = beatAt(current, performance.now())
      if (next?.index !== position?.index || next?.flash !== position?.flash) position = next
      frame = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(frame)
  })
</script>

<span
  class="beats"
  role="img"
  aria-label="Temps : {position ? `${position.beat} sur ${clock.beats}` : 'bientôt'}"
  data-testid="beat-marker"
  data-beat={position?.beat ?? 0}
  data-count-in={position?.countIn ?? true}
>
  {#each Array.from({ length: clock.beats }, (_, k) => k + 1) as beat (beat)}
    <span
      class="beat"
      class:downbeat={beat === 1}
      class:current={position?.beat === beat}
      class:flash={position?.beat === beat && position.flash}
    ></span>
  {/each}
  <!-- Its place stays reserved after the count-in, so that the dots do not move. -->
  <span class="count" aria-hidden="true">{position?.countIn ? position.beat : ''}</span>
</span>

<style>
  .beats {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .beat {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    border: 2px solid var(--border);
    background: transparent;
  }

  .beat.downbeat {
    width: 20px;
    height: 20px;
  }

  .beat.current {
    border-color: var(--accent);
  }

  .beat.flash {
    background: var(--accent);
  }

  .beat.downbeat.flash {
    background: var(--danger);
    border-color: var(--danger);
  }

  .count {
    display: inline-block;
    min-width: 1.2em;
    height: 1.2em;
    line-height: 1.2em;
    text-align: center;
    font-size: 1.2rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: var(--accent);
  }
</style>
