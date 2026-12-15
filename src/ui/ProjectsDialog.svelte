<script lang="ts">
  import type { RemoteItem } from '../cloud/folder'
  import type { ProjectSummary } from '../storage/db'
  import { openAccept } from './files'
  import { lockPageScroll } from './scrollLock'

  interface Props {
    open: boolean
    projects: ProjectSummary[]
    currentId: string
    onOpen: (id: string) => void
    onDuplicate: (id: string) => void
    onDelete: (id: string) => void
    onClose: () => void
    /** Online backups, when signed in: the account, the files once listed, or why listing failed. */
    drive?: { account: string; items?: RemoteItem[]; error?: string }
    /** ISO time of a project's last online backup. */
    backedUp?: (id: string) => string | undefined
    onListDrive?: () => Promise<void>
    onOpenDrive?: (item: RemoteItem) => void
    onRename?: (id: string, title: string) => void
    /** Saves a project as a .btm file. */
    onSaveFile?: (id: string) => void
    onNew?: () => void
    onOpenFile?: (file: File) => void
  }

  let {
    open,
    projects,
    currentId,
    onOpen,
    onDuplicate,
    onDelete,
    onClose,
    drive,
    backedUp,
    onListDrive,
    onOpenDrive,
    onRename,
    onSaveFile,
    onNew,
    onOpenFile,
  }: Props = $props()

  /** Phone: the whole screen, a project's actions in a sheet at the bottom. */
  let narrow = $state(false)
  $effect(() => {
    const query = matchMedia('(max-width: 600px)')
    narrow = query.matches
    const changed = () => (narrow = query.matches)
    query.addEventListener('change', changed)
    return () => query.removeEventListener('change', changed)
  })

  let tab = $state<'browser' | 'drive'>('browser')
  let search = $state('')
  /** The project whose ⋯ menu is open, and where the menu goes in the window. */
  let menu = $state<{ id: string; top: number; right: number; up: boolean } | undefined>()
  let renaming = $state<string | undefined>()
  let draftTitle = $state('')
  let content = $state<HTMLDivElement>()
  let fileInput = $state<HTMLInputElement>()

  const fold = (text: string) =>
    text
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
  /** The open score first, then the others, most recent first; those matching the search. */
  const shown = $derived(
    [...projects.filter((p) => p.id === currentId), ...projects.filter((p) => p.id !== currentId)].filter((p) =>
      fold(p.title).includes(fold(search.trim())),
    ),
  )
  const shownDrive = $derived(
    (drive?.items ?? []).filter((item) => fold(driveTitle(item.name)).includes(fold(search.trim()))),
  )
  const menuProject = $derived(projects.find((p) => p.id === menu?.id))

  function showDrive(): void {
    tab = 'drive'
    menu = undefined
    if (drive && drive.items === undefined && !listing) void listDrive()
  }

  function openMenu(event: MouseEvent, id: string): void {
    event.stopPropagation()
    if (menu?.id === id) {
      menu = undefined
      return
    }
    const button = (event.currentTarget as HTMLElement).getBoundingClientRect()
    const box = content!.getBoundingClientRect()
    const up = button.bottom + 260 > box.bottom
    menu = {
      id,
      top: up ? button.top - box.top : button.bottom - box.top,
      right: box.right - button.right,
      up,
    }
  }

  function startRename(project: ProjectSummary): void {
    menu = undefined
    renaming = project.id
    draftTitle = project.title
  }

  function finishRename(save: boolean): void {
    const id = renaming
    renaming = undefined
    const title = draftTitle.trim()
    if (save && id && title && title !== projects.find((p) => p.id === id)?.title) onRename?.(id, title)
  }

  function fileChosen(): void {
    const file = fileInput?.files?.[0]
    if (fileInput) fileInput.value = ''
    if (file) onOpenFile?.(file)
  }
  let listing = $state(false)

  async function listDrive(): Promise<void> {
    listing = true
    try {
      await onListDrive?.()
    } finally {
      listing = false
    }
  }

  const driveDate = (iso: string) =>
    iso ? new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : ''
  const driveSize = (bytes: number) =>
    bytes < 1e6
      ? `${Math.max(1, Math.round(bytes / 1e3))} ko`
      : `${(bytes / 1e6).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Mo`
  /** « Sursis (3f2a9c1b).btm » → « Sursis ». */
  const driveTitle = (name: string) => name.replace(/\.btm$/, '').replace(/ \([0-9a-f]{8}\)/, '')

  let dialog: HTMLDialogElement
  /** The page behind does not scroll while the window is open. */
  let unlockScroll: (() => void) | undefined

  $effect(() => {
    if (open && !dialog.open) {
      tab = 'browser'
      search = ''
      menu = undefined
      renaming = undefined
      dialog.showModal()
      unlockScroll ??= lockPageScroll()
    } else if (!open && dialog.open) dialog.close()
  })
  $effect(() => () => unlockScroll?.())

  function closed(): void {
    unlockScroll?.()
    unlockScroll = undefined
    onClose()
  }

  const format = new Intl.RelativeTimeFormat('fr', { numeric: 'auto' })

  function when(updatedAt: number): string {
    const minutes = Math.round((updatedAt - Date.now()) / 60000)
    if (minutes > -1) return 'à l’instant'
    if (minutes > -60) return format.format(minutes, 'minute')
    const hours = Math.round(minutes / 60)
    if (hours > -24) return format.format(hours, 'hour')
    const days = Math.round(hours / 24)
    if (days > -7) return format.format(days, 'day')
    return new Date(updatedAt).toLocaleDateString('fr', { day: 'numeric', month: 'short', year: 'numeric' })
  }

  function details(project: ProjectSummary): string {
    const staves = project.staves === 0 ? 'vide' : `${project.staves} portée${project.staves > 1 ? 's' : ''}`
    const measures = project.staves === 0 ? '' : `, ${project.measures} mesure${project.measures > 1 ? 's' : ''}`
    const commands = `${project.commands} commande${project.commands > 1 ? 's' : ''}`
    const online = backedUp?.(project.id)
    return `${staves}${measures} · ${commands} · ${when(project.updatedAt)}${online ? ' · ☁ sauvegardée' : ''}`
  }

  function remove(project: ProjectSummary): void {
    menu = undefined
    if (confirm(`Supprimer « ${project.title} » de ce navigateur ? Cette action est définitive.`)) onDelete(project.id)
  }
