<script lang="ts">
  import { toMusicXml } from './engine/export/musicxml'
  import { buildTestScore } from './engine/fixtures/testScore'
  import { describe, locate } from './engine/query'
  import ScoreView from './ui/ScoreView.svelte'
  import Toolbar from './ui/Toolbar.svelte'

  // Milestone 1: a hard-coded test score. The agent will build scores from milestone 2 on.
  const score = buildTestScore()
  const musicXml = toMusicXml(score)

  let selectedId = $state<string | undefined>()
  const selection = $derived.by(() => {
    if (!selectedId) return undefined
    const location = locate(score, selectedId)
    return location ? describe(location) : undefined
  })
</script>

<div class="app">
  <Toolbar title={score.title} {musicXml} />
  <main>
    <ScoreView {musicXml} bind:selectedId />
  </main>
  <footer class="status" data-testid="selection">
    {#if selectedId && selection}
      <code>{selectedId}</code> {selection}
    {:else}
      Cliquez sur une note pour afficher son identifiant.
    {/if}
  </footer>
</div>

<style>
  .app {
    display: flex;
    flex-direction: column;
    min-height: 100vh;
  }

  main {
    flex: 1;
    padding: 16px;
  }

  .status {
    position: sticky;
    bottom: 0;
    padding: 10px 16px;
    border-top: 1px solid var(--border);
    background: var(--bg);
    color: var(--muted);
    font-size: 0.9rem;
  }

  .status code {
    color: var(--text);
    font-weight: 600;
    margin-right: 0.4em;
  }
</style>
