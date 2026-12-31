<script lang="ts">
  import { tick } from 'svelte'
  import { openAccept } from './files'
  import ModelButton from './ModelButton.svelte'
  import type { QuickModel } from './settings'

  interface Props {
    title: string
    musicXml: string
    agentLabel: string
    agentReady: boolean
    /** Models one tap away, the one in use marked; no button without them. */
    models?: QuickModel[]
    onModel?: (model: QuickModel) => void
    busy: boolean
    canUndo: boolean
    canRedo: boolean
    onUndo: () => void
    onRedo: () => void
    onExport: () => void
    onNewScore: () => void
    onTestScore: () => void
    onProjects: () => void
    onSaveProject: () => void
    onOpenFile: (file: File) => void
    onRename: (title: string) => void
    onSettings: () => void
    /** Control listening: idle, loading the sounds, or playing. */
    playState: 'idle' | 'loading' | 'playing'
    /** Why listening failed (no network for the sounds…), shown next to the button. */
    playError?: string
    /** Where an exported or saved file went (phone), or why a file could not be opened or saved. */
    notice?: { text: string; error: boolean }
    onPlay: () => void
    onStopPlay: () => void
    /** A take was recorded in this project: its sound can be downloaded from the menu. */
    lastSound?: string
    onDownloadSound?: () => void
    /** « Envoyer à l'analyse… »: the debug data to the chosen online folder. */
    onSendDebug?: () => void
  }

  let {
    title,
    musicXml,
    agentLabel,
    agentReady,
    models = [],
    onModel,
    busy,
    canUndo,
    canRedo,
    onUndo,
    onRedo,
    onExport,
    onNewScore,
    onTestScore,
    onProjects,
    onSaveProject,
    onOpenFile,
    onRename,
    onSettings,
    playState,
    playError,
    notice,
    onPlay,
    onStopPlay,
    lastSound,
    onDownloadSound,
    onSendDebug,
  }: Props = $props()

  let menuOpen = $state(false)
  let editing = $state(false)
  let draftTitle = $state('')
  let titleInput = $state<HTMLInputElement>()
  let fileInput: HTMLInputElement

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

  async function startRename(): Promise<void> {
    if (busy) return
    draftTitle = title
    editing = true
    await tick()
    titleInput?.select()
  }

  function finishRename(save: boolean): void {
    if (!editing) return
    editing = false
    if (save && draftTitle.trim() !== title) onRename(draftTitle)
  }

  function chooseFile(takes = false): void {
    menuOpen = false
    fileInput.accept = openAccept(undefined, takes)
    fileInput.click()
  }

  function fileChosen(): void {
    const file = fileInput.files?.[0]
    fileInput.value = ''
    if (file) onOpenFile(file)
  }
</script>

<svelte:window onclick={() => (menuOpen = false)} />

{#snippet icon(path: string)}
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d={path} /></svg>
{/snippet}

<header class="toolbar">
  <div class="titles">
    <span class="app-name">BrainToMiouze</span>
    {#if editing}
      <input
        class="score-title-input"
        aria-label="Titre de la partition"
        bind:this={titleInput}
        bind:value={draftTitle}
        maxlength="120"
        onblur={() => finishRename(true)}
        onkeydown={(event) => {
          if (event.key === 'Enter') finishRename(true)
          else if (event.key === 'Escape') finishRename(false)
        }}
      />
    {:else}
      <button
        type="button"
        class="score-title"
        onclick={startRename}
        disabled={busy}
        aria-label={`Renommer la partition « ${title} »`}
        title="Renommer la partition"
      >
        {title}
      </button>
    {/if}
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
    </button>
    {#if onModel}
      <ModelButton {models} disabled={busy} onChoose={onModel} {onSettings} />
    {/if}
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
      onclick={onExport}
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
          <button type="button" role="menuitem" class="secondary" onclick={onProjects} disabled={busy}>
            Mes partitions…
          </button>
          <button type="button" role="menuitem" class="secondary" onclick={() => chooseFile()} disabled={busy}>
            Ouvrir un fichier…
          </button>
          <button
            type="button"
            role="menuitem"
            class="secondary"
            onclick={() => chooseFile(true)}
            disabled={busy}
            title="Un son (WAV, MP3, M4A…) transcrit en notes, ou un fichier MIDI : une prise à placer par une commande"
          >
            Ouvrir une prise (audio, MIDI)…
          </button>
          <button type="button" role="menuitem" class="secondary" onclick={onSaveProject} disabled={busy}>
            Enregistrer le projet
          </button>
          {#if lastSound}
            <button type="button" role="menuitem" class="secondary" onclick={onDownloadSound}>
              Dernier enregistrement (WAV, {lastSound})
            </button>
          {/if}
          <hr />
          <button type="button" role="menuitem" class="secondary" onclick={onNewScore} disabled={busy}>
            Nouvelle partition
          </button>
          <button type="button" role="menuitem" class="secondary" onclick={onTestScore} disabled={busy}>
            Partition de test
          </button>
          {#if onSendDebug}
            <hr />
            <button type="button" role="menuitem" class="secondary" onclick={onSendDebug}>
              Envoyer à l’analyse…
            </button>
          {/if}
        </div>
      {/if}
      <input
        type="file"
        class="file-input"
        data-testid="open-file"
        accept={openAccept()}
        tabindex="-1"
        aria-hidden="true"
        bind:this={fileInput}
        onchange={fileChosen}
      />
    </div>
  </div>
  {#if playError || notice}
    <div class="notices">
      {#if playError}<span class="play-error" role="status">{playError}</span>{/if}
      {#if notice}<span class="export-notice" class:error={notice.error} role="status" data-testid="export-notice">
          {notice.text}
        </span>{/if}
    </div>
  {/if}
</header>

<style>
  /* Floats under the bar instead of growing it: a message that comes or goes must not move the score
     (nor the radial menu open on it). */
  .notices {
    position: absolute;
    top: 100%;
    left: 0;
    right: 0;
    z-index: 5;
    padding: 6px 16px;
    background: var(--bg);
    border-bottom: 1px solid var(--border);
    box-shadow: 0 2px 6px rgb(0 0 0 / 0.12);
  }

  .export-notice {
    font-size: 0.85rem;
    color: var(--muted);
    white-space: normal;
  }

  .export-notice.error {
    color: var(--danger);
  }

  .file-input {
    display: none;
  }

  .menu-items hr {
    width: 100%;
    margin: 2px 0;
    border: none;
    border-top: 1px solid var(--border);
  }

  .play-error {
    color: var(--danger);
    font-size: 0.85rem;
  }

  .toolbar {
    position: relative;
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

  button.score-title {
    padding: 0;
    border: none;
    border-radius: 4px;
    background: none;
    color: var(--muted);
    font-size: 0.9rem;
    text-align: left;
    cursor: text;
  }

  button.score-title:hover:not(:disabled) {
    color: var(--text);
    text-decoration: underline dotted;
  }

  button.score-title:disabled {
    opacity: 1;
  }

  .score-title-input {
    font: inherit;
    font-size: 0.9rem;
    padding: 2px 6px;
    border: 1px solid var(--accent);
    border-radius: 4px;
    background: var(--bg);
    color: var(--text);
    min-width: 0;
    width: min(320px, 100%);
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

  /* The gear alone, on every screen: the provider and model are in its tooltip. */
  .agent {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 52px;
    height: 36px;
    padding: 0 8px;
  }

  .agent-icon {
    display: inline-flex;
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
      gap: 6px;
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
