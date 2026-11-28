/**
 * Verovio rendering: MusicXML in, SVG pages out. The WebAssembly module (several MB) is loaded on
 * first use only. Works in the browser and in Node (tests).
 */
import type { VerovioToolkit } from 'verovio/esm'

let toolkit: Promise<VerovioToolkit> | undefined
/** The MusicXML the toolkit holds: a new scale or width only redoes the layout. */
let loaded: string | undefined

export function loadToolkit(): Promise<VerovioToolkit> {
  toolkit ??= (async () => {
    const [{ default: createVerovioModule }, { VerovioToolkit }] = await Promise.all([
      import('verovio/wasm'),
      import('verovio/esm'),
    ])
    return new VerovioToolkit(await createVerovioModule())
  })()
  return toolkit
}

export interface RenderOptions {
  /** Available width in CSS pixels. */
  width: number
  /** Verovio zoom, in percent: defaultScale(width) when not given. */
  scale?: number
}

/** Default Verovio scale for an available width: phones draw larger notes (fewer measures per line) for a finger. */
export function defaultScale(width: number): number {
  return width < 600 ? 55 : 40
}

/**
 * Narrowest page, in Verovio units: about one measure with its clefs, key signature and staff names.
 * Phones already draw a narrower page at their default size: that page is their narrowest.
 */
export const MIN_PAGE_WIDTH = 700

/**
 * Page width in Verovio units (rendered width in px = pageWidth * scale / 100). Zooming in reflows
 * the measures down to the narrowest page; beyond, the page gets wider than the screen rather than
 * crushing the notes of a measure.
 */
export function pageWidthFor(width: number, scale: number): number {
  const narrowest = Math.min(MIN_PAGE_WIDTH, Math.floor((width * 100) / defaultScale(width)))
  return Math.max(narrowest, Math.floor((width * 100) / scale))
}

/** Whether the score is wider than the available width at this scale (it then scrolls sideways). */
export function isWiderThan(width: number, scale: number): boolean {
  return (pageWidthFor(width, scale) * scale) / 100 > width + 1
}

/** Renders MusicXML to one SVG string per page. Element ids in the SVG are the model ids. */
export async function renderMusicXml(musicXml: string, options: RenderOptions): Promise<string[]> {
  const tk = await loadToolkit()
  const scale = options.scale ?? defaultScale(options.width)
  tk.setOptions({
    scale,
    pageWidth: pageWidthFor(options.width, scale),
    adjustPageHeight: true,
    breaks: 'auto',
    header: 'none',
    footer: 'none',
    pageMarginLeft: 40,
    pageMarginRight: 40,
    pageMarginTop: 40,
    pageMarginBottom: 40,
  })
  if (musicXml === loaded) {
    tk.redoLayout()
  } else {
    loaded = undefined
    if (!tk.loadData(musicXml)) throw new Error('Verovio could not load the MusicXML')
    loaded = musicXml
  }
  const pages: string[] = []
  for (let page = 1; page <= tk.getPageCount(); page++) pages.push(tk.renderToSVG(page))
  return pages
}
