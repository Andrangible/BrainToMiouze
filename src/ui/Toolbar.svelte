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

  let exportNotice = $state<string | undefined>()
  let menuOpen = $state(false)

  /** Material Design icon paths (Apache 2.0). */
  const ICONS = {
    undo: 'M12.5 8c-2.65 0-5.05.99-6.9 2.6L2 7v9h9l-3.62-3.62c1.39-1.16 3.16-1.88 5.12-1.88 3.54 0 6.55 2.31 7.6 5.5l2.37-.78C21.08 11.03 17.15 8 12.5 8z',
    redo: 'M18.4 10.6C16.55 8.99 14.15 8 11.5 8c-4.65 0-8.58 3.03-9.96 7.22L3.9 16c1.05-3.19 4.05-5.5 7.6-5.5 1.95 0 3.73.72 5.12 1.88L13 16h9V7l-3.6 3.6z',
    play: 'M8 5v14l11-7z',
    stop: 'M6 6h12v12H6z',
    export: 'M5 20h14v-2H5v2zM19 9h-4V3H9v6H5l7 7 7-7z',
    more: 'M6 10c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm12 0c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm-6 0c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z',
    settings:
      'M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.48.48 0 0 0-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.49.49 0 0 0-.59.22L2.74 8.87a.47.47 0 0 0 .12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32a.47.47 0 0 0-.12-.61l-2.01-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z',
  }

  /**
   * On a phone, the file goes to the share sheet (to open it in MuseScore); elsewhere it is downloaded.
   * Chrome on Android only shares some file types (images, audio, video, PDF, text…), not .musicxml:
   * the file is then downloaded, and the phone is told where to find it.
   */
  async function exportMusicXml(): Promise<void> {
    const name = `${title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'partition'}.musicxml`
    const type = 'application/vnd.recordare.musicxml+xml'
    const touch = matchMedia('(pointer: coarse)').matches
    const file = new File([musicXml], name, { type })
    if (touch && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title })
        return
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return
        // Sharing failed: download instead.
      }
    }
    const url = URL.createObjectURL(new Blob([musicXml], { type }))
    const link = document.createElement('a')
    link.href = url
    link.download = name
    link.click()
    URL.revokeObjectURL(url)
    if (touch) {
      exportNotice = `${name} est dans les Téléchargements : ouvrez-le depuis l’app Fichiers avec MuseScore.`
      setTimeout(() => (exportNotice = undefined), 8000)
    }
  }
</script>

<svelte:window onclick={() => (menuOpen = false)} />

{#snippet icon(path: string)}
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d={path} /></svg>
{/snippet}

<header class="toolbar">
  <div class="titles">
    <span class="app-name">BrainToMiouze</span>
    <span class="score-title">{title}</span>
  </div>
  <div class="actions">
    <button
      type="button"
      class="secondary agent"
      onclick={onSettings}
      data-testid="agent-button"
      aria-label={agentLabel}
      title={agentLabel}
    >
      <span class="dot" class:ready={agentReady}></span>
      <span class="agent-icon">{@render icon(ICONS.settings)}</span>
      <span class="agent-label">{agentLabel}</span>
    </button>
    <button
      type="button"
      class="secondary icon"
      onclick={onUndo}
      disabled={busy || !canUndo}
      aria-label="Annuler"
      title="Annuler (Ctrl+Z)"
    >
      {@render icon(ICONS.undo)}
    </button>
    <button
      type="button"
      class="secondary icon"
      onclick={onRedo}
      disabled={busy || !canRedo}
      aria-label="Rétablir"
      title="Rétablir (Ctrl+Maj+Z)"
    >
      {@render icon(ICONS.redo)}
    </button>
    {#if playState === 'idle'}
      <button
        type="button"
        class="secondary icon"
        onclick={onPlay}
        disabled={!musicXml}
        aria-label="Écouter"
        title="Écouter, depuis la sélection sinon depuis le début"
      >
        {@render icon(ICONS.play)}
      </button>
    {:else}
      <button
        type="button"
        class="secondary icon playing"
        onclick={onStopPlay}
        aria-label="Arrêter l’écoute"
        title={playState === 'loading' ? 'Chargement des sons… (toucher pour annuler)' : 'Arrêter l’écoute'}
      >
        {#if playState === 'loading'}<span class="spinner" aria-hidden="true"></span>{:else}{@render icon(
            ICONS.stop,
          )}{/if}
      </button>
    {/if}
    <button
      type="button"
      class="icon"
      onclick={exportMusicXml}
      disabled={!musicXml}
      aria-label="Exporter MusicXML"
      title="Exporter MusicXML (pour MuseScore)"
    >
      {@render icon(ICONS.export)}
    </button>
    <div class="menu">
      <button
        type="button"
        class="secondary icon"
        aria-label="Plus d’actions"
        title="Plus d’actions"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onclick={(event) => {
          event.stopPropagation()
          menuOpen = !menuOpen
        }}
      >
        {@render icon(ICONS.more)}
      </button>
      {#if menuOpen}
        <div class="menu-items" role="menu">
          <button type="button" role="menuitem" class="secondary" onclick={onNewScore} disabled={busy}>
            Nouvelle partition
          </button>
          <button type="button" role="menuitem" class="secondary" onclick={onTestScore} disabled={busy}>
            Partition de test
          </button>
        </div>
      {/if}
    </div>
  </div>
  {#if playError || exportNotice}
    <div class="notices">
      {#if playError}<span class="play-error" role="status">{playError}</span>{/if}
      {#if exportNotice}<span class="export-notice" role="status" data-testid="export-notice">{exportNotice}</span>{/if}
    </div>
  {/if}
</header>

<style>
  .notices {
    flex-basis: 100%;
  }

  .export-notice {
    font-size: 0.85rem;
    color: var(--muted);
    white-space: normal;
  }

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

  /* Icon buttons: square, the same height as the text buttons. */
  button.icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 38px;
    height: 36px;
    padding: 0;
  }

  .agent {
    display: inline-flex;
    align-items: center;
  }

  .agent-icon {
    display: none;
  }

  .menu {
    position: relative;
  }

  .menu-items {
    position: absolute;
    right: 0;
    top: calc(100% + 4px);
    z-index: 5;
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 6px;
    min-width: 190px;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--panel);
    box-shadow: 0 6px 20px rgb(0 0 0 / 0.15);
  }

  .menu-items button.secondary {
    text-align: left;
    border: none;
  }

  .spinner {
    width: 14px;
    height: 14px;
    border: 2px solid var(--border);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  /* Phone: the title on one line, then every action on one row, without scrolling. */
  @media (max-width: 700px) {
    .toolbar {
      flex-direction: column;
      align-items: stretch;
      gap: 8px;
      padding: 8px 12px;
    }

    .titles {
      flex-direction: row;
      align-items: baseline;
      gap: 8px;
    }

    .score-title {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .actions {
      flex-wrap: nowrap;
      justify-content: space-between;
    }

    .agent {
      width: 52px;
      height: 36px;
      padding: 0 8px;
      justify-content: center;
    }

    .agent-label {
      display: none;
    }

    .agent-icon {
      display: inline-flex;
    }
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
