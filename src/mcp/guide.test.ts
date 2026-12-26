import { describe, expect, it } from 'vitest'
import { INSTRUCTIONS, notationGuide, promptSections } from './guide'

describe('notationGuide', () => {
  it('takes the notation rules of the app’s prompt, without what belongs to the app', () => {
    const titles = promptSections().map((section) => section.title)
    // A renamed or merged section of the prompt must be noticed here.
    for (const title of [
      'Dictated commands',
      'How to work',
      'Selection',
      'Pitch and rhythm vocabulary',
      'Defaults when the command does not say',
      'Several voices in one staff',
      'Chord symbols',
      'Captures',
      'Changing music already written',
    ])
      expect(titles).toContain(title)
    const guide = notationGuide()
    expect(guide).toContain('Defaults when the command does not say')
    expect(guide).toContain('start_command')
    expect(guide).not.toMatch(/ask_user|record_audio|heard by the recognizer|user message/)
    // A request can be dictated to Claude too: its recognizer makes the same mistakes on note names.
    expect(guide).toContain('"raie" for ré')
    expect(guide).toContain('compris : fa, mi bécarre')
  })

  it('keeps the instructions short enough for Claude Code', () => {
    expect(Buffer.byteLength(INSTRUCTIONS)).toBeLessThan(2048)
  })
})
