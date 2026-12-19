import { describe, expect, it } from 'vitest'
import { matchChoice } from './choice'
import { webSpeechInput, type SpeechInputHandlers } from './input'
import { speechText, webSpeechOutput } from './output'

/** A fake SpeechRecognition: the test drives it with `hear` and `end`. */
function fakeRecognition() {
  const instances: FakeRecognition[] = []
  class FakeRecognition {
    lang = ''
    continuous = true
    interimResults = false
    maxAlternatives = 0
    started = false
    aborted = false
    onresult: ((event: unknown) => void) | null = null
    onerror: ((event: { error: string }) => void) | null = null
    onend: (() => void) | null = null
    constructor() {
      instances.push(this)
    }
    start() {
      this.started = true
    }
    stop() {
      this.onend?.()
    }
    abort() {
      this.aborted = true
      this.onerror?.({ error: 'aborted' })
      this.onend?.()
    }
    /** Each part: its readings (best first, separated by "|"), final or not. */
    hear(parts: [string, boolean][]) {
      const results = parts.map(([readings, isFinal]) =>
        Object.assign(
          readings.split('|').map((transcript) => ({ transcript })),
          { isFinal },
        ),
      )
      this.onresult?.({ results })
    }
  }
  return { scope: { webkitSpeechRecognition: FakeRecognition }, instances }
}

function recorder() {
  const log: string[] = []
  const handlers: SpeechInputHandlers = {
    onInterim: (text) => log.push(`interim:${text}`),
    onFinal: (text, alternatives) =>
      log.push(alternatives.length ? `final:${text} [${alternatives.join(' / ')}]` : `final:${text}`),
    onEnd: () => log.push('end'),
    onError: (message) => log.push(`error:${message}`),
  }
  return { log, handlers }
}

describe('speech input', () => {
  it('is undefined where the browser has no speech recognition', () => {
    expect(webSpeechInput('fr-FR', {})).toBeUndefined()
  })

  it('listens to one phrase in French, shows it as it comes, then gives it once', () => {
    const { scope, instances } = fakeRecognition()
    const input = webSpeechInput('fr-FR', scope)!
    const { log, handlers } = recorder()
    input.start(handlers)
    const recognition = instances[0]
    expect(recognition).toMatchObject({ lang: 'fr-FR', continuous: false, interimResults: true, started: true })
    recognition.hear([['violoncelles mesure', false]])
    recognition.hear([['violoncelles  mesure 4 ', true]])
    recognition.onend?.()
    expect(log).toEqual(['interim:violoncelles mesure', 'final:violoncelles mesure 4', 'end'])
  })

  it('asks for several readings and gives the others with the phrase, without duplicates', () => {
    const { scope, instances } = fakeRecognition()
    const input = webSpeechInput('fr-FR', scope)!
    const { log, handlers } = recorder()
    input.start(handlers)
    expect(instances[0].maxAlternatives).toBe(4)
    instances[0].hear([
      ["family d'écart|fa mi bécarre|Family d'écart", true],
      ['en noires|en noir', true],
    ])
    instances[0].onend?.()
    expect(log).toEqual(["final:family d'écart en noires [fa mi bécarre en noir]", 'end'])
  })

  it('goes on through silences in continuous mode, until stop()', () => {
    const { scope, instances } = fakeRecognition()
    const input = webSpeechInput('fr-FR', scope)!
    const { log, handlers } = recorder()
    input.start(handlers, { continuous: true })
    expect(instances[0].continuous).toBe(true)
    instances[0].hear([['fa mi bécarre', true]])
    // A silence: Chrome reports no-speech and ends the recognition; a new one picks up the phrase.
    instances[0].onerror?.({ error: 'no-speech' })
    instances[0].onend?.()
    expect(instances).toHaveLength(2)
    instances[1].hear([['ré en noires|raie en noires', false]])
    input.stop()
    expect(log).toEqual([
      'interim:fa mi bécarre',
      'interim:fa mi bécarre ré en noires',
      'final:fa mi bécarre ré en noires [fa mi bécarre raie en noires]',
      'end',
    ])
  })

  it('drops the growing readings that Chrome under Android adds as new results in continuous mode', () => {
    const { scope, instances } = fakeRecognition()
    const input = webSpeechInput('fr-FR', scope)!
    const { log, handlers } = recorder()
    input.start(handlers, { continuous: true })
    instances[0].hear([
      ['mesure', true],
      ['mesure 14', true],
      ['mesure 14 ça va tout dans la même voie', true],
      ['mesure 14 ça va tout dans la même voix à la main droite', false],
    ])
    input.stop()
    expect(log).toEqual([
      'interim:mesure 14 ça va tout dans la même voix à la main droite',
      'final:mesure 14 ça va tout dans la même voix à la main droite',
      'end',
    ])
    // On a computer, the results of a phrase follow one another and are all kept.
    const other = recorder()
    input.start(other.handlers, { continuous: true })
    instances[1].hear([
      ['mesure 3 en croches', true],
      ['mesure 4 en noires', false],
    ])
    input.stop()
    expect(other.log[0]).toBe('interim:mesure 3 en croches mesure 4 en noires')
  })

  it('keeps what was heard when listening is stopped before the end of the phrase', () => {
    const { scope, instances } = fakeRecognition()
    const input = webSpeechInput('fr-FR', scope)!
    const { log, handlers } = recorder()
    input.start(handlers)
    instances[0].hear([['annule', false]])
    input.stop()
    expect(log).toEqual(['interim:annule', 'final:annule', 'end'])
  })

  it('explains errors in French and stays silent when a new phrase cancels the previous one', () => {
    const { scope, instances } = fakeRecognition()
    const input = webSpeechInput('fr-FR', scope)!
    const first = recorder()
    input.start(first.handlers)
    const second = recorder()
    input.start(second.handlers)
    expect(instances[0].aborted).toBe(true)
    expect(first.log).toEqual([])
    instances[1].onerror?.({ error: 'not-allowed' })
    instances[1].onend?.()
    expect(second.log).toEqual(['error:Micro refusé : autorisez-le pour ce site dans le navigateur.', 'end'])
  })
})

