<script lang="ts">
  import { type HistoryEntry, runCommand, type ToolCallLog } from './agent/agent'
  import type { LLMProvider } from './agent/provider'
  import { createProvider, PROVIDER_LABELS, settingsProblem } from './agent/providers/index'
  import { referenceProvider } from './agent/providers/scripted'
  import { CORPUS } from './corpus/commands'
  import { createEmptyScore } from './engine/empty'
  import { toMusicXml } from './engine/export/musicxml'
  import { buildTestScore } from './engine/fixtures/testScore'
  import type { Score } from './engine/model/types'
  import { describe, locate } from './engine/query'
  import CommandBar from './ui/CommandBar.svelte'
  import type { HistoryItem } from './ui/history'
  import HistoryPanel from './ui/HistoryPanel.svelte'
  import ScoreView from './ui/ScoreView.svelte'
  import SettingsDialog from './ui/SettingsDialog.svelte'
  import { loadSettings, saveSettings, settingsFor, type StoredSettings } from './ui/settings'
  import Toolbar from './ui/Toolbar.svelte'

  // Development only: ?provider=scripted answers the corpus commands with their reference tool calls.
  const scripted = import.meta.env.DEV && new URLSearchParams(location.search).get('provider') === 'scripted'

  let score = $state.raw<Score>(createEmptyScore())
  let history = $state<HistoryItem[]>([])
  let pending = $state<{ command: string; calls: ToolCallLog[]; notice?: string } | undefined>()
  let stored = $state<StoredSettings>(loadSettings())
  let settingsOpen = $state(false)
  let selectedId = $state<string | undefined>()
  let controller: AbortController | undefined
  let nextHistoryId = 1

  const musicXml = $derived(score.staves.length > 0 ? toMusicXml(score) : '')
  const settings = $derived(settingsFor(stored))
  const problem = $derived(scripted ? undefined : settingsProblem(settings))
  const agentLabel = $derived(
    scripted
      ? 'Agent : scripté (tests)'
      : problem
        ? 'Configurer l’agent'
        : `Agent : ${PROVIDER_LABELS[settings.kind]}${settings.model ? ` · ${settings.model}` : ''}`,
  )
  const selection = $derived.by(() => {
    if (!selectedId) return undefined
    const location = locate(score, selectedId)
    return location ? `${selectedId} (${describe(location)})` : undefined
  })

  function provider(): LLMProvider {
    if (scripted) return referenceProvider((command) => CORPUS.find((entry) => entry.command === command)?.reference)
    return createProvider(settings, {
      onRetry: ({ reason, delayMs }) => {
        if (!pending) return
        const why = reason === 429 ? 'Quota atteint' : reason === 503 ? 'Fournisseur surchargé' : 'Pas de réponse'
        pending.notice = `${why}, nouvel essai${delayMs > 0 ? ` dans ${Math.round(delayMs / 1000)} s` : ''}…`
      },
    })
  }

  async function submit(command: string): Promise<void> {
    if (problem) {
      settingsOpen = true
      return
    }
    let llm: LLMProvider
    try {
      llm = provider()
    } catch (error) {
      history = [...history, failure(command, error)]
      return
    }
    controller = new AbortController()
    pending = { command, calls: [] }
    const previous: HistoryEntry[] = history.map(({ command, summary, status }) => ({ command, summary, status }))
    const usedSelection = selection
    const outcome = await runCommand({
      score,
      command,
      provider: llm,
      history: previous,
      selection: usedSelection,
      signal: controller.signal,
      onToolCall: (call) => {
        if (!pending) return
        pending.calls.push(call)
        pending.notice = undefined
      },
    })
    pending = undefined
    controller = undefined
    if (outcome.status === 'done') score = outcome.score
    history = [
      ...history,
      {
        id: nextHistoryId++,
        command,
        status: outcome.status,
        summary: outcome.summary,
        warnings: outcome.warnings,
        calls: outcome.calls,
        provider: llm.label,
        selection: usedSelection,
      },
    ]
    if (selectedId && !locate(score, selectedId)) selectedId = undefined
  }

  function failure(command: string, error: unknown): HistoryItem {
    return {
      id: nextHistoryId++,
      command,
      status: 'failed',
      summary: error instanceof Error ? error.message : String(error),
      warnings: [],
      calls: [],
      provider: '',
    }
  }

  function replaceScore(next: Score): void {
    if (history.length > 0 && !confirm('Remplacer la partition ? L’historique des commandes sera effacé.')) return
    score = next
    history = []
    selectedId = undefined
  }

  function saveAgentSettings(next: StoredSettings): void {
    stored = next
    saveSettings(next)
    settingsOpen = false
  }
</script>

<div class="app">
  <Toolbar
    title={score.title}
    {musicXml}
    {agentLabel}
    agentReady={!problem}
    busy={!!pending}
    onNewScore={() => replaceScore(createEmptyScore())}
    onTestScore={() => replaceScore(buildTestScore())}
    onSettings={() => (settingsOpen = true)}
  />
  <main>
    <section class="score-area" aria-label="Partition">
      {#if musicXml}
        <ScoreView {musicXml} bind:selectedId />
      {:else}
        <div class="empty-score" data-testid="empty-score">
          <p><strong>La partition est vide.</strong></p>
          <p>
            Décrivez ce que vous voulez écrire dans la barre en bas, par exemple « Partition pour flûte et violoncelles,
            do mineur, 4/4 ».
          </p>
          {#if problem}
            <p>
              Configurez d’abord l’agent :
              <button type="button" class="link" onclick={() => (settingsOpen = true)}>ouvrir les réglages</button>.
            </p>
          {/if}
        </div>
      {/if}
    </section>
    <HistoryPanel items={history} {pending} />
  </main>
  <CommandBar
    busy={!!pending}
    {selection}
    notice={problem}
    onSubmit={submit}
    onStop={() => controller?.abort()}
    onClearSelection={() => (selectedId = undefined)}
  />
</div>

<SettingsDialog open={settingsOpen} {stored} onSave={saveAgentSettings} onClose={() => (settingsOpen = false)} />

<style>
  .app {
    display: flex;
    flex-direction: column;
    min-height: 100vh;
    min-height: 100dvh;
  }

  main {
    flex: 1;
    display: grid;
    grid-template-columns: minmax(0, 1fr) 340px;
    gap: 16px;
    padding: 16px;
    align-items: start;
  }

  main > :global(.history) {
    position: sticky;
    top: 16px;
    max-height: calc(100dvh - 200px);
  }

  @media (max-width: 900px) {
    main {
      grid-template-columns: minmax(0, 1fr);
    }

    main > :global(.history) {
      position: static;
      max-height: 50vh;
    }
  }

  .empty-score {
    padding: 24px;
    border: 1px dashed var(--border);
    border-radius: 8px;
    background: var(--panel);
    color: var(--muted);
  }

  .empty-score p {
    margin: 0 0 8px;
  }

  .empty-score strong {
    color: var(--text);
  }

  .link {
    border: none;
    background: none;
    padding: 0;
    color: var(--accent);
    text-decoration: underline;
    cursor: pointer;
    font: inherit;
  }
</style>
