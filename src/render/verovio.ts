/**
 * Verovio rendering: MusicXML in, SVG pages out. The WebAssembly module (several MB) is loaded on
 * first use only. Works in the browser and in Node (tests).
 */
import type { VerovioToolkit } from 'verovio/esm'

let toolkit: Promise<VerovioToolkit> | undefined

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
  /** Verovio zoom, in percent (40 is a comfortable on-screen size). */
  scale?: number
}

/** Renders MusicXML to one SVG string per page. Element ids in the SVG are the model ids. */
export async function renderMusicXml(musicXml: string, options: RenderOptions): Promise<string[]> {
  const tk = await loadToolkit()
  const scale = options.scale ?? 40
  tk.setOptions({
    scale,
    // Verovio page units: rendered width in px = pageWidth * scale / 100.
    pageWidth: Math.max(100, Math.round((options.width * 100) / scale)),
    adjustPageHeight: true,
    breaks: 'auto',
    header: 'none',
    footer: 'none',
    pageMarginLeft: 40,
    pageMarginRight: 40,
    pageMarginTop: 40,
    pageMarginBottom: 40,
  })
  if (!tk.loadData(musicXml)) throw new Error('Verovio could not load the MusicXML')
  const pages: string[] = []
  for (let page = 1; page <= tk.getPageCount(); page++) pages.push(tk.renderToSVG(page))
  return pages
}
