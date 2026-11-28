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
    /** Phone layout: a drawer above the command bar, showing the last entry until it is expanded. */
    compact?: boolean
  }

  let { items, pending, undoableId, onUndo, compact = false }: Props = $props()
  let list: HTMLOListElement | undefined = $state()
  let expanded = $state(false)

  const collapsed = $derived(compact && !expanded)
  /** Collapsed drawer: the command being run, or else the last entry. */
  const shown = $derived(collapsed ? (pending ? [] : items.slice(-1)) : items)

  // Keep the latest entry in view.
  $effect(() => {
    void items.length
    void pending?.calls.length
    void pending?.question
    void expanded
    if (list) list.scrollTop = list.scrollHeight
  })

  const describeCall = (call: ToolCallLog) => `${call.name} ${JSON.stringify(call.input)}`
</script>

<aside class="history" class:compact class:expanded aria-label="Historique des commandes">
  {#if compact}
    <h2>
      <button
        type="button"
        class="toggle"
        aria-expanded={expanded}
        data-testid="history-toggle"
        onclick={() => (expanded = !expanded)}
      >
        Historique{items.length > 0 ? ` (${items.length})` : ''}
        <span aria-hidden="true">{expanded ? '▾' : '▴'}</span>
      </button>
    </h2>
  {:else}
    <h2>Historique</h2>
  {/if}
  {#if items.length === 0 && !pending}
    {#if !compact}<p class="empty">Les commandes et les résumés de l’agent s’afficheront ici.</p>{/if}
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
          <p class="summary"><span class="spinner" aria-hidden="true"></span> L’agent travaille…</p>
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

  .compact h2 {
    padding: 0;
  }

  .toggle {
    display: flex;
    justify-content: space-between;
    width: 100%;
    min-height: 40px;
    padding: 8px 14px;
    border: none;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-weight: 600;
    text-align: left;
    cursor: pointer;
  }

  .compact {
    border-radius: 0;
    border-left: none;
    border-right: none;
    border-bottom: none;
  }

  .compact ol {
    max-height: 28dvh;
  }

  .compact.expanded ol {
    max-height: 60dvh;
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
