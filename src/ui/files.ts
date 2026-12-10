/** Files leaving and entering the app: share sheet or download, and the file picker. */

/** A touch screen: phone or tablet. */
export const isTouch = (): boolean => matchMedia('(pointer: coarse)').matches

/**
 * On a phone, the file goes to the share sheet (to open it in MuseScore, or keep it in a cloud drive);
 * elsewhere it is downloaded. Chrome on Android only shares some file types (images, audio, video,
 * PDF, text…), not .musicxml: the file is then downloaded. Returns a notice to show on a phone after a
 * download, telling where the file is.
 */
export async function saveFile(
  content: string | Uint8Array,
  name: string,
  type: string,
  options: { title: string; downloadedHint: string },
): Promise<string | undefined> {
  const touch = isTouch()
  const file = new File([content as BlobPart], name, { type })
  if (touch && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: options.title })
      return undefined
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return undefined
      // Sharing failed: download instead.
    }
  }
  const url = URL.createObjectURL(new Blob([content as BlobPart], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  URL.revokeObjectURL(url)
  return touch ? `${name} est dans les Téléchargements : ${options.downloadedHint}` : undefined
}

/**
 * MIME types of the files BrainToMiouze opens. Android knows no .btm or .mxl extension: cloud drives
 * often describe them as binary (octet-stream), so that type is accepted too; the content is
 * recognized anyway (openBytes). No image type: Chrome would then offer the camera; audio types are
 * named one by one (not audio/*), which keeps the document picker rather than the sound recorder.
 */
/** Audio and MIDI files: takes recorded elsewhere, opened as captures. */
export const TAKE_MIME_TYPES = [
  'audio/midi',
  'audio/x-midi',
  'audio/wav',
  'audio/x-wav',
  'audio/mpeg',
  'audio/mp4',
  'audio/x-m4a',
  'audio/aac',
  'audio/ogg',
  'audio/webm',
  'audio/flac',
]
const TAKE_EXTENSIONS = ['.mid', '.midi', '.wav', '.mp3', '.m4a', '.ogg', '.opus', '.flac', '.webm']

export const OPEN_MIME_TYPES = [
  'application/json',
  'application/xml',
  'text/xml',
  'application/vnd.recordare.musicxml+xml',
  'application/vnd.recordare.musicxml',
  'application/zip',
  ...TAKE_MIME_TYPES,
  'application/octet-stream',
  'text/plain',
]

/**
 * Types offered by the file picker. Phones get MIME types only, so that Android offers the document
 * picker and the installed cloud drives (OneDrive, Drive…) rather than the camera; computers also get
 * the extensions. With `takes`, only audio and MIDI files (« Ouvrir une prise… »); binary files stay
 * offered on a phone, where cloud drives often describe them so.
 */
export function openAccept(touch = isTouch(), takes = false): string {
  const types = takes ? [...TAKE_MIME_TYPES, 'application/octet-stream'] : OPEN_MIME_TYPES
  if (touch) return types.join(',')
  const extensions = takes ? TAKE_EXTENSIONS : ['.btm', '.musicxml', '.xml', '.mxl', ...TAKE_EXTENSIONS]
  return [...extensions, ...types].join(',')
}
