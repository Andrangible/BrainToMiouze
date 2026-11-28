<script lang="ts">
  import { onDestroy } from 'svelte'
  import type { SpeechInput } from '../speech/input'

  interface Props {
    busy: boolean
    /** Description of the selected note, sent with the command. */
    selection?: string
    /** Why commands cannot be sent yet (e.g. no API key), shown instead of the input hint. */
    notice?: string
    /** Speech recognition; no microphone button without it (the keyboard's dictation remains). */
    speech?: SpeechInput
    /** Send a dictated command at the end of the phrase, after `autoSendDelay` ms to correct it. */
    autoSend?: boolean
    autoSendDelay?: number
    /** The agent asked a question: what is heard answers it instead of becoming a command. */
    answering?: boolean
    /** Answers the pending question from a spoken phrase; false when no choice matches. */
    onAnswer?: (spoken: string) => boolean
    /** The microphone starts listening (to stop a reply being read aloud). */
    onListen?: () => void
    onSubmit: (command: string) => void
    onStop: () => void
    onClearSelection: () => void
  }

  let {
    busy,
    selection,
    notice,
    speech,
    autoSend = true,
    autoSendDelay = 1500,
    answering = false,
    onAnswer,
    onListen,
    onSubmit,
    onStop,
    onClearSelection,
  }: Props = $props()
  let text = $state('')
  let listening = $state(false)
  let sendingSoon = $state(false)
  let voiceNotice = $state<string | undefined>()
  let timer: ReturnType<typeof setTimeout> | undefined

  const micDisabled = $derived(busy && !answering)

  function send(): void {
    cancelAutoSend()
    const command = text.trim()
    if (!command || busy) return
    onSubmit(command)
    text = ''
  }

  function submit(event: SubmitEvent): void {
    event.preventDefault()
    send()
  }

  function cancelAutoSend(): void {
    clearTimeout(timer)
    timer = undefined
    sendingSoon = false
  }

  function toggleMic(): void {
    if (!speech) return
    if (listening) {
      speech.stop()
      return
    }
    cancelAutoSend()
    voiceNotice = undefined
    onListen?.()
    listening = true
    speech.start({
      onInterim: (heard) => {
        if (!answering) text = heard
      },
      onFinal: (heard) => {
        if (answering) {
          if (!onAnswer?.(heard))
            voiceNotice = `« ${heard} » : je n’ai pas reconnu de choix. Dites « la première », « la deuxième »…`
          return
        }
        text = heard
        if (autoSend && !busy) {
          sendingSoon = true
          timer = setTimeout(send, autoSendDelay)
        }
      },
      onEnd: () => (listening = false),
      onError: (message) => {
        voiceNotice = message
        listening = false
      },
    })
  }

  onDestroy(() => {
    clearTimeout(timer)
    speech?.stop()
  })
</script>

<form class="command-bar" onsubmit={submit}>
  {#if selection || notice || voiceNotice || sendingSoon || (answering && speech)}
    <div class="context">
      {#if selection}
        <span class="chip" data-testid="selection">
          Sélection : {selection}
          <button type="button" class="clear" aria-label="Effacer la sélection" onclick={onClearSelection}>×</button>
        </span>
      {/if}
      {#if notice}<span class="notice" role="status">{notice}</span>{/if}
      {#if sendingSoon}
        <span class="hint" role="status" data-testid="sending-soon">
          Envoi dans un instant : touchez le texte pour le corriger.
        </span>
      {:else if answering && speech && !voiceNotice}
        <span class="hint" role="status">
          Répondez à la question avec les boutons, ou au micro : « la première », « la deuxième »…
        </span>
      {/if}
      {#if voiceNotice}<span class="notice" role="status" data-testid="voice-notice">{voiceNotice}</span>{/if}
    </div>
  {/if}
  <div class="row">
    {#if speech}
      <button
        type="button"
        class="mic"
        class:listening
        aria-label={listening ? 'Arrêter la dictée' : 'Dicter une commande'}
        aria-pressed={listening}
        title={listening ? 'Arrêter la dictée' : 'Dicter une commande'}
        disabled={micDisabled}
        onclick={toggleMic}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
          <path
            fill="currentColor"
            d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2Z"
          />
        </svg>
      </button>
    {/if}
    <input
      bind:value={text}
      aria-label="Commande"
      placeholder={speech
        ? 'Dictez ou tapez une modification, ex. « violoncelles arpèges do mi bémol sol en triolets pendant 2 mesures »'
        : 'Décrivez une modification, ex. « Violoncelles : arpèges do-mib-sol en triolets pendant 2 mesures »'}
      autocomplete="off"
      enterkeyhint="send"
      oninput={cancelAutoSend}
      onpointerdown={cancelAutoSend}
      onkeydown={(event) => event.key !== 'Enter' && cancelAutoSend()}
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

  .hint {
    color: var(--muted);
  }

  .mic {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 10px 12px;
    background: var(--panel);
    color: var(--text);
    border: 1px solid var(--border);
  }

  .mic.listening {
    background: var(--danger);
    border-color: var(--danger);
    color: #fff;
    animation: pulse 1.2s ease-in-out infinite;
  }

  @keyframes pulse {
    50% {
      opacity: 0.6;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .mic.listening {
      animation: none;
    }
  }
</style>
