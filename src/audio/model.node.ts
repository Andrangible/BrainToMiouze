/** The Basic Pitch model read from node_modules, for tests and scripts under Node. */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { ModelSource } from './transcribe'

export function nodeModel(): ModelSource {
  const dir = join(dirname(createRequire(import.meta.url).resolve('@spotify/basic-pitch/package.json')), 'model')
  const json = JSON.parse(readFileSync(join(dir, 'model.json'), 'utf8'))
  const weights = readFileSync(join(dir, 'group1-shard1of1.bin'))
  return {
    artifacts: {
      modelTopology: json.modelTopology,
      weightSpecs: json.weightsManifest[0].weights,
      weightData: weights.buffer.slice(weights.byteOffset, weights.byteOffset + weights.byteLength),
      format: json.format,
      generatedBy: json.generatedBy,
      convertedBy: json.convertedBy,
      signature: json.signature,
      userDefinedMetadata: json.userDefinedMetadata,
    },
  }
}
