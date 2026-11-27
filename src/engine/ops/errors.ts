/**
 * Error raised by an engine operation when its parameters cannot be applied. The message is meant
 * for the LLM: it names the staff, the measure and the reason, so that the call can be corrected.
 */
export class EngineError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EngineError'
  }
}

/** What an operation reports back. */
export interface OpResult {
  /** Ids of the elements written or modified (note heads, rests, staves). */
  changedIds: string[]
  /** Non-blocking remarks, such as notes outside the instrument range. */
  warnings: string[]
  /** One-line English description of what was done, for the tool result and logs. */
  summary: string
}
