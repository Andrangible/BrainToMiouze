/**
 * Checks the strict tools against the real Claude API: the API refuses a request whose strict schemas
 * compile into too large a grammar ("The compiled grammar is too large"), a limit that the counts of
 * `strictTools` do not predict. Sends the tools as the adapter does (a few cents with Haiku at most):
 *
 *   BTM_ANTHROPIC_API_KEY=… npm run check:strict [-- --margin]
 *
 * --margin also measures how many required integer parameters could still be added (a rough unit of
 * grammar size): about 10 requests.
 */
import Anthropic from '@anthropic-ai/sdk'
import { strictTools } from '../src/agent/providers/claude'
import { toolSpecs } from '../src/agent/tools'

const apiKey = process.env.ANTHROPIC_API_KEY || process.env.BTM_ANTHROPIC_API_KEY
if (!apiKey) {
  console.error('Set ANTHROPIC_API_KEY or BTM_ANTHROPIC_API_KEY.')
  process.exit(2)
}
const client = new Anthropic({ apiKey, baseURL: 'https://api.anthropic.com' })
const specs = toolSpecs()
const strict = strictTools(specs)
console.log(
  `Strict tools: ${specs
    .filter((_, i) => strict[i])
    .map((spec) => spec.name)
    .join(', ')}`,
)

/** The tools with `extra` required integers added to the first strict tool. */
async function accepted(extra: number): Promise<boolean> {
  const tools = specs.map((spec, index) => {
    const schema = structuredClone(spec.inputSchema) as { properties: Record<string, unknown>; required: string[] }
    if (index === strict.indexOf(true)) {
      for (let i = 0; i < extra; i++) {
        schema.properties[`padding${i}`] = { type: 'integer' }
        schema.required.push(`padding${i}`)
      }
    }
    return {
      name: spec.name,
      description: spec.description,
      input_schema: schema as Anthropic.Tool.InputSchema,
      ...(strict[index] ? { strict: true } : {}),
    }
  })
  try {
    await client.messages.create({
      model: 'claude-haiku-5-5',
      max_tokens: 4,
      messages: [{ role: 'user', content: 'ok' }],
      tools,
    } as Anthropic.MessageCreateParamsNonStreaming)
    return true
  } catch (error) {
    if (error instanceof Anthropic.BadRequestError && /grammar is too large/i.test(error.message)) return false
    throw error
  }
}

if (!(await accepted(0))) {
  console.log('REFUSED: the strict grammar is too large. Mark a tool notStrict (src/agent/tools.ts).')
  process.exit(1)
}
console.log('Accepted.')
if (process.argv.includes('--margin')) {
  let low = 0
  let high = 1
  while (high <= 64 && (await accepted(high))) [low, high] = [high, high * 2]
  while (high - low > 1) {
    const middle = (low + high) >> 1
    if (await accepted(middle)) low = middle
    else high = middle
  }
  console.log(`Margin: ${low} more required integer parameter(s).`)
}
