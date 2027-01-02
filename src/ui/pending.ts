import type { ToolCallLog } from '../agent/agent'
import type { BeatClock } from '../audio/input'

/** A question asked by the agent (ask_user), waiting for the user's choice. */
export interface PendingQuestion {
  question: string
  choices: string[]
  answer: (choice: string | undefined) => void
}

/** The command being run, shown at the end of the history. */
export interface PendingCommand {
  command: string
  /** Date.now() when the command was sent, for the elapsed time shown while it runs. */
  startedAt: number
  calls: ToolCallLog[]
  /** Done by fixed rules, without the model. */
  direct?: boolean
  notice?: string
  question?: PendingQuestion
}

/** A recording in progress, shown in the command bar. */
export interface RecordingView {
  /** starting: opening the microphone; waiting: recorded, the agent has not asked for it yet. */
  phase: 'starting' | 'count-in' | 'recording' | 'waiting' | 'analyzing'
  seconds: number
  onsets: number
  /** Input level, 0..1. */
  level: number
  /** Part of a command (record_audio or anticipated), or started with the record button. */
  forAgent: boolean
  /** After a count-in: the beats, for the visual marker. */
  beat?: BeatClock
  /** A take on the MIDI keyboard: notes counted instead of onsets, nothing to analyze. */
  midi?: boolean
}
