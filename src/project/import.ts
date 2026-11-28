/**
 * Imports a score file (MusicXML, compressed or not) as a new session whose first history entry says
 * what was imported and what was left out.
 */
import { fromMusicXml, MusicXmlImportError, type XmlDocument } from '../engine/import/musicxml'
import { unzipMusicXml } from '../engine/import/mxl'
import { importedSession, type SessionState } from '../session/session'
import { ProjectError } from './format'
import { decodeText } from './open'

/** Parses XML text; the browser's DOMParser, or xmldom in tests and scripts. */
export type ParseXml = (text: string) => XmlDocument

/** The browser's XML parser. External DTDs are never fetched. */
export const browserParseXml: ParseXml = (text) => {
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  if (doc.getElementsByTagName('parsererror').length > 0) throw new ProjectError('Fichier XML illisible.')
  return doc
}

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`

export function importScoreFile(bytes: Uint8Array, fileName: string, parseXml: ParseXml): SessionState {
  try {
    const zip = bytes[0] === 0x50 && bytes[1] === 0x4b
    const xml = decodeText(zip ? unzipMusicXml(bytes) : bytes)
    let doc: XmlDocument
    try {
      doc = parseXml(xml)
    } catch {
      throw new ProjectError(`« ${fileName} » : fichier XML illisible.`)
    }
    const { score, warnings } = fromMusicXml(doc, { fileName })
    const staves = score.staves.length
    const summary =
      `${plural(staves, 'portée', 'portées')} et ${plural(score.measures.length, 'mesure', 'mesures')} importées depuis MusicXML` +
      (warnings.length === 0
        ? ', sans perte.'
        : ' ; ce que BrainToMiouze ne sait pas encore noter est listé ci-dessous.')
    return importedSession(score, `Import de « ${fileName} »`, summary, warnings)
  } catch (error) {
    if (error instanceof MusicXmlImportError) throw new ProjectError(`« ${fileName} » : ${error.message}`)
    throw error
  }
}
