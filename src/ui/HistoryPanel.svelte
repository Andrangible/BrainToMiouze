<script lang="ts">
  import type { ToolCallLog } from '../agent/agent'
  import type { HistoryItem } from './history'

  interface Props {
    items: HistoryItem[]
    /** The command being run, with the tool calls made so far. */
    pending?: { command: string; calls: ToolCallLog[]; notice?: string }
  }

  let { items, pending }: Props = $props()
  let list: HTMLOListElement | undefined = $state()

  // Keep the latest entry in view.
  $effect(() => {
    void items.length
    void pending?.calls.length
    if (list) list.scrollTop = list.scrollHeight
  })

  const describeCall = (call: ToolCallLog) => `${call.name} ${JSON.stringify(call.input)}`
</script>

<aside class="history" aria-label="Historique des commandes">
  <h2>Historique</h2>
  {#if items.length === 0 && !pending}
    <p class="empty">Les commandes et les résumés de l’agent s’afficheront ici.</p>
  {:else}
    <ol bind:this={list}>
      {#each items as item (item.id)}
        <li class={item.status} data-testid="history-item">
          <p class="command">{item.command}</p>
          {#if item.selection}<p class="meta">Sélection : {item.selection}</p>{/if}
          <p class="summary">{item.status === 'failed' ? '✗ ' : ''}{item.summary}</p>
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
        </li>
      {/each}
      {#if pending}
        <li class="pending" data-testid="history-pending">
          <p class="command">{pending.command}</p>
          <p class="summary"><span class="spinner" aria-hidden="true"></span> L’agent travaille…</p>
          {#if pending.notice}<p class="warning">{pending.notice}</p>{/if}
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
