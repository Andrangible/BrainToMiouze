import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DOMParser } from '@xmldom/xmldom'
import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { referenceProvider } from '../../agent/providers/scripted'
import { CORPUS } from '../../corpus/commands'
import { runCorpus } from '../../corpus/run'
import { importScoreFile } from '../../project/import'
import { toMusicXml } from '../export/musicxml'
import { createEmptyScore } from '../empty'
import { buildTestScore } from '../fixtures/testScore'
import { addStaff } from '../ops/addStaff'
import { insertNotes } from '../ops/insertNotes'
import { setBarline } from '../ops/setBarline'
import { setKeyTime } from '../ops/setKeyTime'
import { scoreView } from '../scoreView'
import { formatPitch } from '../model/pitch'
import type { Event, NoteEvent, Score } from '../model/types'
import { validateScore } from '../validate'
import { fromMusicXml, MusicXmlImportError, type XmlDocument } from './musicxml'
import { unzipMusicXml } from './mxl'
import { formatMeasures } from './warnings'

const parseXml = (text: string) => new DOMParser().parseFromString(text, 'application/xml') as unknown as XmlDocument
const importXml = (text: string, fileName?: string) => fromMusicXml(parseXml(text), { fileName })

/** Ids are new on import; the encoding date is not kept. Everything else must come back identical. */
const normalize = (xml: string) =>
  xml.replace(/ id="[^"]*"/g, '').replace(/<encoding-date>[^<]*<\/encoding-date>\s*/, '')

function expectRoundTrip(score: Score): void {
  const xml = toMusicXml(score)
  const { score: imported, warnings } = importXml(xml)
  expect(validateScore(imported)).toEqual([])
  expect(warnings).toEqual([])
  expect(normalize(toMusicXml(imported))).toBe(normalize(xml))
}

const pitches = (events: Event[]) =>
  events.map((e) => (e.kind === 'note' ? e.heads.map((h) => formatPitch(h.pitch)).join('+') : `r:${e.value}`))

// --- Small hand-written files ---------------------------------------------------------------

interface PartSpec {
  id?: string
  name: string
  sound?: string
  program?: number
  measures: string[]
}

function musicXml(parts: PartSpec[], options: { title?: string; root?: string } = {}): string {
  const root = options.root ?? 'score-partwise'
  const list = parts
    .map(
      (p, i) => `<score-part id="${p.id ?? `P${i + 1}`}"><part-name>${p.name}</part-name>
        ${p.sound ? `<score-instrument id="I${i}"><instrument-name>${p.name}</instrument-name><instrument-sound>${p.sound}</instrument-sound></score-instrument>` : ''}
        ${p.program ? `<midi-instrument id="I${i}"><midi-program>${p.program}</midi-program></midi-instrument>` : ''}
      </score-part>`,
    )
    .join('')
  const body = parts
    .map(
      (p, i) =>
        `<part id="${p.id ?? `P${i + 1}`}">${p.measures.map((m, j) => `<measure number="${j + 1}">${m}</measure>`).join('')}</part>`,
    )
    .join('')
  return `<?xml version="1.0" encoding="UTF-8"?>
<${root} version="3.1">${options.title ? `<work><work-title>${options.title}</work-title></work>` : ''}
<part-list>${list}</part-list>${body}</${root}>`
}

const attributes = (extra = '', time = '4/4', fifths = 0) => {
  const [beats, type] = time.split('/')
  return `<attributes><divisions>2</divisions><key><fifths>${fifths}</fifths></key><time><beats>${beats}</beats><beat-type>${type}</beat-type></time>${extra}</attributes>`
}
const n = (pitch: string, duration: number, type: string, extra = '') => {
  const [, step, alter, octave] = /^([A-G])(-?\d)?(\d)$/.exec(pitch.replace('#', '1').replace(/b(?=\d)/, '-1'))!
  return `<note><pitch><step>${step}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>${octave}</octave></pitch><duration>${duration}</duration>${extra}<type>${type}</type></note>`
}
const r = (duration: number, type?: string, extra = '') =>
  `<note><rest/><duration>${duration}</duration>${extra}${type ? `<type>${type}</type>` : ''}</note>`

