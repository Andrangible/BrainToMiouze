<script lang="ts">
  import { MAX_TEMPO, MIN_TEMPO } from '../engine/export/midi'

  export type PlaybackState = 'stopped' | 'loading' | 'playing'

  interface Props {
    title: string
    agentLabel: string
    agentReady: boolean
    busy: boolean
    canExport: boolean
    canUndo: boolean
    canRedo: boolean
    playback: PlaybackState
    tempo: number
    /** Where playback starts, e.g. "mesure 3", when it is not the beginning. */
    playFrom?: string
    onPlay: () => void
    onTempo: (tempo: number) => void
    onExport: () => void
    onUndo: () => void
    onRedo: () => void
    onNewScore: () => void
    onTestScore: () => void
    onSettings: () => void
  }

  let {
    title,
    agentLabel,
    agentReady,
    busy,
    canExport,
    canUndo,
    canRedo,
    playback,
    tempo,
    playFrom,
    onPlay,
    onTempo,
    onExport,
    onUndo,
    onRedo,
    onNewScore,
    onTestScore,
    onSettings,
  }: Props = $props()

  /** On a phone, the less frequent actions are in a menu. */
  let menuOpen = $state(false)

  /** Runs a menu action and closes the menu. */
  const fromMenu = (action: () => void) => () => {
    menuOpen = false
    action()
  }

  const playLabel = $derived(
    playback === 'loading'
      ? 'Chargement…'
      : playback === 'playing'
        ? 'Arrêter'
        : playFrom
          ? `Écouter (${playFrom})`
          : 'Écouter',
  )
</script>

<header class="toolbar">
  <div class="titles">
    <span class="app-name">BrainToMiouze</span>
    <span class="score-title">{title}</span>
  </div>
  <div class="actions">
    <div class="playback" role="group" aria-label="Écoute">
      <button
        type="button"
        class="play"
        class:active={playback !== 'stopped'}
        onclick={onPlay}
        disabled={!canExport && playback === 'stopped'}
        data-testid="play"
      >
        <span aria-hidden="true">{playback === 'stopped' ? '▶' : '■'}</span>
        {playLabel}
      </button>
      <label class="tempo" title="Tempo de l’écoute, en noires par minute">
        <span aria-hidden="true"><span class="quarter">♩</span> =</span>
        <input
          type="number"
          inputmode="numeric"
          min={MIN_TEMPO}
          max={MAX_TEMPO}
          step="1"
          value={tempo}
          aria-label="Tempo (noires par minute)"
          onchange={(event) => onTempo(Number(event.currentTarget.value))}
        />
      </label>
    </div>
    <button type="button" onclick={onExport} disabled={!canExport} aria-label="Exporter MusicXML">Exporter</button>
    <button
      type="button"
      class="secondary menu-toggle"
      aria-expanded={menuOpen}
      aria-controls="more-actions"
      onclick={() => (menuOpen = !menuOpen)}
    >
      Menu
    </button>
    <div id="more-actions" class="more" class:open={menuOpen}>
      <button type="button" class="secondary" onclick={fromMenu(onSettings)} data-testid="agent-button">
        <span class="dot" class:ready={agentReady}></span>{agentLabel}
      </button>
      <button type="button" class="secondary" onclick={fromMenu(onUndo)} disabled={busy || !canUndo} title="Ctrl+Z">
        Annuler
      </button>
      <button type="button" class="secondary" onclick={fromMenu(onRedo)} disabled={busy || !canRedo} title="Ctrl+Maj+Z">
        Rétablir
      </button>
      <button type="button" class="secondary" onclick={fromMenu(onNewScore)} disabled={busy}>Nouvelle partition</button>
      <button type="button" class="secondary" onclick={fromMenu(onTestScore)} disabled={busy}>Partition de test</button>
    </div>
  </div>
</header>

<style>
  .toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    padding: 12px 16px;
    padding-top: calc(12px + env(safe-area-inset-top));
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
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .actions {
    position: relative;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .playback {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .more {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .menu-toggle {
    display: none;
  }

  button {
    min-height: 36px;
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

  button.play {
    background: var(--success);
  }

  button.play.active {
    background: var(--danger);
  }

  button:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .tempo {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--muted);
    font-size: 0.9rem;
  }

  .quarter {
    font-size: 1.4em;
    line-height: 1;
  }

  .tempo input {
    width: 4.2em;
    padding: 6px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--panel);
    color: var(--text);
    font: inherit;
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

  /* Phone and narrow windows: secondary actions in a drop-down menu. */
  @media (max-width: 900px) {
    .toolbar {
      padding: 8px 12px;
      padding-top: calc(8px + env(safe-area-inset-top));
      gap: 8px;
    }

    .titles {
      flex: 1 1 100%;
      flex-direction: row;
      align-items: baseline;
      gap: 8px;
    }

    .actions {
      flex: 1 1 100%;
    }

    .menu-toggle {
      display: inline-block;
      margin-left: auto;
    }

    .more {
      display: none;
      position: absolute;
      top: calc(100% + 6px);
      right: 0;
      z-index: 10;
      flex-direction: column;
      align-items: stretch;
      min-width: 220px;
      padding: 8px;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--panel);
      box-shadow: 0 8px 24px rgb(0 0 0 / 18%);
    }

    .more.open {
      display: flex;
    }

    .more button {
      min-height: 44px;
      text-align: left;
    }
  }
</style>
