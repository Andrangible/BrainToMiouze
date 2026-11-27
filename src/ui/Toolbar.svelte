<script lang="ts">
  interface Props {
    title: string
    musicXml: string
  }

  let { title, musicXml }: Props = $props()

  function exportMusicXml(): void {
    const blob = new Blob([musicXml], { type: 'application/vnd.recordare.musicxml+xml' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'test-score.musicxml'
    link.click()
    URL.revokeObjectURL(url)
  }
</script>

<header class="toolbar">
  <div class="titles">
    <span class="app-name">BrainToMiouze</span>
    <span class="score-title">{title}</span>
  </div>
  <button type="button" onclick={exportMusicXml}>Exporter MusicXML</button>
</header>

<style>
  .toolbar {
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

  .score-title {
    color: var(--muted);
    font-size: 0.9rem;
  }

  button {
    padding: 8px 14px;
    border: none;
    border-radius: 8px;
    background: var(--accent);
    color: var(--accent-text);
    cursor: pointer;
  }

  button:hover {
    filter: brightness(1.08);
  }
</style>
