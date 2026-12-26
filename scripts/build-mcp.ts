/**
 * Builds the MCP server: dist-mcp/server.js, one file that runs with Node alone (Claude Code), and
 * dist-mcp/braintomiouze.mcpb, the extension to double-click for Claude Desktop, which brings its own Node.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import { build, type Rollup } from 'vite'
import { TOOLS } from '../src/agent/tools'
import { MCP_VERSION } from '../src/mcp/version'

const OUT = 'dist-mcp'

// 1. The score view: its script, bundled, goes inside its page (a view may load nothing from elsewhere).
const view = (await build({
  configFile: false,
  logLevel: 'warn',
  build: {
    write: false,
    target: 'es2022',
    rollupOptions: { input: 'src/mcp/view.ts', output: { format: 'es', codeSplitting: false } },
  },
})) as Rollup.RollupOutput
const script = view.output.find((item) => item.type === 'chunk')!.code
const html = readFileSync('src/mcp/view.html', 'utf8').replace('/*__VIEW_SCRIPT__*/', () =>
  script.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--'),
)

// 2. The server, every dependency included.
await build({
  configFile: false,
  logLevel: 'warn',
  publicDir: false,
  define: { __VIEW_HTML__: JSON.stringify(html) },
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: 'src/mcp/main.ts',
    outDir: OUT,
    emptyOutDir: true,
    target: 'node20',
    chunkSizeWarningLimit: 20000,
    rollupOptions: { output: { entryFileNames: 'server.js', codeSplitting: false } },
  },
})
// The bundle is an ES module, wherever it is copied.
writeFileSync(join(OUT, 'package.json'), '{ "type": "module" }\n')

// 3. The extension: a zip of the manifest and the server.
const manifest = {
  manifest_version: '0.3',
  name: 'braintomiouze',
  display_name: 'BrainToMiouze',
  version: MCP_VERSION,
  description: 'Écrire et modifier vos partitions depuis Claude, sur votre ordinateur.',
  author: { name: 'André Pelletier' },
  license: 'MIT',
  server: {
    type: 'node',
    entry_point: 'server/server.js',
    mcp_config: {
      command: 'node',
      args: ['${__dirname}/server/server.js'],
      env: { BTM_SCORES_DIR: '${user_config.scores_dir}' },
    },
  },
  user_config: {
    scores_dir: {
      type: 'directory',
      title: 'Dossier des partitions',
      description: 'Claude ne lit et n’écrit que dans ce dossier.',
      required: true,
      default: '${HOME}/BrainToMiouze',
    },
  },
  tools: TOOLS.map((tool) => ({ name: tool.name })),
  tools_generated: true,
  compatibility: { platforms: ['darwin', 'win32'], runtimes: { node: '>=20.0.0' } },
}
mkdirSync(OUT, { recursive: true })
writeFileSync(
  join(OUT, 'braintomiouze.mcpb'),
  zipSync({
    'manifest.json': Buffer.from(JSON.stringify(manifest, null, 2)),
    'server/server.js': readFileSync(join(OUT, 'server.js')),
    'server/package.json': readFileSync(join(OUT, 'package.json')),
    'icon.png': readFileSync('public/icon-512.png'),
  }),
)
console.log(`Wrote ${OUT}/server.js and ${OUT}/braintomiouze.mcpb`)
