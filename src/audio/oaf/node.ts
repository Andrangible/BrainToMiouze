/** Onsets & Frames under Node (tests and scripts): ONNX Runtime's native package, the model from public/models. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import * as ort from 'onnxruntime-node'
import { OAF_MODEL_FILE, type OnnxSession, type TensorFactory } from './run'

export const nodeModelPath = fileURLToPath(new URL(`../../../public/models/${OAF_MODEL_FILE}`, import.meta.url))

let session: Promise<OnnxSession> | undefined

export function nodeOafSession(): Promise<OnnxSession> {
  session ??= ort.InferenceSession.create(readFileSync(nodeModelPath)) as Promise<OnnxSession>
  return session
}

export const nodeTensor: TensorFactory = (type, data, dims) => new ort.Tensor(type, data, dims)
