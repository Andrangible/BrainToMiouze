/**
 * The name of this device, written in the .btm files backed up online, so that a person who must choose
 * between two versions knows where each was made. A guess from the browser, which the settings can change.
 */
interface DeviceNavigator {
  userAgent: string
  maxTouchPoints?: number
  userAgentData?: {
    platform?: string
    mobile?: boolean
    getHighEntropyValues?(hints: string[]): Promise<{ model?: string }>
  }
}

/** « Pixel 9 Pro » where the browser gives the model (Chrome on Android), otherwise « Ordinateur Windows ». */
export async function guessDeviceName(nav: DeviceNavigator = navigator): Promise<string> {
  const data = nav.userAgentData
  try {
    const model = (await data?.getHighEntropyValues?.(['model']))?.model?.trim()
    if (model) return model
  } catch {
    // Refused by the browser: the system is enough.
  }
  const agent = nav.userAgent
  if (/iPhone/.test(agent)) return 'iPhone'
  // Safari on an iPad says it is a Mac, but with a touch screen.
  if (/iPad/.test(agent) || (/Macintosh/.test(agent) && (nav.maxTouchPoints ?? 0) > 1)) return 'iPad'
  if (/Android/.test(agent)) return /Mobile/.test(agent) ? 'Téléphone Android' : 'Tablette Android'
  if (/CrOS/.test(agent)) return 'Chromebook'
  const system = /Windows/.test(agent)
    ? 'Windows'
    : /Macintosh/.test(agent)
      ? 'Mac'
      : /Linux/.test(agent)
        ? 'Linux'
        : undefined
  return system ? `Ordinateur ${system}` : 'Appareil sans nom'
}
