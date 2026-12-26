import { serve } from './server'

/** The page of the score view, put here by scripts/build-mcp.ts. */
declare const __VIEW_HTML__: string

await serve(__VIEW_HTML__)
