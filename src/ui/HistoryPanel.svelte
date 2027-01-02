<script lang="ts">
  import type { ToolCallLog } from '../agent/agent'
  import { costText, entryCost, totalTokens, usageText } from '../agent/cost'
  import type { SessionEntry } from '../session/session'
  import { recallable } from '../session/suggest'
  import type { PendingCommand } from './pending'

  interface Props {
    items: SessionEntry[]
    /** The command being run, with the tool calls made so far and a question to the user. */
    pending?: PendingCommand
    /** Entry that the undo button undoes. */
    undoableId?: number
    onUndo: () => void
    /** Puts a command back in the command field, to send it again or change it (↑ on a keyboard). */
    onRecall?: (command: string) => void
    /** Sound of the captures recorded in this page, by "entry id:capture id" (object URLs). */
    captureAudio?: Record<string, string>
    /** Captures in the current score, which can be listened to. */
    captureIds?: string[]
    onPlayCapture?: (id: string) => void
    /** MIDI captures (keyboard or file): a 🎹 and a .mid to download instead of a sound. */
    midiCaptureIds?: string[]
    onDownloadMidi?: (id: string) => void
  }

  let {
    items,
    pending,
    undoableId,
    onUndo,
    onRecall,
    captureAudio = {},
    captureIds = [],
    onPlayCapture,
    midiCaptureIds = [],
    onDownloadMidi,
  }: Props = $props()
  let list: HTMLOListElement | undefined = $state()
  let now = $state(Date.now())

  // Phone (narrow screen): the history shows the last command only, and unfolds on demand.
  let narrow = $state(false)
  let expanded = $state(false)
  $effect(() => {
    const query = matchMedia('(max-width: 900px)')
    narrow = query.matches
    const listener = (event: MediaQueryListEvent) => (narrow = event.matches)
    query.addEventListener('change', listener)
    return () => query.removeEventListener('change', listener)
  })
  const shown = $derived(narrow && !expanded ? items.slice(-1) : items)

  // Folded away (any screen), kept in this browser: a thin strip on a computer, the title on a phone.
  // A question from the agent unfolds it: it is answered here.
  const FOLDED_KEY = 'braintomiouze.historyFolded'
  let folded = $state(readFolded())
  const hidden = $derived(folded && !pending?.question)

  // « Autre… »: an answer in the person's own words, when no choice fits.
  let otherOpen = $state(false)
  let otherText = $state('')
  $effect(() => {
    void pending?.question
    otherOpen = false
    otherText = ''
  })
  const focusNow = (element: HTMLElement) => element.focus()
  function answerOther(event: SubmitEvent): void {
    event.preventDefault()
    const answer = otherText.trim()
    if (answer) pending?.question?.answer(answer)
  }

  function readFolded(): boolean {
    try {
      return localStorage.getItem(FOLDED_KEY) === '1'
    } catch {
      return false
    }
  }

  function setFolded(value: boolean): void {
    folded = value
    try {
      localStorage.setItem(FOLDED_KEY, value ? '1' : '0')
    } catch {
      // Not kept; still folded until the page is reloaded.
    }
  }

  // While a command runs, the elapsed time is updated every second.
  $effect(() => {
    if (!pending) return
    now = Date.now()
    const timer = setInterval(() => (now = Date.now()), 1000)
    return () => clearInterval(timer)
  })
  const elapsed = $derived(pending ? Math.max(0, Math.round((now - pending.startedAt) / 1000)) : 0)

  // Keep the latest entry in view.
  $effect(() => {
    void items.length
    void pending?.calls.length
    void pending?.question
    if (list) list.scrollTop = list.scrollHeight
  })

  const describeCall = (call: ToolCallLog) => `${call.name} ${JSON.stringify(call.input)}`

  /** « 2 requêtes · 3,4 s », to see where the time goes. */
  function timing(item: SessionEntry): string | undefined {
    if (item.durationMs === undefined) return undefined
    const seconds = (item.durationMs / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })
    const requests = item.requests ?? 0
    const waited = item.questions.length > 0 ? ' (réponse à la question comprise)' : ''
    return `${requests} requête${requests > 1 ? 's' : ''} · ${seconds} s${waited}`
  }

  /** « ≈ 4,2 ¢ US », or the tokens when the price of the model is not known. */
  function cost(item: SessionEntry): string | undefined {
    if (!item.usage || totalTokens(item.usage) === 0) return undefined
    const dollars = entryCost(item)
    return dollars === undefined
      ? `${totalTokens(item.usage).toLocaleString('fr-FR')} jetons`
      : `≈ ${costText(dollars)}`
  }
  /** Every command of the score, the failed and undone ones included: they were paid too. */
  const total = $derived(items.reduce((sum, item) => sum + (entryCost(item) ?? 0), 0))
