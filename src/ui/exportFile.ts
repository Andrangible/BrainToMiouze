/**
 * Export of the MusicXML file: shared through the system share sheet on a phone (to open it in
 * MuseScore or send it), downloaded elsewhere.
 */

export function fileName(title: string): string {
  return `${title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'partition'}.musicxml`
}

/** Touch devices that can share files: phones and tablets. */
function canShareFile(file: File): boolean {
  return (
    typeof navigator.canShare === 'function' &&
    matchMedia('(pointer: coarse)').matches &&
    navigator.canShare({ files: [file] })
  )
}

export async function exportMusicXml(title: string, musicXml: string): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const name = fileName(title)
  const file = new File([musicXml], name, { type: 'application/vnd.recordare.musicxml+xml' })
  if (canShareFile(file)) {
    try {
      await navigator.share({ files: [file], title })
      return 'shared'
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled'
      // Sharing refused (type not allowed, no target): download instead.
    }
  }
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  return 'downloaded'
}
