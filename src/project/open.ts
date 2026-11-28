/**
 * Opens a file chosen by the user: a BrainToMiouze project (.btm), or a score to import (MusicXML,
 * compressed or not). The kind is recognized from the content, not only from the extension: phones
 * often rename or lose extensions.
 */
import type { SessionState } from '../session/session'
import { parseProject, ProjectError } from './format'

export type OpenedFile =
  { kind: 'project'; id: string; session: SessionState } | { kind: 'import'; session: SessionState }

/** Imports a score file; set in step C (MusicXML). */
export type Importer = (bytes: Uint8Array, fileName: string) => SessionState

/** Decodes text, following a UTF-16 byte order mark when there is one (some MusicXML files). */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2))
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2))
  return new TextDecoder('utf-8').decode(bytes).replace(/^﻿/, '')
}

export function openBytes(bytes: Uint8Array, fileName: string, importScore?: Importer): OpenedFile {
  const zip = bytes[0] === 0x50 && bytes[1] === 0x4b // "PK": a compressed MusicXML (.mxl)
  if (!zip) {
    const start = decodeText(bytes.subarray(0, 512)).trimStart()
    if (start.startsWith('{')) {
      const { id, session } = parseProject(decodeText(bytes))
      return { kind: 'project', id, session }
    }
    if (!start.startsWith('<')) {
      throw new ProjectError(`« ${fileName} » n’est ni un projet BrainToMiouze ni un fichier MusicXML.`)
    }
  }
  if (!importScore) throw new ProjectError('L’import de MusicXML n’est pas encore disponible.')
  return { kind: 'import', session: importScore(bytes, fileName) }
}

export async function openFile(file: File, importScore?: Importer): Promise<OpenedFile> {
  return openBytes(new Uint8Array(await file.arrayBuffer()), file.name, importScore)
}
