/**
 * A minimal MCP Apps host for mcp.spec.ts, in place of Claude Desktop: draws the view in a sandboxed frame that may
 * load nothing from the network, and passes its calls to the real server (window.callServer, in Node).
 */
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

declare global {
  interface Window {
    callServer(name: string, args: Record<string, unknown>): Promise<CallToolResult>
    /** What the view told Claude, latest last. */
    contexts: string[]
    openView(html: string, result: CallToolResult): Promise<void>
  }
}

const POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:"

document.documentElement.style.cssText = 'background:#1f1f1e;color-scheme:dark'
window.contexts = []
window.openView = async (html, result) => {
  const frame = document.createElement('iframe')
  frame.sandbox.add('allow-scripts')
  frame.style.cssText = 'width:760px;height:300px;border:0'
  document.body.append(frame)
  const bridge = new AppBridge(
    null,
    { name: 'test-host', version: '1' },
    { serverTools: {}, updateModelContext: { text: {} } },
    { hostContext: { displayMode: 'inline', availableDisplayModes: ['inline', 'fullscreen'], theme: 'dark' } },
  )
  bridge.oncalltool = ({ name, arguments: args }) => window.callServer(name, args ?? {})
  bridge.onupdatemodelcontext = async ({ content }) => {
    window.contexts.push((content ?? []).map((block) => (block.type === 'text' ? block.text : '')).join('\n'))
    return {}
  }
  bridge.onrequestdisplaymode = async ({ mode }) => ({ mode })
  bridge.onsizechange = ({ height }) => {
    if (height) frame.style.height = `${height}px`
  }
  const ready = new Promise<void>((resolve) => (bridge.oninitialized = () => resolve()))
  await bridge.connect(new PostMessageTransport(frame.contentWindow!, frame.contentWindow!))
  frame.srcdoc = html.replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="${POLICY}">`)
  await ready
  await bridge.sendToolInput({ arguments: {} })
  await bridge.sendToolResult(result)
}
