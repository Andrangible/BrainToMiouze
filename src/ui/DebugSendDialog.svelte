<script lang="ts">
  import { lockPageScroll } from './scrollLock'
  import { failureText, isStaleAppError } from './staleApp'

  interface Props {
    open: boolean
    /** Where the data goes (« dépôt GitHub … »); undefined: no destination chosen yet. */
    destination?: string
    /** Sends the debug data with the person's message; resolves with the link to the uploaded folder. */
    onSend: (note: string, onProgress: (done: number, total: number) => void) => Promise<{ url: string; text: string }>
    onSettings: () => void
    onClose: () => void
  }

  let { open, destination, onSend, onSettings, onClose }: Props = $props()

  let dialog: HTMLDialogElement
  let unlockScroll: (() => void) | undefined
  /** The message typed before « Recharger la page » (an out-of-date page), given back after the reload. */
  const NOTE_KEY = 'btm.debugNote'
  let note = $state(takeSavedNote())
  let busy = $state(false)
  let progress = $state<string | undefined>()
  let result = $state<{ url?: string; text: string; error: boolean; stale?: boolean } | undefined>()

  function takeSavedNote(): string {
    const saved = sessionStorage.getItem(NOTE_KEY) ?? ''
    sessionStorage.removeItem(NOTE_KEY)
    return saved
  }

  function reload(): void {
    if (note) sessionStorage.setItem(NOTE_KEY, note)
    location.reload()
  }

  $effect(() => {
    if (open && !dialog.open) {
      result = undefined
      progress = undefined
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

  const megabytes = (bytes: number) =>
    `${(bytes / 1e6).toLocaleString('fr-FR', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} Mo`

  async function send(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    busy = true
    result = undefined
    progress = 'Préparation…'
    try {
      const sent = await onSend(
        note,
        (done, total) => (progress = `Envoi : ${megabytes(done)} sur ${megabytes(total)}`),
      )
      result = { ...sent, error: false }
      note = ''
    } catch (error) {
      result = { text: failureText(error), error: true, stale: isStaleAppError(error) }
    } finally {
      busy = false
      progress = undefined
    }
  }
</script>

<dialog bind:this={dialog} onclose={closed} aria-labelledby="debug-send-title">
  <form class="content" onsubmit={send}>
    <h2 id="debug-send-title">Envoyer à l’analyse</h2>
    {#if destination}
      <p class="help">
        Le journal, le projet ouvert, le son de ses prises et l’appareil, sans les clés d’API, vers le {destination}.
      </p>
      <label>
        Qu’est-ce qui n’allait pas ? (facultatif)
        <textarea
          bind:value={note}
          rows="4"
          placeholder="Ex. : à la commande 12, la flûte a pris la mauvaise mesure"
          disabled={busy}
          data-testid="debug-note"></textarea>
      </label>
      {#if progress}<p class="help" role="status">{progress}</p>{/if}
      {#if result}
        <p class="help" class:error={result.error} role="status" data-testid="debug-send-result">
          {result.text}
          {#if result.url}<a href={result.url} target="_blank" rel="noopener">Voir l’envoi</a>{/if}
          {#if result.stale}<button type="button" class="link" onclick={reload}>Recharger la page</button>{/if}
        </p>
      {/if}
      <div class="actions">
        <button type="button" class="secondary" onclick={onClose}>Fermer</button>
        <button type="submit" disabled={busy}>Envoyer</button>
      </div>
    {:else}
      <p class="help">Choisissez d’abord où envoyer les données : Réglages → Débogage → « Envoi à l’analyse ».</p>
      <div class="actions">
        <button type="button" class="secondary" onclick={onClose}>Fermer</button>
        <button type="button" onclick={onSettings}>Ouvrir les réglages</button>
      </div>
    {/if}
  </form>
</dialog>

<style>
  dialog {
    width: min(480px, calc(100vw - 32px));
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

  label {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 0.9rem;
  }

  textarea {
    font: inherit;
    resize: vertical;
  }

  .help {
    margin: 0;
    color: var(--muted);
    font-size: 0.85rem;
  }

  .help.error {
    color: var(--danger);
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

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
</style>
