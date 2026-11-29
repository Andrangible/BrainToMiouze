/** The Basic Pitch model files, served with the app (hashed by Vite, cached for offline use). */
import modelUrl from '@spotify/basic-pitch/model/model.json?url'
import weightsUrl from '@spotify/basic-pitch/model/group1-shard1of1.bin?url'
import type { ModelSource } from './transcribe'

export const browserModel: ModelSource = { url: modelUrl, weights: weightsUrl }