</script>

<dialog bind:this={dialog} onclose={closed} aria-labelledby="projects-title" class:narrow>
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div class="content" bind:this={content} onclick={() => (menu = undefined)}>
    <header class="head">
      <div class="title-row">
        <h2 id="projects-title">Mes partitions</h2>
        <button type="button" class="icon-button" aria-label="Fermer la fenêtre" onclick={onClose}>✕</button>
      </div>
      <div class="filters">
        {#if drive}
          <div class="tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'browser'}
              onclick={() => ((tab = 'browser'), (menu = undefined))}
            >
              Ce navigateur · {projects.length}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'drive'}
              onclick={showDrive}
              data-testid="drive-list"
            >
              ☁ OneDrive{drive.items ? ` · ${drive.items.length}` : ''}
            </button>
          </div>
        {/if}
        <input type="search" placeholder="Rechercher" aria-label="Rechercher une partition" bind:value={search} />
      </div>
    </header>

    <div class="list" onscroll={() => (menu = undefined)}>
      {#if tab === 'browser'}
        {#if projects.length === 0}
          <p class="help">Aucune partition enregistrée pour l’instant.</p>
        {:else if shown.length === 0}
          <p class="help">Aucune partition ne correspond à « {search.trim()} ».</p>
        {:else}
          <ul>
            {#each shown as project (project.id)}
              <li class:current={project.id === currentId} data-testid="project-item">
                {#if renaming === project.id}
                  <!-- svelte-ignore a11y_autofocus -->
                  <input
                    class="rename"
                    aria-label="Nouveau titre"
                    bind:value={draftTitle}
                    autofocus
                    onblur={() => finishRename(true)}
                    onkeydown={(event) => {
                      if (event.key === 'Enter') finishRename(true)
                      else if (event.key === 'Escape') {
                        event.preventDefault()
                        finishRename(false)
                      }
                    }}
                  />
                {:else}
                  <button
                    type="button"
                    class="open"
                    aria-label={`Ouvrir « ${project.title} », ${details(project)}`}
                    onclick={() => onOpen(project.id)}
                    disabled={project.id === currentId}
                  >
                    <span class="title">{project.title}</span>
                    {#if project.id === currentId}<span class="badge">ouverte</span>{/if}
                    <span class="details">{details(project)}</span>
                  </button>
                {/if}
                <button
                  type="button"
                  class="more"
                  class:active={menu?.id === project.id}
                  aria-label={`Actions pour « ${project.title} »`}
                  aria-haspopup="menu"
                  aria-expanded={menu?.id === project.id}
                  onclick={(event) => openMenu(event, project.id)}
                >
                  ⋯
                </button>
              </li>
            {/each}
          </ul>
        {/if}
        <p class="help note">
          Gardées dans ce navigateur. Pour un autre appareil : ⋯ → « Enregistrer le fichier .btm », ou la sauvegarde en
          ligne (⚙ → Sauvegarde en ligne).
        </p>
      {:else if drive}
        {#if drive.items === undefined}
          <p class="help">Chargement…</p>
        {:else if drive.items.length === 0}
          <p class="help">Aucune partition sur OneDrive pour l’instant.</p>
        {:else if shownDrive.length === 0}
          <p class="help">Aucune partition ne correspond à « {search.trim()} ».</p>
        {:else}
          <ul>
            {#each shownDrive as item (item.id)}
              <li data-testid="drive-item">
                <button
                  type="button"
                  class="open"
                  aria-label={`Ouvrir « ${driveTitle(item.name)} » depuis OneDrive`}
                  onclick={() => onOpenDrive?.(item)}
                >
                  <span class="title">{driveTitle(item.name)}</span>
                  <span class="details">{driveDate(item.modified)} · {driveSize(item.size)} · {item.name}</span>
                </button>
              </li>
            {/each}
          </ul>
        {/if}
        {#if drive.error}
          <p class="help error" role="status">{drive.error}</p>
          <button type="button" class="secondary" onclick={listDrive} disabled={listing}>Réessayer</button>
        {/if}
        <p class="help note">Dossier OneDrive : Applications/BrainToMiouze ({drive.account}).</p>
      {/if}
    </div>

    {#if menu && menuProject}
      {#if narrow}<div class="scrim" aria-hidden="true"></div>{/if}
      <div
        class="menu"
        class:sheet={narrow}
        class:up={menu.up}
        role="menu"
        aria-label={`Actions pour « ${menuProject.title} »`}
        style={narrow ? '' : `top: ${menu.top}px; right: ${menu.right}px`}
      >
        {#if narrow}<div class="sheet-title">{menuProject.title}</div>{/if}
        {#if menuProject.id !== currentId}
          <button type="button" role="menuitem" onclick={() => onOpen(menuProject.id)}>Ouvrir</button>
        {/if}
        <button type="button" role="menuitem" onclick={() => onDuplicate(menuProject.id)}> Dupliquer </button>
        {#if onRename}
          <button type="button" role="menuitem" onclick={() => startRename(menuProject)}>Renommer</button>
        {/if}
        {#if onSaveFile}
          <button type="button" role="menuitem" onclick={() => onSaveFile(menuProject.id)}>
            Enregistrer le fichier .btm
          </button>
        {/if}
        <hr />
        <button type="button" role="menuitem" class="danger" onclick={() => remove(menuProject)}>Supprimer…</button>
      </div>
    {/if}

    <footer class="foot">
      <div class="buttons">
        {#if onNew}<button type="button" class="secondary" onclick={onNew}>＋ Nouvelle partition</button>{/if}
        {#if onOpenFile}
          <button type="button" class="secondary" onclick={() => fileInput?.click()}>Ouvrir un fichier…</button>
          <input
            type="file"
            class="file-input"
            accept={openAccept()}
            tabindex="-1"
            aria-hidden="true"
            data-testid="projects-open-file"
            bind:this={fileInput}
            onchange={fileChosen}
          />
        {/if}
      </div>
      <button type="button" class="secondary close" onclick={onClose}>Fermer</button>
    </footer>
  </div>
</dialog>

<style>
  /* Title, tabs and buttons stay put; only the list scrolls. */
  dialog {
    width: min(620px, calc(100vw - 32px));
    height: min(720px, 85vh);
    max-height: none;
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 0;
    background: var(--panel);
    color: var(--text);
    overflow: hidden;
  }

  dialog[open] {
    display: flex;
  }

  dialog.narrow {
    width: 100vw;
    max-width: none;
    height: 100dvh;
    margin: 0;
    border: none;
    border-radius: 0;
  }

  dialog::backdrop {
    background: rgb(0 0 0 / 0.4);
  }

  .content {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .head {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 6px 8px 12px 20px;
    border-bottom: 1px solid var(--border);
  }

  .title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .filters {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding-right: 12px;
  }

  .filters input {
    flex: 1 1 160px;
  }

  .tabs {
    display: flex;
    padding: 3px;
    border-radius: 9px;
    background: var(--bg);
    border: 1px solid var(--border);
  }

  .narrow .tabs {
    flex: 1 1 100%;
  }

  .tabs button {
    flex: 1;
    padding: 6px 12px;
    border: none;
    border-radius: 7px;
    background: none;
    color: var(--text);
  }

  .tabs button[aria-selected='true'] {
    background: var(--panel);
    font-weight: 600;
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.12);
  }

  input {
    font: inherit;
    padding: 8px 10px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg);
    color: var(--text);
    min-width: 0;
  }

  .icon-button {
    width: 44px;
    height: 44px;
    padding: 0;
    background: none;
    color: var(--text);
    font-size: 1.25rem;
  }

  .list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 14px 20px;
  }

  h2 {
    margin: 0;
    font-size: 1.15rem;
  }

  .help {
    margin: 0;
    color: var(--muted);
    font-size: 0.85rem;
  }

  .help.error {
    color: var(--danger);
  }

  .note {
    margin-top: auto;
  }

  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  li {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--bg);
  }

  li.current {
    border: 2px solid var(--accent);
    padding: 7px;
  }

  button.open {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 8px;
    padding: 4px;
    border: none;
    background: none;
    color: var(--text);
    text-align: left;
    cursor: pointer;
    white-space: normal;
  }

  button.open:disabled {
    opacity: 1;
    cursor: default;
  }

  .rename {
    flex: 1;
  }

  .title {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .details {
    flex-basis: 100%;
    color: var(--muted);
    font-size: 0.85rem;
  }

  .badge {
    font-size: 0.75rem;
    color: var(--accent);
    text-transform: uppercase;
    font-weight: 600;
  }

  button.more {
    flex: none;
    width: 44px;
    height: 44px;
    padding: 0;
    background: none;
    color: var(--muted);
    font-size: 1.3rem;
  }

  button.more.active,
  button.more:hover {
    background: var(--panel);
  }

  .menu {
    position: absolute;
    z-index: 2;
    width: 240px;
    display: flex;
    flex-direction: column;
    padding: 6px;
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 10px;
    box-shadow: 0 8px 24px rgb(0 0 0 / 0.18);
  }

  .scrim {
    position: absolute;
    inset: 0;
    z-index: 1;
    background: rgb(0 0 0 / 0.3);
  }

  .menu.up {
    transform: translateY(-100%);
  }

  .menu.sheet {
    left: 0;
    right: 0;
    bottom: 0;
    width: auto;
    transform: none;
    border-radius: 14px 14px 0 0;
    padding: 8px 8px max(12px, env(safe-area-inset-bottom));
    box-shadow: 0 -8px 24px rgb(0 0 0 / 0.18);
  }

  .sheet-title {
    padding: 10px 12px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .menu button {
    padding: 10px 12px;
    background: none;
    color: var(--text);
    text-align: left;
    border-radius: 6px;
  }

  .menu.sheet button {
    padding: 14px 12px;
  }

  .menu button:hover {
    background: var(--bg);
  }

  .menu button.danger {
    color: var(--danger);
  }

  .menu hr {
    width: 100%;
    margin: 4px 0;
    border: none;
    border-top: 1px solid var(--border);
  }

  .foot {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 12px 16px 12px 20px;
    border-top: 1px solid var(--border);
  }

  .narrow .foot {
    padding: 12px 16px max(16px, env(safe-area-inset-bottom));
  }

  /* On a phone, ✕ closes: the footer keeps the two actions. */
  .narrow .foot .close {
    display: none;
  }

  .buttons {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .narrow .buttons {
    flex: 1;
    flex-wrap: nowrap;
  }

  .narrow .buttons button {
    flex: 1;
    min-height: 48px;
  }

  .foot button {
    min-height: 44px;
  }

  .file-input {
    display: none;
  }

  button {
    padding: 8px 14px;
    border: none;
    border-radius: 8px;
    background: var(--accent);
    color: var(--accent-text);
    cursor: pointer;
    white-space: nowrap;
    font: inherit;
  }

  button.secondary {
    background: transparent;
    color: var(--text);
    border: 1px solid var(--border);
  }

  button:disabled {
    opacity: 0.6;
    cursor: default;
  }
</style>
