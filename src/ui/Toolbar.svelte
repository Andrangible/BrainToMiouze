<script lang="ts">
  interface Props {
    title: string
    musicXml: string
    agentLabel: string
    agentReady: boolean
    busy: boolean
    canUndo: boolean
    canRedo: boolean
    onUndo: () => void
    onRedo: () => void
    onNewScore: () => void
    onTestScore: () => void
    onSettings: () => void
    /** Control listening: idle, loading the sounds, or playing. */
    playState: 'idle' | 'loading' | 'playing'
    /** Why listening failed (no network for the sounds…), shown next to the button. */
    playError?: string
    onPlay: () => void
    onStopPlay: () => void
  }

  let {
    title,
    musicXml,
    agentLabel,
    agentReady,
    busy,
    canUndo,
    canRedo,
    onUndo,
    onRedo,
    onNewScore,
    onTestScore,
    onSettings,
    playState,
    playError,
    onPlay,
    onStopPlay,
  }: Props = $props()

  function exportMusicXml(): void {
    const blob = new Blob([musicXml], { type: 'application/vnd.recordare.musicxml+xml' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'partition'}.musicxml`
    link.click()
    URL.revokeObjectURL(url)
  }
</script>

<header class="toolbar">
  <div class="titles">
    <span class="app-name">BrainToMiouze</span>
    <span class="score-title">{title}</span>
  </div>
  <div class="actions">
    <button type="button" class="secondary" onclick={onSettings} data-testid="agent-button">
      <span class="dot" class:ready={agentReady}></span>{agentLabel}
    </button>
    <button type="button" class="secondary" onclick={onUndo} disabled={busy || !canUndo} title="Ctrl+Z">Annuler</button>
    <button type="button" class="secondary" onclick={onRedo} disabled={busy || !canRedo} title="Ctrl+Maj+Z">
      Rétablir
    </button>
    <button type="button" class="secondary" onclick={onNewScore} disabled={busy}>Nouvelle partition</button>
    <button type="button" class="secondary" onclick={onTestScore} disabled={busy}>Partition de test</button>
    {#if playState === 'idle'}
      <button
        type="button"
        class="secondary"
        onclick={onPlay}
        disabled={!musicXml}
        title="Depuis la sélection, sinon depuis le début"
      >
        ▶ Écouter
      </button>
    {:else}
      <button type="button" class="secondary playing" onclick={onStopPlay}>
        ■ {playState === 'loading' ? 'Chargement des sons…' : 'Arrêter l’écoute'}
      </button>
    {/if}
    {#if playError}<span class="play-error" role="status">{playError}</span>{/if}
    <button type="button" onclick={exportMusicXml} disabled={!musicXml}>Exporter MusicXML</button>
  </div>
</header>

<style>
  .play-error {
    color: var(--danger);
    font-size: 0.85rem;
  }

  .toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    padding: 12px 16px;
    border-bottom: 1px solid var(--border);
  }

  .titles {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .app-name {
    font-weight: 700;
    font-size: 1.1rem;
  }

  .score-title {
    color: var(--muted);
    font-size: 0.9rem;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  button {
    padding: 8px 14px;
    border: none;
    border-radius: 8px;
    background: var(--accent);
    color: var(--accent-text);
    cursor: pointer;
    font-size: 0.9rem;
  }

  button.secondary {
    background: transparent;
    color: var(--text);
    border: 1px solid var(--border);
  }

  button:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .dot {
    display: inline-block;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    margin-right: 6px;
    background: var(--danger);
  }

  .dot.ready {
    background: var(--success);
  }
</style>