describe('MusicXML import: round trip with the export', () => {
  it('reads the test score back identically', () => {
    expectRoundTrip(buildTestScore())
  })

  it('reads every score of the scripted corpus back identically', async () => {
    const reference = referenceProvider((command) => CORPUS.find((c) => c.command === command)?.reference)
    const { progress } = await runCorpus(reference, CORPUS)
    for (const [id, score] of Object.entries(progress.scores)) {
      if (score.staves.length === 0) continue
      try {
        expectRoundTrip(score)
      } catch (error) {
        throw new Error(`corpus command ${id}: ${error instanceof Error ? error.message : error}`)
      }
    }
  })

  it('reads the MusicXML files of the real corpus runs back identically', () => {
    const dir = 'docs/corpus-runs'
    const files = readdirSync(dir)
      .map((run) => join(dir, run, 'score.musicxml'))
      .filter((file) => existsSync(file))
    expect(files.length).toBeGreaterThan(5)
    for (const file of files) {
      const xml = readFileSync(file, 'utf8')
      const { score, warnings } = importXml(xml)
      expect(warnings, file).toEqual([])
      expect(normalize(toMusicXml(score)), file).toBe(normalize(xml))
    }
  })
})

describe('MusicXML import: other files', () => {
  it('tells a plucked double bass from a bowed one, by sound, MIDI program or name', () => {
    const clef = attributes('<clef><sign>F</sign><line>4</line></clef>')
    const bass = (part: { name: string; sound?: string; program?: number }) =>
      importXml(musicXml([{ ...part, measures: [clef + n('C3', 8, 'whole')] }])).score.staves[0].instrument
    expect(bass({ name: 'Bass', sound: 'pluck.bass.acoustic' })).toBe('jazz_bass')
    expect(bass({ name: 'Contrebasse', program: 33 })).toBe('jazz_bass')
    for (const name of ['Contrebasse jazz', 'Jazz Double Bass', 'Upright Bass', 'Contrebasse (pizz.)'])
      expect(bass({ name }), name).toBe('jazz_bass')
    // A bowed sound wins over the program; plain names stay bowed.
    expect(bass({ name: 'Double Bass', sound: 'strings.contrabass', program: 33 })).toBe('contrabass')
    for (const name of ['Contrebasses', 'Double Bass', 'Kontrabass']) expect(bass({ name }), name).toBe('contrabass')
    expect(bass({ name: 'Contrabass', program: 44 })).toBe('contrabass')
  })

  it('reads an exported jazz double bass back identically', () => {
    const score = createEmptyScore()
    addStaff(score, { instrument: 'jazz_bass' })
    insertNotes(score, { staff: 'p1', measure: 1, notes: [{ pitch: 'E1', duration: 'whole' }] })
    expectRoundTrip(score)
  })

  it('maps parts to instruments and keeps their names and order', () => {
    const { score, warnings } = importXml(
      musicXml(
        [
          {
            name: 'Violoncello',
            measures: [attributes('<clef><sign>F</sign><line>4</line></clef>') + n('C3', 8, 'whole')],
          },
          { name: 'Flauto', program: 74, measures: [attributes() + n('C5', 8, 'whole')] },
          {
            name: 'Viola',
            sound: 'strings.viola',
            measures: [attributes('<clef><sign>C</sign><line>3</line></clef>') + n('C4', 8, 'whole')],
          },
        ],
        { title: 'Trio' },
      ),
    )
    expect(warnings).toEqual([])
    expect(score.title).toBe('Trio')
    expect(score.staves.map((s) => [s.name, s.instrument, s.clef])).toEqual([
      ['Violoncello', 'cello', 'bass'],
      ['Flauto', 'flute', 'treble'],
      ['Viola', 'viola', 'alto'],
    ])
  })

  it('keeps up to four voices per staff and reports the others', () => {
    const voice = (number: number, a: string, b: string) =>
      '<backup><duration>8</duration></backup>' +
      n(a, 4, 'half', `<voice>${number}</voice>`) +
      n(b, 4, 'half', `<voice>${number}</voice>`)
    const { score, warnings } = importXml(
      musicXml([
        {
          name: 'Violin',
          measures: [
            attributes() +
              n('E5', 8, 'whole', '<voice>1</voice>') +
              voice(2, 'C4', 'D4') +
              voice(3, 'G4', 'A4') +
              voice(6, 'E4', 'F4') +
              voice(4, 'B3', 'C4'),
            n('E5', 8, 'whole', '<voice>1</voice>') + voice(3, 'G4', 'A4'),
          ],
        },
      ]),
    )
    const [m1, m2] = score.staves[0].measures
    expect(pitches(m1.events)).toEqual(['E5'])
    // Voices by number: 1, 2, 3 and 4 are kept, 6 is the fifth.
    expect(m1.extraVoices?.map(pitches)).toEqual([
      ['C4', 'D4'],
      ['G4', 'A4'],
      ['B3', 'C4'],
    ])
    // Measure 2 has no voice 2: it is filled with a rest, so that voice 3 keeps its number.
    expect(m2.extraVoices?.map(pitches)).toEqual([['r:whole'], ['G4', 'A4']])
    expect(warnings).toEqual([
      '2 notes d’une voix au-delà de la 4e ignorées dans « Violin » (mesure 1) : 4 voix au plus par portée.',
    ])
  })

  it('reads chords, ties, dots, tuplets and notes without <type>', () => {
    const triplet = (p: string, pos: 'start' | 'stop' | '') =>
      n(
        p,
        1,
        'eighth',
        `<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>${pos ? `<notations><tuplet type="${pos}"/></notations>` : ''}`,
      ).replace('<type>eighth</type><time-modification>', '<type>eighth</type><time-modification>')
    const m1 =
      attributes() +
      n('C4', 3, 'quarter', '<dot/>').replace('<dot/><type>quarter</type>', '<type>quarter</type><dot/>') +
      n('E4', 1, 'eighth') +
      n('G4', 1, 'eighth', '<chord/>')
        .replace('<note><pitch>', '<note><chord/><pitch>')
        .replace('<chord/><type>', '<type>') +
      triplet('C5', 'start') +
      triplet('D5', '') +
      triplet('E5', 'stop') +
      '<note><pitch><step>F</step><octave>5</octave></pitch><duration>2</duration><tie type="start"/></note>'
    const m2 = n('F5', 8, 'whole', '<tie type="stop"/>')
    const { score, warnings } = importXml(musicXml([{ name: 'Flute', measures: [m1, m2] }]))
    expect(warnings).toEqual([])
    const events = score.staves[0].measures[0].events
    expect(pitches(events)).toEqual(['C4', 'E4+G4', 'C5', 'D5', 'E5', 'F5'])
    expect(events[0].dots).toBe(1)
    expect(events[2].tuplet).toMatchObject({ actual: 3, normal: 2 })
    expect(events[4].tuplet?.id).toBe(events[2].tuplet?.id)
    expect(events[5].value).toBe('quarter')
    expect((events[5] as NoteEvent).heads[0].tieToNext).toBe(true)
  })

  it('completes a pickup measure with rests at its start', () => {
    const { score, warnings } = importXml(
      musicXml([{ name: 'Violin', measures: [attributes() + n('G4', 2, 'quarter'), n('C5', 8, 'whole')] }]).replace(
        '<measure number="1">',
        '<measure number="0" implicit="yes">',
      ),
    )
    expect(pitches(score.staves[0].measures[0].events)).toEqual(['r:half', 'r:quarter', 'G4'])
    expect(warnings).toEqual(['Levée complétée par des silences au début de la mesure 1.'])
  })

  it('writes transposing instruments at sounding pitch, in the concert key', () => {
    const clarinet = attributes(
      '<transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose>',
      '4/4',
      2,
    ).replace('<key><fifths>2</fifths></key>', '<key><fifths>2</fifths><mode>major</mode></key>')
    const { score, warnings } = importXml(
      musicXml([
        { name: 'Clarinet in B♭', sound: 'wind.reed.clarinet.bflat', measures: [clarinet + n('E5', 8, 'whole')] },
      ]),
    )
    expect(score.measures[0].key).toEqual({ fifths: 0, mode: 'major' })
    expect(pitches(score.staves[0].measures[0].events)).toEqual(['D5'])
    // A high treble part: played as a flute.
    expect(score.staves[0].instrument).toBe('flute')
    expect(warnings).toEqual([
      'Instrument « Clarinet in B♭ » inconnu de BrainToMiouze : la portée garde son nom, mais elle est jouée et vérifiée comme Flûte.',
      '« Clarinet in B♭ » est un instrument transpositeur : la partie est écrite en sons réels.',
    ])
  })

  it('makes a piano of a two-staff part, and keeps a one-staff piano on one staff', () => {
    const twoStaves =
      attributes(
        '<staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef>',
      ) +
      n('C5', 8, 'whole', '<voice>1</voice><staff>1</staff>').replace(
        '<staff>1</staff><type>whole</type>',
        '<type>whole</type><staff>1</staff>',
      ) +
      '<backup><duration>8</duration></backup>' +
      n('C3', 8, 'whole', '<voice>5</voice>').replace('<type>whole</type>', '<type>whole</type><staff>2</staff>')
    const harp = importXml(musicXml([{ name: 'Harp', sound: 'pluck.harp', measures: [twoStaves] }]))
    expect(harp.score.staves.map((s) => [s.name, s.instrument, s.part?.index])).toEqual([
      ['Harp main droite', 'piano', 0],
      ['Harp main gauche', 'piano', 1],
    ])
    expect(pitches(harp.score.staves[1].measures[0].events)).toEqual(['C3'])
    expect(harp.warnings).toEqual(['« Harp » a plusieurs portées : importé comme un piano (main droite, main gauche).'])

    const solo = importXml(musicXml([{ name: 'Piano', measures: [attributes() + n('C5', 8, 'whole')] }]))
    expect(solo.score.staves.map((s) => [s.name, s.instrument, s.clef, s.part])).toEqual([
      ['Piano', 'piano', 'treble', undefined],
    ])
    expect(solo.warnings).toEqual([])
    // Exported again: one part of one staff, without <staves> or a brace.
    const xml = toMusicXml(solo.score)
    expect(xml).not.toContain('<staves>')
    expect(importXml(xml).score.staves.map((s) => [s.name, s.instrument, s.part])).toEqual([
      ['Piano', 'piano', undefined],
    ])
  })

  it('reads dynamics, hairpins and slurs, and moves a dynamic between notes to the previous onset', () => {
    const dynamic = (mark: string, offset = '') =>
      `<direction><direction-type><dynamics><${mark}/></dynamics></direction-type>${offset}</direction>`
    const wedge = (type: string) => `<direction><direction-type><wedge type="${type}"/></direction-type></direction>`
    const m1 =
      attributes() +
      dynamic('p') +
      wedge('crescendo') +
      n('C5', 4, 'half', '<notations><slur type="start" number="1"/></notations>').replace(
        '<notations><slur type="start" number="1"/></notations><type>half</type>',
        '<type>half</type><notations><slur type="start" number="1"/></notations>',
      ) +
      dynamic('mf', '<offset>1</offset>') +
      n('D5', 4, 'half').replace('</type>', '</type><notations><slur type="stop" number="1"/></notations>')
    const m2 = wedge('stop') + dynamic('sf') + n('E5', 8, 'whole')
    const { score, warnings } = importXml(musicXml([{ name: 'Flute', measures: [m1, m2] }]))
    const staff = score.staves[0]
    expect(staff.measures[0].dynamics.map((d) => [d.mark, d.offset])).toEqual([
      ['p', { n: 0, d: 1 }],
      ['mf', { n: 1, d: 2 }],
    ])
    expect(staff.measures[1].dynamics.map((d) => d.mark)).toEqual(['sfz'])
    expect(score.spanners.map((s) => s.kind)).toEqual(['hairpin', 'slur'])
    expect(score.spanners[0]).toMatchObject({ type: 'crescendo', start: { measure: 0 }, end: { measure: 1 } })
    expect(warnings).toEqual([
      'Nuance « sf » écrite « sfz » (1×) (mesure 2).',
      '1 nuance ou soufflet déplacé sur l’attaque précédente dans « Flute » (mesure 1).',
    ])
  })

  it('keeps grace notes, and reports what the model cannot hold: lyrics, repeats, clef changes, fermatas', () => {
    const m1 =
      attributes('<clef><sign>G</sign><line>2</line></clef>') +
      '<note><grace/><pitch><step>D</step><octave>5</octave></pitch><voice>1</voice><type>eighth</type></note>' +
      n('C5', 8, 'whole', '<lyric><text>la</text></lyric>').replace(
        '<lyric><text>la</text></lyric><type>whole</type>',
        '<type>whole</type><lyric><text>la</text></lyric>',
      ) +
      '<barline location="right"><repeat direction="backward"/></barline>'
    const m2 =
      '<attributes><clef><sign>F</sign><line>4</line></clef></attributes>' +
      n('C3', 8, 'whole').replace('</type>', '</type><notations><fermata/></notations>')
    const { score, warnings } = importXml(musicXml([{ name: 'Violin', measures: [m1, m2] }]))
    expect(pitches(score.staves[0].measures[0].events)).toEqual(['C5'])
    expect((score.staves[0].measures[0].events[0] as NoteEvent).graces?.map((g) => formatPitch(g.pitch))).toEqual([
      'D5',
    ])
    expect(score.staves[0].clef).toBe('treble')
    expect(warnings).toEqual([
      'Paroles ignorées (1 syllabe).',
      'Reprises et fins alternatives ignorées (mesure 1) : la partition est lue d’un seul tenant.',
      'Changement de clé ignoré dans « Violin » (mesure 2) : une seule clé par portée.',
      'Point d’orgue : non pris en charge, ignoré (1×) (mesure 2).',
    ])
  })

  it('replaces a measure it cannot lay out with a rest, and completes short measures', () => {
    const m1 = attributes() + n('C5', 1, '64th') + r(7, 'half', '<dot/>')
    const m2 = n('D5', 4, 'half')
    const m3 = n('E5', 8, 'whole')
    const { score, warnings } = importXml(musicXml([{ name: 'Flute', measures: [m1, m2, m3] }]))
    expect(score.staves[0].measures[0].events).toMatchObject([{ kind: 'rest', fullMeasure: true }])
    expect(pitches(score.staves[0].measures[1].events)).toEqual(['D5', 'r:half'])
    expect(warnings).toEqual([
      'Mesure illisible remplacée par un silence dans « Flute » (mesure 1) : valeur « 64th » non prise en charge.',
      'Mesure incomplète complétée par des silences (mesure 2).',
    ])
  })

  it('refuses files it cannot read, with a message for the user', () => {
    expect(() => importXml(musicXml([], { root: 'score-timewise' }))).toThrow(/timewise/)
    expect(() => importXml('<html/>')).toThrow(MusicXmlImportError)
    expect(() => importXml(musicXml([]))).toThrow('aucune partie')
  })

  it('takes the title from the file name when the score has none', () => {
    const xml = musicXml([{ name: 'Flute', measures: [attributes() + n('C5', 8, 'whole')] }])
    expect(importXml(xml, 'Sonate.musicxml').score.title).toBe('Sonate')
    expect(importXml(xml).score.title).toBe('Sans titre')
  })
})

