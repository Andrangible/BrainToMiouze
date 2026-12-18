import { describe, expect, it } from 'vitest'
import { performance } from '../engine/capture/performance'
import { endsWithTrigger, expectsRecording, relayedCommand, relayOverrun, TRIGGERS } from './anticipate'
import { MANUAL_MONITOR, RecordingMonitor } from './monitor'
import { synthesize } from './synth'

/** Feeds audio in 2048-sample chunks and returns when and how the monitor decided. */
function follow(audio: Float32Array, rate = 22050, options = { endSilence: 2, maxSeconds: 30, waitSeconds: 5 }) {
  const monitor = new RecordingMonitor(rate, options)
  for (let offset = 0; offset < audio.length; offset += 2048) {
    monitor.push(audio.subarray(offset, offset + 2048))
    const decision = monitor.decide()
    if (decision !== 'continue') return { decision, at: monitor.status.seconds, onsets: monitor.status.onsets }
  }
  return { decision: 'continue', at: monitor.status.seconds, onsets: monitor.status.onsets }
}

describe('RecordingMonitor', () => {
  it('stops two seconds after the last note', () => {
    const played = performance('C4q D4q E4q F4h', { start: 1 })
    const audio = synthesize(played, { timbre: 'piano', tail: 6 })
    const last = played.notes.at(-1)!.start
    const result = follow(audio)
    expect(result.decision).toBe('finish')
    expect(result.onsets).toBe(4)
    expect(result.at).toBeGreaterThan(last + 2)
    expect(result.at).toBeLessThan(last + 4.2)
  })

  it('counts the end silence from the release of a held note, not from its attack', () => {
    // André's take (relay, 1.2 s): a half note held for 1.2 s, released, then the phrase went on.
    const played = performance('G4e A4e B4h rq C5q', { start: 0.5 })
    const audio = synthesize(played, { timbre: 'piano', tail: 4 })
    const result = follow(audio, 22050, { endSilence: 1.2, maxSeconds: 30, waitSeconds: 5 })
    expect(result).toMatchObject({ decision: 'finish', onsets: 4 })
    const release = played.notes.at(-1)!.start + played.notes.at(-1)!.duration
    expect(result.at).toBeGreaterThan(release + 1.2)
    expect(result.at).toBeLessThan(release + 1.8)
  })

  it('stops after taps in a noisy room, whose first frames are digital silence', () => {
    // A microphone without noise suppression in a room with a fan: the noise stays above -50 dBFS,
    // and the first chunks of a starting microphone are zeros. A floor taken on one frame made it all "loud".
    const played = performance('xq xe xe xq xq', { start: 1 })
    const taps = synthesize(played, { timbre: 'taps', tail: 10, noiseDb: -40 })
    const audio = new Float32Array(taps.length + 4096)
    audio.set(taps, 4096)
    const last = played.notes.at(-1)!.start + 4096 / 22050
    const result = follow(audio)
    // The noise starting after the zeros is one more onset.
    expect(result.decision).toBe('finish')
    expect(result.onsets).toBeGreaterThanOrEqual(5)
    expect(result.at).toBeGreaterThan(last + 2)
    expect(result.at).toBeLessThan(last + 3)
  })

  it('gives up when nothing is played', () => {
    expect(follow(new Float32Array(22050 * 8))).toMatchObject({ decision: 'nothing' })
  })

  it('waits while a long note is sung', () => {
    const audio = synthesize(performance('G4w G4w', { legato: 1 }), { timbre: 'voice', tail: 5 })
    const result = follow(audio)
    expect(result.decision).toBe('finish')
    expect(result.at).toBeGreaterThan(5)
  })

  it('in manual mode, goes on through silences until the limit', () => {
    const audio = synthesize(performance('C4q D4q E4q F4h', { start: 1 }), { timbre: 'piano', tail: 12 })
    expect(follow(audio, 22050, MANUAL_MONITOR)).toMatchObject({ decision: 'continue', onsets: 4 })
    expect(follow(audio, 22050, { ...MANUAL_MONITOR, maxSeconds: 10 })).toMatchObject({ decision: 'finish' })
    expect(follow(new Float32Array(22050 * 8), 22050, { ...MANUAL_MONITOR, maxSeconds: 6 })).toMatchObject({
      decision: 'nothing',
    })
  })
})