</script>

{#snippet chevron(path: string)}
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d={path} /></svg>
{/snippet}

<aside class="history" class:folded={hidden} class:wide={!narrow} aria-label="Historique des commandes">
  {#if hidden && !narrow}
    <!-- Computer: a thin strip, the score takes the width. -->
    <button
      type="button"
      class="strip"
      aria-expanded="false"
      aria-label="Afficher l’historique"
      title="Afficher l’historique"
      onclick={() => setFolded(false)}
    >
      {@render chevron('M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z')}
      <span class="strip-label">Historique{items.length > 0 ? ` · ${items.length}` : ''}</span>
      {#if pending}<span class="spinner" aria-label="L’agent travaille"></span>{/if}
    </button>
  {:else}
    <h2>
      {#if narrow && items.length > 1 && !hidden}
        <button type="button" class="fold" aria-expanded={expanded} onclick={() => (expanded = !expanded)}>
          Historique · {items.length} commandes {expanded ? '▴' : '▾'}
        </button>
      {:else}
        <span>
          Historique{hidden && items.length > 0 ? ` · ${items.length}` : ''}
          {#if hidden && pending}<span class="spinner" aria-label="L’agent travaille"></span>{/if}
        </span>
      {/if}
      {#if total > 0 && !hidden}
        <span class="total" title="Coût estimé de toutes les commandes de cette partition" data-testid="total-cost">
          ≈ {costText(total)}
        </span>
      {/if}
      <button
        type="button"
        class="collapse"
        aria-expanded={!hidden}
        aria-label={hidden ? 'Afficher l’historique' : 'Masquer l’historique'}
        title={hidden ? 'Afficher l’historique' : 'Masquer l’historique'}
        onclick={() => setFolded(!hidden)}
      >
        {#if narrow}
          {@render chevron(
            hidden ? 'M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6z' : 'M7.41 15.41 12 10.83l4.59 4.58L18 14l-6-6-6 6z',
          )}
        {:else}
          {@render chevron('M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z')}
        {/if}
      </button>
    </h2>
  {/if}
  {#if hidden}
    <!-- Folded: no list. -->
  {:else if items.length === 0 && !pending}
    <p class="empty">Les commandes et les résumés de l’agent s’afficheront ici.</p>
  {:else}
    <ol bind:this={list}>
      {#each shown as item (item.id)}
        <li class="{item.status} {item.kind}" data-testid="history-item">
          <p class="command">
            {item.command}
            {#if item.status === 'undone'}<span class="badge">annulée</span>{/if}
            {#if item.kind === 'import'}<span class="badge">fichier</span>{/if}
            {#if item.kind === 'manual'}<span class="badge">{item.calls.length > 0 ? 'direct' : 'menu'}</span>{/if}
          </p>
          {#if item.selection}<p class="meta">Sélection : {item.selection}</p>{/if}
          <p class="summary">{item.status === 'failed' ? '✗ ' : ''}{item.summary}</p>
          {#each item.questions as question (question.question)}
            <p class="meta">Question : {question.question}{question.answer ? ` → ${question.answer}` : ''}</p>
          {/each}
          {#each item.warnings as warning (warning)}
            <p class="warning">⚠ {warning}</p>
          {/each}
          {#each item.captures ?? [] as id (id)}
            <p class="capture" data-testid="capture">
              <span class="capture-id">{midiCaptureIds.includes(id) ? '🎹' : '🎙'} {id}</span>
              {#if captureIds.includes(id) && item.status !== 'undone'}
                <button type="button" class="link" onclick={() => onPlayCapture?.(id)}>Écouter les notes</button>
              {/if}
              {#if captureAudio[`${item.id}:${id}`]}
                <a href={captureAudio[`${item.id}:${id}`]} download="enregistrement-{id}.wav">Son (WAV)</a>
              {/if}
              {#if midiCaptureIds.includes(id) && item.status !== 'undone'}
                <button type="button" class="link" onclick={() => onDownloadMidi?.(id)}>Fichier MIDI</button>
              {/if}
            </p>
          {/each}
          {#if timing(item)}
            <p class="meta" data-testid="timing">
              {timing(item)}{#if cost(item)}{' · '}<span title={usageText(item.usage!)} data-testid="cost">
                  {cost(item)}
                </span>{/if}
            </p>
          {/if}
          {#if item.calls.length > 0}
            <details>
              <summary>{item.calls.length} appel(s) d’outils · {item.provider}</summary>
              <ul>
                {#each item.calls as call, index (index)}
                  <li class:failed-call={!call.ok}>
                    <code>{describeCall(call)}</code>
                    <span class="result">{call.result}</span>
                  </li>
                {/each}
              </ul>
            </details>
          {/if}
          <div class="entry-actions">
            {#if item.id === undoableId}
              <button type="button" class="undo" onclick={onUndo}>Annuler cette commande</button>
            {/if}
            {#if onRecall && recallable(item)}
              <button
                type="button"
                class="undo"
                title="Remettre cette commande dans la barre, pour la renvoyer ou la changer (↑ dans la barre de commande)"
                onclick={() => onRecall(recallable(item)!)}
              >
                Reprendre
              </button>
            {/if}
          </div>
        </li>
      {/each}
      {#if pending}
        <li class="pending" data-testid="history-pending">
          <p class="command">{pending.command}</p>
          <p class="summary">
            <span class="spinner" aria-hidden="true"></span>
            {pending.direct ? 'Transcription…' : 'L’agent travaille…'}
            {elapsed} s
          </p>
          {#if pending.notice}<p class="warning">{pending.notice}</p>{/if}
          {#if pending.question}
            <div class="question" data-testid="ask-user">
              <p class="command">{pending.question.question}</p>
              <div class="choices">
                {#each pending.question.choices as choice (choice)}
                  <button type="button" onclick={() => pending.question?.answer(choice)}>{choice}</button>
                {/each}
                <button
                  type="button"
                  class="secondary"
                  aria-expanded={otherOpen}
                  onclick={() => (otherOpen = !otherOpen)}
                >
                  Autre…
                </button>
                <button type="button" class="secondary" onclick={() => pending.question?.answer(undefined)}>
                  Ignorer
                </button>
              </div>
              {#if otherOpen}
                <form class="other" onsubmit={answerOther}>
                  <input
                    bind:value={otherText}
                    aria-label="Votre réponse"
                    placeholder="Votre réponse, avec vos mots"
                    autocomplete="off"
                    enterkeyhint="send"
                    use:focusNow
                  />
                  <button type="submit" disabled={!otherText.trim()}>Répondre</button>
                </form>
              {/if}
            </div>
          {/if}
          {#each pending.calls as call, index (index)}
            <p class="meta">{call.ok ? '→' : '✗'} {call.name}</p>
          {/each}
        </li>
      {/if}
    </ol>
  {/if}
</aside>

<style>
  .capture {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    margin: 4px 0 0;
    font-size: 0.85rem;
  }

  .entry-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .capture-id {
    font-weight: 600;
  }

  .capture .link {
    border: none;
    background: none;
    padding: 0;
    color: var(--accent);
    text-decoration: underline;
    cursor: pointer;
    font: inherit;
  }

  .capture a {
    color: var(--accent);
  }

  .fold {
    font: inherit;
    font-weight: 600;
    color: inherit;
    background: none;
    border: none;
    padding: 0;
    cursor: pointer;
  }

  .history {
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--panel);
  }

  h2 {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin: 0;
    padding: 6px 8px 6px 14px;
    min-height: 42px;
    font-size: 0.95rem;
    border-bottom: 1px solid var(--border);
  }

  .total {
    margin-left: auto;
    font-size: 0.8rem;
    font-weight: 400;
    color: var(--muted);
  }

  .folded h2 {
    border-bottom: none;
  }

  button.collapse {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 30px;
    padding: 0;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }

  button.collapse:hover {
    background: var(--border);
    color: var(--text);
  }

  /* Computer, folded: a narrow vertical strip at the right of the score. */
  button.strip {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    width: 40px;
    padding: 10px 0;
    border: none;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: 0.85rem;
    font-weight: 600;
    cursor: pointer;
  }

  button.strip:hover {
    background: var(--border);
  }

  .strip-label {
    writing-mode: vertical-rl;
  }

  .empty {
    margin: 0;
    padding: 14px;
    color: var(--muted);
    font-size: 0.9rem;
  }

  ol {
    flex: 1;
    min-height: 0;
    list-style: none;
    margin: 0;
    padding: 0;
    overflow-y: auto;
  }

  ol > li {
    padding: 10px 14px;
    border-bottom: 1px solid var(--border);
    font-size: 0.9rem;
  }

  p {
    margin: 0 0 4px;
    overflow-wrap: anywhere;
  }

  .command {
    font-weight: 600;
  }

  .summary {
    color: var(--text);
  }

  .failed .summary {
    color: var(--danger);
  }

  .undone {
    opacity: 0.55;
  }

  .undo,
  .redo {
    background: transparent;
  }

  li.undo .command,
  li.redo .command {
    font-weight: 400;
    color: var(--muted);
  }

  .badge {
    margin-left: 6px;
    padding: 1px 6px;
    border-radius: 999px;
    border: 1px solid var(--border);
    font-size: 0.75rem;
    font-weight: 400;
    color: var(--muted);
  }

  button.undo {
    margin-top: 4px;
    padding: 4px 10px;
    border: 1px solid var(--border);
    border-radius: 6px;
    color: var(--text);
    font: inherit;
    font-size: 0.8rem;
    cursor: pointer;
  }

  .question {
    margin-top: 6px;
    padding: 8px;
    border: 1px solid var(--accent);
    border-radius: 8px;
  }

  .choices {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .choices button {
    padding: 6px 10px;
    border: none;
    border-radius: 6px;
    background: var(--accent);
    color: var(--accent-text);
    font: inherit;
    font-size: 0.85rem;
    cursor: pointer;
  }

  .choices button.secondary {
    background: transparent;
    color: var(--text);
    border: 1px solid var(--border);
  }

  .other {
    display: flex;
    gap: 6px;
    margin-top: 6px;
  }

  .other input {
    flex: 1;
    min-width: 0;
    padding: 6px 8px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
    color: var(--text);
    font: inherit;
    font-size: 0.85rem;
  }

  .other button {
    padding: 6px 10px;
    border: none;
    border-radius: 6px;
    background: var(--accent);
    color: var(--accent-text);
    font: inherit;
    font-size: 0.85rem;
    cursor: pointer;
  }

  .other button:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .meta,
  .result {
    color: var(--muted);
    font-size: 0.8rem;
  }

  .warning {
    color: var(--warning);
    font-size: 0.85rem;
  }

  details summary {
    cursor: pointer;
    color: var(--muted);
    font-size: 0.8rem;
  }

  details ul {
    margin: 6px 0 0;
    padding-left: 16px;
  }

  details li {
    margin-bottom: 6px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  code {
    font-size: 0.75rem;
    overflow-wrap: anywhere;
  }

  .failed-call code {
    color: var(--danger);
  }

  .spinner {
    display: inline-block;
    width: 10px;
    height: 10px;
    border: 2px solid var(--muted);
    border-top-color: transparent;
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
    vertical-align: -1px;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
