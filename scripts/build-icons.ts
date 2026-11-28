/**
 * Renders the PWA icons from the favicon drawing (public/favicon.svg) with Chromium:
 * any-purpose icons, a maskable icon (the note inside the safe zone, on a full-bleed background)
 * and the Apple touch icon.
 *
 *   npx tsx scripts/build-icons.ts
 */
import { chromium } from '@playwright/test'

const NOTE = 'M13 7v13.2a4.5 4.5 0 1 0 2 3.8V12l8-2V5z'
const BLUE = '#2f6fde'

const rounded = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${BLUE}"/><path d="${NOTE}" fill="#fff"/></svg>`
// Maskable: the platform crops to a circle or a squircle; the drawing stays in the central 70 %.
const fullBleed = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="${BLUE}"/><g transform="translate(16 16) scale(0.62) translate(-15.75 -16.75)"><path d="${NOTE}" fill="#fff"/></g></svg>`

const icons: { file: string; svg: string; size: number }[] = [
  { file: 'public/icons/icon-192.png', svg: rounded, size: 192 },
  { file: 'public/icons/icon-512.png', svg: rounded, size: 512 },
  { file: 'public/icons/maskable-512.png', svg: fullBleed, size: 512 },
  { file: 'public/icons/apple-touch-icon.png', svg: fullBleed, size: 180 },
]

const browser = await chromium.launch()
for (const { file, svg, size } of icons) {
  const page = await browser.newPage({ viewport: { width: size, height: size } })
  await page.setContent(
    `<html><body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`,
  )
  await page.screenshot({ path: file, omitBackground: true })
  await page.close()
  console.log(file)
}
await browser.close()