describe('expectsRecording', () => {
  const none = { hasSelection: false, justRecorded: false }

  it.each([
    ['insère ce motif à la mesure 33 au violon', none, true],
    ['écoute', none, true],
    ['je vais te chanter la mélodie', none, true],
    ['mets ce que je joue à la flûte', none, true],
    ['applique ce rythme aux violoncelles', none, true],
    ['double ce motif aux altos', { hasSelection: true, justRecorded: false }, false],
    ['transcris ces notes en croches', { hasSelection: false, justRecorded: true }, false],
    ['écoute je vais jouer un autre motif', { hasSelection: false, justRecorded: true }, true],
    ['violoncelles arpèges do mi bémol sol en triolets', none, false],
    ['ajoute ça après les croches de la mesure 6', none, true],
    ['transcrit ça à la flûte', none, true],
    ['transcris-moi ça au piano', none, true],
    ['ajoute ça après les croches de la mesure 6', { hasSelection: true, justRecorded: false }, false],
    ['ajoute ça aux altos', { hasSelection: false, justRecorded: true }, false],
    ['double ça aux altos', none, false],
    ['mets ça staccato', none, false],
    ['ajoute un piano', none, false],
    // André, 8 Dec.
    ['applique le rythme suivant', none, true],
    ['ajoute les notes suivantes au piano, mesure 8', none, true],
    ['applique le rythme suivant', { hasSelection: true, justRecorded: false }, true],
    ['transcris la mélodie qui suit à la flûte', none, true],
    ['ajoute les accords suivants', { hasSelection: false, justRecorded: true }, true],
    ['transpose les notes de la mesure suivante', none, false],
    // André, 18 Dec.: the take already made, then a correction played after the command.
    ["transcrit ce que j'ai enregistré mais attention il y a un bon ralentando à la fin", none, false],
    ["transcrit ce que j'ai enregistré", { hasSelection: false, justRecorded: true }, false],
    ["non la prise je l'ai déjà enregistrée avant", none, false],
    ['enregistre la suite', none, true],
    ['au début de la pièce les motifs suivants doivent être dans la même voix', none, true],
    ['les phrases suivantes à la flûte', none, true],
    // The notes just played, a command later (an undo between them).
    ['Au début de la pièce, ces notes que je viens de jouer doivent être à la même voix', none, false],
    ["ce motif que j'ai joué tout à l'heure, à la flûte", none, false],
    ['ces notes jouées avant à la main droite', none, false],
    ['ces accords déjà enregistrés', none, false],
    ['ces notes que je vais jouer à la flûte', none, true],
    ['ajoute ces notes à la flûte', none, true],
  ])('%s', (command, context, expected) => expect(expectsRecording(command, context)).toBe(expected))
})

describe('endsWithTrigger (relay)', () => {
  const none = { hasSelection: false, justRecorded: false }
  const selected = { hasSelection: true, justRecorded: false }

  it.each([
    ['transcris ceci', none, true],
    ['Transcris ceci', none, true],
    ['mets ça', none, true],
    ['mets ça', selected, false],
    ['insère ce motif', none, true],
    ['insère ce motif', selected, false],
    ['écoute', none, true],
    ['je vais te jouer', none, true],
    ['transcris ceci à la main gauche mesure 18', none, false],
    ['transcris ceci euh', none, true],
    ['transcris ceci euh hum', none, true],
    ['transcris ceci euh à', none, false],
    ['applique le rythme suivant', none, true],
    ['ajoute les notes suivantes euh', selected, true],
    ['ajoute les notes suivantes au piano mesure 8', none, false],
    ['transcrit ces notes au piano mesure 12', none, false],
    ['double ça aux altos', none, false],
    ['ajoute un piano', none, false],
  ])('%s', (phrase, context, expected) => expect(endsWithTrigger(phrase, context)).toBe(expected))

  it('sees that the person was still speaking when the relay handed over', () => {
    // André's session of 7 Dec: "transcrit ceci à partir de [la mesure 3]", handed over after "ceci".
    expect(relayOverrun('transcrit ceci', 'transcrit ceci à partir de', none)).toBe(true)
    expect(relayOverrun('transcrit ceci', 'transcrit ceci', none)).toBe(false)
    expect(relayOverrun('transcrit ceci', 'transcris ceci euh', none)).toBe(false)
    expect(relayOverrun('insère', 'insère ce motif', none)).toBe(false)
  })

  it('keeps "ça" for the end of a dictated phrase only', () => {
    expect(expectsRecording('mets ça à la flûte', none)).toBe(false)
    expect(expectsRecording('transcris ceci à la main gauche', none)).toBe(true)
  })

  it('assembles the command around the music, and lists the triggers for the settings', () => {
    expect(relayedCommand('transcris ceci', 'à la main gauche mesure 18')).toBe(
      'transcris ceci (musique jouée) à la main gauche mesure 18',
    )
    expect(relayedCommand('transcris ceci ', '')).toBe('transcris ceci (musique jouée)')
    expect(TRIGGERS.map((trigger) => trigger.label).join(' ')).toMatch(/ceci.*ça.*ce motif.*écoute.*je vais jouer/)
  })
})