describe('speech output', () => {
  it('reads summaries without markdown, with dynamics and note names spelled out', () => {
    expect(speechText('J’ai ajouté une nuance *p* (piano) au début de la **mesure 1**.')).toBe(
      'J’ai ajouté une nuance piano au début de la mesure 1.',
    )
    expect(speechText('Arpèges do3–mib3–sol3, m. 2 ; trille sur fa#5 vers sol, si♭ à l’armure')).toBe(
      'Arpèges do 3, mi bémol 3, sol 3, mesure 2 ; trille sur fa dièse 5 vers sol, si bémol à l’armure.',
    )
    expect(speechText('Voici deux idées :\n\n1. **Hautbois :** une mélodie\n- la conclusion')).toBe(
      'Voici deux idées : 1. Hautbois : une mélodie. la conclusion.',
    )
    // « la » and « si » alone stay words.
    expect(speechText('si vous voulez la flûte')).toBe('si vous voulez la flûte.')
  })

  it('speaks in French with a French voice and cuts the previous reply', () => {
    const calls: string[] = []
    class Utterance {
      lang = ''
      voice: unknown
      constructor(readonly text: string) {}
    }
    const scope = {
      SpeechSynthesisUtterance: Utterance,
      speechSynthesis: {
        speak: (u: Utterance) => calls.push(`speak:${u.lang}:${(u.voice as { lang: string })?.lang}:${u.text}`),
        cancel: () => calls.push('cancel'),
        getVoices: () => [{ lang: 'en-US' }, { lang: 'fr-CA' }],
      },
    }
    webSpeechOutput('fr-FR', scope)!.speak('Nuance *f* ajoutée.')
    expect(calls).toEqual(['cancel', 'speak:fr-FR:fr-CA:Nuance forte ajoutée.'])
    expect(webSpeechOutput('fr-FR', {})).toBeUndefined()
  })
})

describe('spoken answers to a question', () => {
  const choices = ['Une mélodie à la flûte', 'Un contrechant au hautbois', 'Un accord final']

  it('understands ordinals and numbers', () => {
    for (const [spoken, index] of [
      ['la deuxième', 1],
      ['Le premier choix.', 0],
      ['choix 3', 2],
      ['numéro deux', 1],
      ["c'est la troisième", 2],
      ['la dernière', 2],
      ['un', 0],
    ] as const) {
      expect(matchChoice(spoken, choices), spoken).toEqual({ kind: 'choice', choice: choices[index] })
    }
  })

  it('understands the words of a choice before ordinals', () => {
    expect(matchChoice('un accord final', choices)).toEqual({ kind: 'choice', choice: 'Un accord final' })
    expect(matchChoice('le contrechant', choices)).toEqual({ kind: 'choice', choice: 'Un contrechant au hautbois' })
  })

  it('skips, or gives up when unclear', () => {
    expect(matchChoice('ignorer', choices)).toEqual({ kind: 'skip' })
    expect(matchChoice('la cinquième', choices)).toBeUndefined()
    expect(matchChoice('quatre', choices)).toBeUndefined()
    expect(matchChoice('quelque chose de doux', choices)).toBeUndefined()
  })
})
