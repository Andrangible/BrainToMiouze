/** The open score as the view draws it: SVG pages by Verovio, notes to listen to, and a page for hosts without views. */
import { strToU8, zlibSync } from 'fflate'
import { toMusicXml } from '../engine/export/musicxml'
import type { Score } from '../engine/model/types'
import { playbackNotes } from '../playback/events'
import { renderMusicXml } from '../render/verovio'

/** Width of the drawing in CSS pixels; the view scales the SVG to its own width. */
const WIDTH = 900

export function drawScore(score: Score): Promise<string[]> {
  if (score.staves.length === 0) return Promise.resolve([])
  return renderMusicXml(toMusicXml(score, { showHidden: true, noDegrees: true }), { width: WIDTH })
}

/** First page (from 0) that shows one of these elements; the last page when none does. */
export function pageOf(pages: string[], ids: string[]): number {
  const found = pages.findIndex((page) => ids.some((id) => page.includes(`id="${id}"`)))
  return found >= 0 ? found : 0
}

/** A page weighs some hundred KB as SVG and a tenth of that packed: tool results are limited in size. */
export function packSvg(svg: string): string {
  return Buffer.from(zlibSync(strToU8(svg), { level: 9 })).toString('base64')
}

/** [MIDI number, start, length (seconds), velocity], as the view's small synthesizer plays them. */
export function listenNotes(score: Score): [number, number, number, number][] {
  const round = (value: number) => Math.round(value * 1000) / 1000
  return playbackNotes(score).notes.map((n) => [n.midi, round(n.time), round(n.duration), n.velocity])
}

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;')

export function previewPage(title: string, pages: string[], changed: string[]): string {
  const marks = changed.map((id) => `#${CSS_ID(id)}`).join(',')
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{margin:24px auto;max-width:${WIDTH}px;font-family:system-ui,sans-serif;background:#fff;color:#111}svg{width:100%;height:auto}${
    marks ? `:is(${marks}){color:#1d5fd1;fill:#1d5fd1}` : ''
  }</style></head><body><h1>${escapeHtml(title)}</h1>${pages.join('\n')}</body></html>`
}

/** Ids of the model are letters and digits; anything else (a damaged file) is left out of the style. */
const CSS_ID = (id: string) => id.replace(/[^\w-]/g, '')
