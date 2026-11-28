<script lang="ts">
  import { onMount } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import type { LLMProvider } from './agent/provider'
  import { createProvider, PROVIDER_LABELS, settingsProblem } from './agent/providers/index'
  import { referenceProvider } from './agent/providers/scripted'
  import { ScorePlayer } from './audio/player'
  import { CORPUS } from './corpus/commands'
  import { createEmptyScore } from './engine/empty'
  import { clampTempo, performScore, toMidi, toSeconds } from './engine/export/midi'
  import { toMusicXml } from './engine/export/musicxml'
  import { buildTestScore } from './engine/fixtures/testScore'
  import type { Score } from './engine/model/types'
  import { describe, locate } from './engine/query'
  import {
    canRedo,
    canUndo,
    localIntent,
    newSession,
    redo,
    runSessionCommand,
    type SessionState,
    type UISelection,
    undo,
  } from './session/session'
  import { clearSession, loadSession, saveSession } from './storage/db'
  import CommandBar from './ui/CommandBar.svelte'
  import { exportMusicXml } from './ui/exportFile'
  import HistoryPanel from './ui/HistoryPanel.svelte'
  import type { PendingCommand } from './ui/pending'
  import { loadTempo, saveTempo, soundingIds, startMeasure, type TimedCue, timedCues } from './ui/playback'
  import ScoreView from './ui/ScoreView.svelte'
  import SettingsDialog from './ui/SettingsDialog.svelte'
  import { loadSettings, saveSettings, settingsFor, type StoredSettings } from './ui/settings'
  import Toolbar, { type PlaybackState } from './ui/Toolbar.svelte'

  // Development only: ?provider=scripted answers the corpus commands with their reference tool calls.
  const scripted = import.meta.env.DEV && new URLSearchParams(location.search).get('provider') === 'scripted'

  let session = $state.raw<SessionState>(newSession())
  let selection = $state<UISelection | undefined>()
  let pending = $state<PendingCommand | undefined>()
  let stored = $state<StoredSettings>(loadSettings())
  let settingsOpen = $state(false)
  let controller: AbortController | undefined

  /** Phone or narrow window: the history becomes a drawer above the command bar. */
  const narrow = new MediaQuery('max-width: 900px')
  const compact = $derived(narrow.current)

  const player = new ScorePlayer()
  let playback = $state<PlaybackState>('stopped')
  let playbackError = $state<string | undefined>()
  let tempo = $state(loadTempo())
  let playingIds = $state<string[]>([])
  let followFrame = 0

  const score = $derived(session.score)
  const musicXml = $derived(score.staves.length > 0 ? toMusicXml(score) : '')
  const measureIds = $derived(score.staves[0]?.measures.map((measure) => measure.id) ?? [])
  const staffIds = $derived(score.staves.map((staff) => staff.id))
  const settings = $derived(settingsFor(stored))
  const problem = $derived(scripted ? undefined : settingsProblem(settings))
  const agentLabel = $derived(
    scripted
      ? 'Agent : scripté (tests)'
      : problem
        ? 'Configurer l’agent'
        : `Agent : ${PROVIDER_LABELS[settings.kind]}${settings.model ? ` · ${settings.model}` : ''}`,
  )
  const undoableId = $derived(session.undoStack.at(-1)?.entryId)
  const firstMeasure = $derived(startMeasure(score, selection))
  const selectionLabel = $derived.by(() => {
    if (!selection) return undefined
    if (selection.kind === 'notes') {
      const location = selection.ids.length === 1 ? locate(score, selection.ids[0]) : undefined
      if (location) return `${selection.ids[0]} (${describe(location)})`
      return selection.ids.some((id) => locate(score, id)) ? `${selection.ids.length} notes` : undefined
    }
    const range = selection
    const staff = score.staves.find((s) => s.id === range.staffId)
    if (!staff) return undefined
    return `${staff.name}, ${range.from === range.to ? `mesure ${range.from}` : `mesures ${range.from}–${range.to}`}`
  })

  onMount(() => {
    // Restore the last session saved in this browser.
    void loadSession().then((saved) => {
      if (saved && session.entries.length === 0) session = saved
    })
  })

  function update(next: SessionState): void {
    session = next
    void saveSession(next)
    if (!selectionLabel) selection = undefined
  }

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

  function askUser(question: string, choices: string[]): Promise<string | undefined> {
    return new Promise((resolve) => {
      if (!pending) return resolve(undefined)
      pending.question = {
        question,
        choices,
        answer: (choice) => {
          if (pending) pending.question = undefined
          resolve(choice)
        },
      }
      controller?.signal.addEventListener('abort', () => resolve(undefined), { once: true })
    })
  }

  async function submit(command: string): Promise<void> {
    if (!localIntent(command) && problem) {
      settingsOpen = true
      return
    }
    controller = new AbortController()
    pending = { command, calls: [] }
    const next = await runSessionCommand(session, command, {
      provider,
      selection: $state.snapshot(selection),
      askUser,
      signal: controller.signal,
      onToolCall: (call) => {
        if (!pending) return
        pending.calls.push(call)
        pending.notice = undefined
      },
    })
    pending = undefined
    controller = undefined
    // A selection applies to the command it was sent with: keeping it would silently redirect the
    // next commands (their default position is the selection). It stays when the command failed.
    const last = next.entries.at(-1)
    if (selection && last?.kind === 'agent' && last.status === 'done') selection = undefined
    update(next)
  }

  function replaceScore(next: Score): void {
    if (session.entries.length > 0 && !confirm('Remplacer la partition ? L’historique des commandes sera effacé.'))
      return
    stopPlayback()
    selection = undefined
    session = newSession(next)
    void clearSession()
  }

  async function togglePlayback(): Promise<void> {
    if (playback !== 'stopped') {
      stopPlayback()
      return
    }
    const current = session.score
    const performance = performScore(current, { tempo })
    const from = toSeconds(performance.measureStarts[firstMeasure] ?? performance.length, tempo)
    playback = 'loading'
    playbackError = undefined
    try {
      const started = await player.play(toMidi(current, { tempo }), { from, onEnded: stopPlayback })
      if (!started) return
      playback = 'playing'
      follow(timedCues(performance.cues, tempo))
    } catch (error) {
      playbackError = `Écoute impossible : ${error instanceof Error ? error.message : String(error)}`
      stopPlayback()
    }
  }

  function stopPlayback(): void {
    player.stop()
    cancelAnimationFrame(followFrame)
    playback = 'stopped'
    playingIds = []
  }

  /** Highlights the sounding notes on the score while it plays. */
  function follow(cues: TimedCue[]): void {
    const step = () => {
      const time = player.position()
      if (time !== undefined) {
        const ids = soundingIds(cues, time)
        if (ids.join() !== playingIds.join()) playingIds = ids
      }
      followFrame = requestAnimationFrame(step)
    }
    cancelAnimationFrame(followFrame)
    followFrame = requestAnimationFrame(step)
  }

  function setTempo(value: number): void {
    tempo = clampTempo(value)
    saveTempo(tempo)
  }

  function exportScore(): void {
    void exportMusicXml(score.title, musicXml)
  }

  function saveAgentSettings(next: StoredSettings): void {
    stored = next
    saveSettings(next)
    settingsOpen = false
  }

  function onkeydown(event: KeyboardEvent): void {
    const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement
    if (typing || pending || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z') return
    event.preventDefault()
    if (event.shiftKey) {
      if (canRedo(session)) update(redo(session))
    } else if (canUndo(session)) {
      update(undo(session))
    }
  }
</script>

<svelte:window {onkeydown} />

<div class="app" class:compact>
  <Toolbar
    title={score.title}
    {agentLabel}
    agentReady={!problem}
    busy={!!pending}
    canExport={!!musicXml}
    canUndo={canUndo(session)}
    canRedo={canRedo(session)}
    {playback}
    {tempo}
    playFrom={firstMeasure > 0 ? `mesure ${firstMeasure + 1}` : undefined}
    onPlay={togglePlayback}
    onTempo={setTempo}
    onExport={exportScore}
    onUndo={() => update(undo(session))}
    onRedo={() => update(redo(session))}
    onNewScore={() => replaceScore(createEmptyScore())}
    onTestScore={() => replaceScore(buildTestScore())}
    onSettings={() => (settingsOpen = true)}
  />
  <main>
    <section class="score-area" aria-label="Partition">
      {#if musicXml}
        <ScoreView
          {musicXml}
          bind:selection
          highlightIds={session.lastChangedIds}
          {measureIds}
          {staffIds}
          {playingIds}
        />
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
    {#if !compact}
      <HistoryPanel items={session.entries} {pending} {undoableId} onUndo={() => update(undo(session))} />
    {/if}
  </main>
  <div class="dock">
    {#if compact}
      <HistoryPanel items={session.entries} {pending} {undoableId} onUndo={() => update(undo(session))} compact />
    {/if}
    <CommandBar
      busy={!!pending}
      selection={selectionLabel}
      notice={playbackError ?? problem}
      onSubmit={submit}
      onStop={() => controller?.abort()}
      onClearSelection={() => (selection = undefined)}
    />
  </div>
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

  .dock {
    position: sticky;
    bottom: 0;
    z-index: 2;
    background: var(--bg);
  }

  .compact main {
    grid-template-columns: minmax(0, 1fr);
    padding: 8px;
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
