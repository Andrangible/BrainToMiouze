/**
 * Does a command announce music that the user is about to play? Then the app starts recording as
 * soon as the command is sent, instead of waiting for the model to ask (record_audio): the model
 * still decides, and an unused recording is dropped. Local and cheap, like « annule ».
 */

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z' ]/g, ' ')
    .replace(/\s+/g, ' ')

/** Words that point at music to come: "ce motif", "ces notes"… (a selection can also be meant). */
const DEICTIC =
  /\b(ce|cet|cette|ces|this|these)\s+(motif|melodie|phrase|theme|rythme|notes?|accords?|passage|riff|air|melody|rhythm|chords?|tune)\b/

/** Words that say the user will play: "je vais jouer", "écoute", "ce que je chante"… */
const PLAYING =
  /\b(ce que je (vais )?(joue|jouer|chante|chanter|tape|taper|fredonne|fredonner|siffle|siffler)|je (vais )?(te |vous )?(jouer|chanter|taper|fredonner|siffler)|ecoute|ecoutez|enregistre|enregistrer|what i (play|sing|tap|hum)|listen|record)\b/

export interface AnticipationContext {
  /** The user selected notes: "ce motif" may mean them. */
  hasSelection: boolean
  /** The user just recorded something: "ces notes" means it. */
  justRecorded: boolean
}

export function expectsRecording(command: string, context: AnticipationContext): boolean {
  const text = normalize(command)
  if (PLAYING.test(text)) return !context.justRecorded || /\b(je vais|ecoute|enregistre)/.test(text)
  if (DEICTIC.test(text)) return !context.hasSelection && !context.justRecorded
  return false
}