describe('barlines', () => {
  it('writes double and final barlines at the end of their measures, reads them back and shows them to the model', () => {
    const score = buildTestScore()
    setBarline(score, { measure: 1, style: 'final' })
    const xml = toMusicXml(score)
    const measure = (n: number) =>
      xml.slice(xml.indexOf(`<measure number="${n}"`), xml.indexOf(`<measure number="${n + 1}"`))
    expect(measure(1)).toMatch(/<barline location="right">\s*<bar-style>light-heavy<\/bar-style>/)
    expect(measure(2)).toMatch(/<barline location="right">\s*<bar-style>light-light<\/bar-style>/)
    expect(measure(3)).not.toMatch(/<barline/)
    const { score: imported } = importXml(xml)
    expect(imported.measures.map((info) => info.barline)).toEqual(['final', 'double', undefined, undefined])
    expect(scoreView(imported)).toMatch(/Barlines: final after m1, double after m2 /)
    setBarline(imported, { measure: 1, style: 'regular' })
    expect(imported.measures[0].barline).toBeUndefined()
    expectRoundTrip(score)
  })

  it('writes the time signature of a cadenza without printing it, and prints the next one again', () => {
    const score = buildTestScore()
    setKeyTime(score, { measure: 5, time: { beats: 7, beatType: 4 } })
    setKeyTime(score, { measure: 6, time: { beats: 7, beatType: 4 } })
    score.measures[4].timeHidden = true
    const xml = toMusicXml(score)
    const measure = (n: number) =>
      xml.slice(xml.indexOf(`<measure number="${n}"`), xml.indexOf(`<measure number="${n + 1}"`))
    expect(measure(5)).toMatch(/<time print-object="no">\s*<beats>7<\/beats>/)
    // Measure 6 has the same time, printed after the cadenza.
    expect(measure(6)).toMatch(/<time>\s*<beats>7<\/beats>/)
    const { score: imported } = importXml(xml)
    expect(imported.measures.map((info) => info.timeHidden)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      true,
      undefined,
    ])
    expect(scoreView(imported)).toMatch(
      /m5: [^;]*, 7\/4 not printed \(a cadenza: one free measure\); m6: [^;]*, 7\/4$/m,
    )
    setKeyTime(imported, { measure: 5, time: { beats: 8, beatType: 4 } })
    expect(imported.measures[4].timeHidden).toBeUndefined()
    expectRoundTrip(score)
  })
})

