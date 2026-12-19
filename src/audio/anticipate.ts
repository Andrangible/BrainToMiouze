/**
 * Does a command announce music that the user is about to play? Two uses, from one list of phrases
 * (`TRIGGERS`, also shown in the settings):
 * - anticipation: the app starts recording as soon as the command is sent, instead of waiting for the
 *   model to ask (record_audio); the model still decides, and an unused recording is dropped;
 * - relay: a dictated phrase that ends with one of them ("transcris ceci") hands the microphone over
 *   to the music, then back to the dictation for the rest of the command.
 * Local and cheap, like « annule ».
 */

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z' ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

export interface Trigger {
  /** As shown in the settings. */
  label: string
  /** On the normalized text (no accents, lower case). */
  pattern: RegExp
  /**
   * deictic: points at music ("ce motif"), which a selection or a recording just made can also mean;
   * playing: says that the user will play ("je vais jouer", "écoute").
   */
  kind: 'deictic' | 'playing'
  /** Only at the end of a dictated phrase (relay), never inside a command: "ça" is too common. */
  endOnly?: boolean
}

const PLAY_VERBS = 'jouer|chanter|taper|fredonner|siffler'
/** Not after an auxiliary or "déjà": "enregistré", without its accent, reads like "enregistre". */
const NOT_DONE = "(?<!\\b(?:ai|as|a|avons|avez|ont|deja|ete|est|j'ai|l'ai|l'a|m'a|t'a)\\s)"
const PLAYED_VERBS = 'joue|chante|tape|fredonne|siffle'
/**
 * Not before a clause that says the music was already played: "ces notes que je viens de jouer", "ce
 * motif que j'ai joué", "ces notes jouées" point at a take made before (« Test O & F », 18 Dec.).
 */
const ALREADY_PLAYED =
  "(?!\\s+(?:(?:que|qu')\\s?(?:je viens|j'?\\s?ai|on vient|on a|tu viens|tu as|vous venez|vous avez|nous venons|nous avons)\\b|deja\\b|(?:joue|chante|tape|fredonne|siffle|enregistre)(?:e|es|s)?\\b))"

export const TRIGGERS: readonly Trigger[] = [
  { label: '« ceci »', pattern: /\bceci\b/, kind: 'deictic' },
  {
    label: '« ça », « cela » (en fin de phrase, sans sélection)',
    pattern: /\b(ca|cela)\b/,
    kind: 'deictic',
    endOnly: true,
  },
  {
    // "ça" inside a command is too common ("double ça aux altos", "mets ça staccato"), but after a verb
    // that writes music, without a selection or a recording just made, it can only be music to come.
    label: '« transcris ça », « ajoute ça », « insère ça », « écris ça »… (sans sélection)',
    pattern:
      /\b(transcri[st]?|transcrire|transcrivez|note|notez|noter|ecris|ecrit|ecrire|ecrivez|ajoute|ajoutez|ajouter|insere|inserez|inserer|place|placez|placer)\s+(moi\s+)?(ca|cela)\b/,
    kind: 'deictic',
  },
  {
    label: '« ce motif », « ces notes », « ce rythme », « ces accords », « cette mélodie », « ce thème »…',
    pattern: new RegExp(
      `\\b(ce|cet|cette|ces|this|these)\\s+(motif|melodie|phrase|theme|rythme|notes?|accords?|passage|riff|air|melody|rhythm|chords?|tune)\\b${ALREADY_PLAYED}`,
    ),
    kind: 'deictic',
  },
  {
    // Music to come, whatever is selected: "applique le rythme suivant" applies it to the selection.
    label: '« le rythme suivant », « les notes suivantes », « le motif qui suit »…',
    pattern:
      /\b(motifs?|melodies?|phrases?|themes?|rythmes?|notes?|accords?|passages?|riffs?|airs?)\s+(suivante?s?|qui suit|qui suivent)\b|\bthe following\s+(notes?|melody|rhythm|chords?|tune|motifs?|phrases?)\b/,
    kind: 'playing',
  },
  {
    label: '« écoute », « écoutez », « enregistre »',
    // Not the past participle: "transcris ce que j'ai enregistré" means the take already made (18 Dec.).
    pattern: new RegExp(`\\b(ecoute|ecoutez|listen|record)\\b|${NOT_DONE}\\benregistrer?\\b`),
    kind: 'playing',
  },
  {
    label: '« je vais jouer / chanter / taper / fredonner » (aussi « je vais te… »)',
    pattern: new RegExp(`\\bje (vais )?(te |vous )?(${PLAY_VERBS})\\b`),
    kind: 'playing',
  },
  {
    label: '« ce que je joue / chante / tape / fredonne »',
    pattern: new RegExp(`\\b(ce que je (vais )?(${PLAYED_VERBS}|${PLAY_VERBS})|what i (play|sing|tap|hum))\\b`),
    kind: 'playing',
  },
]

export interface AnticipationContext {
  /** The user selected notes: "ce motif" may mean them. */
  hasSelection: boolean
  /** The user just recorded something: "ces notes" means it. */
  justRecorded: boolean
}

/** After a recording, only an explicit announcement asks for a new one. */
const EXPLICIT = new RegExp(`\\b(je vais|ecoute|suivante?s?|qui suit|following)\\b|${NOT_DONE}\\benregistre\\b`)

/** Whether a trigger announces music to come in this context. */
function announces(trigger: Trigger, text: string, context: AnticipationContext): boolean {
  if (trigger.kind === 'deictic') return !context.hasSelection && !context.justRecorded
  // After a recording, only an explicit announcement ("je vais…", "écoute", "suivant") asks for a new one.
  return !context.justRecorded || EXPLICIT.test(text)
}

/** A sent command announces music: anticipation starts recording at once. */
export function expectsRecording(command: string, context: AnticipationContext): boolean {
  const text = normalize(command)
  return TRIGGERS.some((trigger) => !trigger.endOnly && trigger.pattern.test(text) && announces(trigger, text, context))
}

/** Hesitations, when the recognizer writes them: "transcris ceci euh" still ends with "ceci". */
const FILLERS = /(?:\s+(?:euh+|heu+|hum+|hm+|bah|ben|eh|hein|um+|uh+))+$/

/** A dictated phrase ends with an announcement of music: the relay hands the microphone to the music. */
export function endsWithTrigger(phrase: string, context: AnticipationContext): boolean {
  const text = ` ${normalize(phrase)}`.replace(FILLERS, '').trim()
  return TRIGGERS.some((trigger) => {
    const atEnd = new RegExp(`(?:${trigger.pattern.source})$`)
    return atEnd.test(text) && announces(trigger, text, context)
  })
}

/**
 * The relay started too early: the recognizer's last words (`final`, given when the dictation was
 * stopped to hand over) go on after the announcement ("transcris ceci" → "transcris ceci à partir
 * de"). The person was still speaking: the music has not started yet.
 */
export function relayOverrun(before: string, final: string, context: AnticipationContext): boolean {
  const words = (text: string) => ` ${normalize(text)}`.replace(FILLERS, '').trim().split(' ').filter(Boolean)
  return words(final).length > words(before).length && !endsWithTrigger(final, context)
}

/** Where the music was played in a relayed command, as the model and the history read it. */
export const PLAYED_MARK = '(musique jouée)'

/** The command sent after a relay: the dictated words around the music. */
export function relayedCommand(before: string, after: string): string {
  return [before.trim(), PLAYED_MARK, after.trim()].filter(Boolean).join(' ')
}
