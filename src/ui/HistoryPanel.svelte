<script lang="ts">
  import type { ToolCallLog } from '../agent/agent'
  import type { SessionEntry } from '../session/session'
  import type { PendingCommand } from './pending'

  interface Props {
    items: SessionEntry[]
    /** The command being run, with the tool calls made so far and a question to the user. */
    pending?: PendingCommand
    /** Entry that the undo button undoes. */
    undoableId?: number
    onUndo: () => void
  }

  let { items, pending, undoableId, onUndo }: Props = $props()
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
</script>

<aside class="history" aria-label="Historique des commandes">
  {#if narrow && items.length > 1}
    <h2>
      <button type="button" class="fold" aria-expanded={expanded} onclick={() => (expanded = !expanded)}>
        Historique · {items.length} commandes {expanded ? '▴' : '▾'}
      </button>
    </h2>
  {:else}
    <h2>Historique</h2>
  {/if}
  {#if items.length === 0 && !pending}
    <p class="empty">Les commandes et les résumés de l’agent s’afficheront ici.</p>
  {:else}
    <ol bind:this={list}>
      {#each shown as item (item.id)}
        <li class="{item.status} {item.kind}" data-testid="history-item">
          <p class="command">
            {item.command}
            {#if item.status === 'undone'}<span class="badge">annulée</span>{/if}
          </p>
          {#if item.selection}<p class="meta">Sélection : {item.selection}</p>{/if}
          <p class="summary">{item.status === 'failed' ? '✗ ' : ''}{item.summary}</p>
          {#each item.questions as question (question.question)}
            <p class="meta">Question : {question.question}{question.answer ? ` → ${question.answer}` : ''}</p>
          {/each}
          {#each item.warnings as warning (warning)}
            <p class="warning">⚠ {warning}</p>
          {/each}
          {#if timing(item)}<p class="meta" data-testid="timing">{timing(item)}</p>{/if}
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
          {#if item.id === undoableId}
            <button type="button" class="undo" onclick={onUndo}>Annuler cette commande</button>
          {/if}
        </li>
      {/each}
      {#if pending}
        <li class="pending" data-testid="history-pending">
          <p class="command">{pending.command}</p>
          <p class="summary"><span class="spinner" aria-hidden="true"></span> L’agent travaille… {elapsed} s</p>
          {#if pending.notice}<p class="warning">{pending.notice}</p>{/if}
          {#if pending.question}
            <div class="question" data-testid="ask-user">
              <p class="command">{pending.question.question}</p>
              <div class="choices">
                {#each pending.question.choices as choice (choice)}
                  <button type="button" onclick={() => pending.question?.answer(choice)}>{choice}</button>
                {/each}
                <button type="button" class="secondary" onclick={() => pending.question?.answer(undefined)}>
                  Ignorer
                </button>
              </div>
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
    margin: 0;
    padding: 10px 14px;
    font-size: 0.95rem;
    border-bottom: 1px solid var(--border);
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