describe('compressed MusicXML and the import entry', () => {
  const xml = toMusicXml(buildTestScore())

  it('unzips a .mxl archive through its container', () => {
    const container =
      '<?xml version="1.0"?><container><rootfiles><rootfile full-path="score/test.musicxml"/></rootfiles></container>'
    const archive = zipSync({
      mimetype: strToU8('application/vnd.recordare.musicxml'),
      'META-INF/container.xml': strToU8(container),
      'score/test.musicxml': strToU8(xml),
    })
    expect(new TextDecoder().decode(unzipMusicXml(archive))).toBe(xml)
    // No container: the first score file of the archive.
    expect(new TextDecoder().decode(unzipMusicXml(zipSync({ 'a.xml': strToU8(xml) })))).toBe(xml)
    expect(() => unzipMusicXml(zipSync({ 'readme.txt': strToU8('?') }))).toThrow('Aucune partition')

    const session = importScoreFile(archive, 'test.mxl', parseXml)
    expect(normalize(toMusicXml(session.score))).toBe(normalize(xml))
  })

  it('opens a new session whose first entry tells what was imported', () => {
    const session = importScoreFile(new TextEncoder().encode(xml), 'test.musicxml', parseXml)
    expect(session.entries).toMatchObject([
      {
        kind: 'import',
        command: 'Import de « test.musicxml »',
        summary: `${session.score.staves.length} portées et 4 mesures importées depuis MusicXML, sans perte.`,
        warnings: [],
      },
    ])
    expect(() => importScoreFile(new TextEncoder().encode('<a><b></a>'), 'x.xml', parseXml)).toThrow()
  })

  it('formats measure lists', () => {
    expect(formatMeasures([3, 4, 5, 8, 1])).toBe('mesures 1, 3–5, 8')
    expect(formatMeasures([2])).toBe('mesure 2')
  })
})

