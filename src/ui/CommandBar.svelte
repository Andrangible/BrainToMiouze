<script lang="ts">
  interface Props {
    busy: boolean
    /** Description of the selected note, sent with the command. */
    selection?: string
    /** Why commands cannot be sent yet (e.g. no API key), shown instead of the input hint. */
    notice?: string
    onSubmit: (command: string) => void
    onStop: () => void
    onClearSelection: () => void
  }

  let { busy, selection, notice, onSubmit, onStop, onClearSelection }: Props = $props()
  let text = $state('')

  function submit(event: SubmitEvent): void {
    event.preventDefault()
    const command = text.trim()
    if (!command || busy) return
    onSubmit(command)
    text = ''
  }
</script>

<form class="command-bar" onsubmit={submit}>
  {#if selection || notice}
    <div class="context">
      {#if selection}
        <span class="chip" data-testid="selection">
          Sélection : {selection}
          <button type="button" class="clear" aria-label="Effacer la sélection" onclick={onClearSelection}>×</button>
        </span>
      {/if}
      {#if notice}<span class="notice" role="status">{notice}</span>{/if}
    </div>
  {/if}
  <div class="row">
    <input
      bind:value={text}
      aria-label="Commande"
      placeholder="Décrivez une modification, ex. « Violoncelles : arpèges do-mib-sol en triolets pendant 2 mesures »"
      autocomplete="off"
      enterkeyhint="send"
    />
    {#if busy}
      <button type="button" class="stop" onclick={onStop}>Arrêter</button>
    {:else}
      <button type="submit" disabled={!text.trim()}>Envoyer</button>
    {/if}
  </div>
</form>

<style>
  .command-bar {
    position: sticky;
    bottom: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px 16px calc(12px + env(safe-area-inset-bottom));
    border-top: 1px solid var(--border);
    background: var(--bg);
    z-index: 1;
  }

  .context {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    font-size: 0.85rem;
  }

  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 2px 4px 2px 10px;
    border-radius: 999px;
    background: var(--panel);
    border: 1px solid var(--border);
  }

  .clear {
    border: none;
    background: transparent;
    color: var(--muted);
    font-size: 1rem;
    line-height: 1;
    padding: 2px 6px;
    cursor: pointer;
  }

  .notice {
    color: var(--danger);
  }

  .row {
    display: flex;
    gap: 8px;
  }

  input {
    flex: 1;
    min-width: 0;
    font: inherit;
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--panel);
    color: var(--text);
  }

  input:focus {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }

  button {
    padding: 10px 16px;
    border: none;
    border-radius: 10px;
    background: var(--accent);
    color: var(--accent-text);
    cursor: pointer;
  }

  button:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .stop {
    background: var(--danger);
  }
</style>
