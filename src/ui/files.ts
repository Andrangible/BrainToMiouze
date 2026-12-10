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
 * recognized anyway (openBytes). No image type: Chrome would then offer the camera.
 */
export const OPEN_MIME_TYPES = [
  'application/json',
  'application/xml',
  'text/xml',
  'application/vnd.recordare.musicxml+xml',
  'application/vnd.recordare.musicxml',
  'application/zip',
  'audio/midi',
  'audio/x-midi',
  'application/octet-stream',
  'text/plain',
]

/**
 * Types offered by the file picker. Phones get MIME types only, so that Android offers the document
 * picker and the installed cloud drives (OneDrive, Drive…) rather than the camera; computers also get
 * the extensions.
 */
export function openAccept(touch = isTouch()): string {
  return (touch ? OPEN_MIME_TYPES : ['.btm', '.musicxml', '.xml', '.mxl', '.mid', '.midi', ...OPEN_MIME_TYPES]).join(
    ',',
  )
}