describe('MusicXML import: a file in the style of MuseScore Studio', () => {
  it('reads layout-heavy files with a pickup, two voices, tempo and a piano', () => {
    const xml = readFileSync('src/engine/import/fixtures/musescore-style.musicxml', 'utf8')
    const { score, warnings } = importXml(xml)
    expect(score.title).toBe('Petite valse')
    expect(score.measures.map((m) => [m.key.fifths, `${m.time.beats}/${m.time.beatType}`])).toEqual([
      [-1, '3/4'],
      [-1, '3/4'],
      [-1, '3/4'],
    ])
    const [violin, right, left] = score.staves
    expect(score.staves.map((s) => [s.name, s.instrument, s.clef])).toEqual([
      ['Violin', 'violin', 'treble'],
      ['Piano main droite', 'piano', 'treble'],
      ['Piano main gauche', 'piano', 'bass'],
    ])
    expect(violin.measures.map((m) => pitches(m.events))).toEqual([
      ['r:half', 'C5'],
      ['F5', 'F5', 'E5'],
      ['D5', 'Bb4', 'A4'],
    ])
    const tied = violin.measures[1].events[0] as NoteEvent
    expect(tied.heads[0].tieToNext).toBe(true)
    expect(violin.measures[1].dynamics).toMatchObject([{ mark: 'mp' }])
    const trill = violin.measures[2].events[1] as NoteEvent
    expect(trill.ornament).toEqual({ type: 'trill', lineEnd: trill.id })
    expect(violin.measures[2].events[0]).toMatchObject({ articulations: ['staccato'] })
    // The second voice of the violin (a dotted half under the melody) is kept.
    expect(violin.measures[1].extraVoices?.map(pitches)).toEqual([['A4']])
    expect(right.measures[1].events).toMatchObject([{ kind: 'rest', fullMeasure: true }])
    expect(left.measures.map((m) => pitches(m.events))).toEqual([
      ['r:half', 'r:quarter'],
      ['F2', 'A3+C4', 'A3+C4'],
      ['Bb2', 'C3'],
    ])
    expect(score.spanners.map((s) => [s.kind, s.staffId])).toEqual([
      ['slur', violin.id],
      ['hairpin', left.id],
    ])
    expect(warnings).toEqual([
      '1 texte, indication de tempo ou repère ignoré.',
      'Point d’orgue : non pris en charge, ignoré (1×) (mesure 3).',
      'Levée complétée par des silences au début de la mesure 1.',
    ])
  })
})
