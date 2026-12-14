<script lang="ts">
  import type { RemoteItem } from '../cloud/folder'
  import type { ProjectSummary } from '../storage/db'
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
  }: Props = $props()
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
    if (confirm(`Supprimer « ${project.title} » de ce navigateur ? Cette action est définitive.`)) onDelete(project.id)
  }
</script>

<dialog bind:this={dialog} onclose={closed} aria-labelledby="projects-title">
  <div class="content">
    <h2 id="projects-title">Mes partitions</h2>
    <p class="help">
      Gardées dans ce navigateur. Pour les emporter sur un autre appareil, « Enregistrer le projet » dans le menu ⋯.
    </p>
    {#if projects.length === 0}
      <p class="help">Aucune partition enregistrée pour l’instant.</p>
    {:else}
      <ul>
        {#each projects as project (project.id)}
          <li class:current={project.id === currentId} data-testid="project-item">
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
            <div class="item-actions">
              <button
                type="button"
                class="secondary"
                aria-label={`Dupliquer « ${project.title} »`}
                onclick={() => onDuplicate(project.id)}
              >
                Dupliquer
              </button>
              <button
                type="button"
                class="secondary danger"
                aria-label={`Supprimer « ${project.title} »`}
                onclick={() => remove(project)}
              >
                Supprimer
              </button>
            </div>
          </li>
        {/each}
      </ul>
    {/if}
    {#if drive}
      <h3>Sur OneDrive</h3>
      {#if drive.items === undefined}
        <button type="button" class="secondary" onclick={listDrive} disabled={listing} data-testid="drive-list">
          {listing ? 'Chargement…' : 'Voir les partitions sauvegardées'}
        </button>
      {:else if drive.items.length === 0}
        <p class="help">Aucune partition sur OneDrive pour l’instant.</p>
      {:else}
        <ul>
          {#each drive.items as item (item.id)}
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
      {#if drive.error}<p class="help error" role="status">{drive.error}</p>{/if}
    {/if}
    <div class="actions">
      <button type="button" class="secondary" onclick={onClose}>Fermer</button>
    </div>
  </div>
</dialog>

<style>
  dialog {
    width: min(520px, calc(100vw - 32px));
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 0;
    background: var(--panel);
    color: var(--text);
    overscroll-behavior: contain;
  }

  dialog::backdrop {
    background: rgb(0 0 0 / 0.4);
  }

  .content {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 20px;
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

  h3 {
    margin: 4px 0 0;
    font-size: 1rem;
  }

  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-height: 60vh;
    overflow-y: auto;
  }

  li {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px;
    border: 1px solid var(--border);
    border-radius: 8px;
  }

  li.current {
    border-color: var(--accent);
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
  }

  button.open:disabled {
    opacity: 1;
    cursor: default;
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
  }

  .item-actions {
    display: flex;
    gap: 6px;
    flex-shrink: 0;
  }

  .item-actions button {
    padding: 6px 10px;
    font-size: 0.85rem;
  }

  .actions {
    display: flex;
    justify-content: flex-end;
  }

  button {
    padding: 8px 14px;
    border: none;
    border-radius: 8px;
    background: var(--accent);
    color: var(--accent-text);
    cursor: pointer;
    white-space: nowrap;
  }

  button.secondary {
    background: transparent;
    color: var(--text);
    border: 1px solid var(--border);
  }

  button.danger {
    color: var(--danger);
  }

  @media (max-width: 500px) {
    li {
      flex-direction: column;
      align-items: stretch;
    }

    .item-actions {
      justify-content: flex-end;
    }
  }
</style>
