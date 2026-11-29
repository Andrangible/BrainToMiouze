/**
 * Compressed MusicXML (.mxl): a ZIP archive whose META-INF/container.xml names the score file.
 */
import { unzipSync } from 'fflate'
import { MusicXmlImportError } from './musicxml'

const isZip = (bytes: Uint8Array) => bytes[0] === 0x50 && bytes[1] === 0x4b

/** The score file inside a .mxl archive, as bytes. */
export function unzipMusicXml(bytes: Uint8Array): Uint8Array {
  if (!isZip(bytes)) throw new MusicXmlImportError('Ce fichier .mxl n’est pas une archive compressée.')
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(bytes)
  } catch {
    throw new MusicXmlImportError('Archive .mxl illisible.')
  }
  const container = files['META-INF/container.xml']
  const rootPath = container
    ? /<rootfile[^>]*\sfull-path\s*=\s*["']([^"']+)["']/.exec(new TextDecoder().decode(container))?.[1]
    : undefined
  const fallback = Object.keys(files).find((name) => !name.startsWith('META-INF/') && /\.(musicxml|xml)$/i.test(name))
  const root = (rootPath && files[rootPath]) || (fallback && files[fallback])
  if (!root) throw new MusicXmlImportError('Aucune partition MusicXML dans cette archive .mxl.')
  return root
}
