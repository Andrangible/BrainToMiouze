/**
 * What Claude must know to write in a score from a conversation: the notation rules of the app's own
 * agent, minus what belongs to the app (its command loop, its microphone, the other readings of a dictation). Taken from the
 * system prompt rather than copied, so that a rule corrected there is corrected here too.
 */
import { SYSTEM_PROMPT } from '../agent/prompt'
import { VIEW_LEGEND } from '../engine/scoreView'

/** Sections of the system prompt that only make sense inside the app. */
const APP_ONLY = ['How to work']

/** The app's recognizer gives several readings; a command dictated to Claude comes with its text only. */
const OTHER_READINGS = / The message may also list other readings heard by the recognizer: use them to choose\./

/** The app's own tools that a conversation replaces: its question buttons and its microphone. */
export function forConversation(text: string): string {
  return text
    .split('\n')
    .filter((line) => !line.includes('record_audio'))
    .join('\n')
    .replace(OTHER_READINGS, '')
    .replace(/\bcall ask_user\b/g, 'ask in the conversation')
    .replace(/\b(?:with|by|through) ask_user\b/g, 'in the conversation')
    .replace(/\bask_user\b/g, 'a question in the conversation')
}

/** The system prompt cut into its titled sections; the introduction comes first, without a title. */
export function promptSections(prompt = SYSTEM_PROMPT): { title: string; text: string }[] {
  return prompt.split(/\n\n+/).map((block) => {
    const [first, ...rest] = block.split('\n')
    const titled = rest.length > 0 && !first.startsWith('-') && !/[.:]$/.test(first)
    return titled ? { title: first, text: rest.join('\n') } : { title: '', text: block }
  })
}

const WORKFLOW = `How to work
- For each request of the user, call start_command with the score's file and their words, then the editing tools. Everything done until the next start_command is one step of the history: undo takes it back in one go.
- The engine checks every call and writes the file after each one. When a tool returns an error, nothing was changed: read it, fix the arguments and call again.
- Other conversations share this server: another score may have been opened since your last message. The editing tools work on the file of the last start_command, so never edit without calling it first.
- Never write MusicXML or edit the .btm file yourself: the engine is the only thing that changes a score.
- Note ids (n12, e5) come from get_score_view on a few measures, or from the current selection.
- When the change is finished, call show_score once, then say in one or two sentences, in the user's language, what you did and the defaults you chose (octave, position, rhythm, staff).
- The user may click notes in the displayed score: their selection then comes with the next message. "Ça", "cette note", "ces notes" mean it.
- "Captures" (c1, c2…) are takes the user played or sang in the BrainToMiouze app. They can be written again with insert_capture or apply_rhythm. Nothing can be recorded from here: a new take is made in the app.`

export function notationGuide(): string {
  const sections = promptSections().filter((section) => section.title && !APP_ONLY.includes(section.title))
  return [
    WORKFLOW,
    ...sections.map((section) => `${section.title}\n${forConversation(section.text)}`),
    `Score view\n${VIEW_LEGEND}`,
  ].join('\n\n')
}

/** Sent when the server connects. Claude Code cuts it at 2 KB: only the way in, the rest is in the guide. */
export const INSTRUCTIONS =
  'BrainToMiouze writes music notation. Scores are .btm files in one folder of this computer, the same files as in the ' +
  'BrainToMiouze app. Open one with open_score (or create_score), and read get_notation_guide once before the first ' +
  'change: it says how pitches, defaults, voices and piano staves work. For each request, call start_command, then the ' +
  'editing tools, then show_score. Never edit a .btm file or write MusicXML yourself.'
