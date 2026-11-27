/** Writes the milestone 1 test score as MusicXML. Usage: tsx scripts/export-test-score.ts [output] */
import { writeFileSync } from 'node:fs'
import { toMusicXml } from '../src/engine/export/musicxml'
import { buildTestScore } from '../src/engine/fixtures/testScore'

const output = process.argv[2] ?? 'test-score.musicxml'
writeFileSync(output, toMusicXml(buildTestScore()))
console.log(`Wrote ${output}`)
