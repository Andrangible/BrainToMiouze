<script lang="ts">
  import { onDestroy, tick } from 'svelte'
  import { relayedCommand } from '../audio/anticipate'
  import type { Dictation } from '../agent/prompt'
  import type { Suggestion } from '../session/suggest'
  import type { SpeechInput } from '../speech/input'
  import BeatMarker from './BeatMarker.svelte'
  import CountInButton from './CountInButton.svelte'
  import type { RecordingView } from './pending'
  import type { RecordingSettings } from './settings'

  interface Props {
    busy: boolean
    /** Description of the selected note, sent with the command. */
    selection?: string
    /** Why commands cannot be sent yet (e.g. no API key), shown instead of the input hint. */
    notice?: string
    /** Speech recognition; no microphone button without it (the keyboard's dictation remains). */
    speech?: SpeechInput
    /**
     * Manual mode: a dictated command waits for « Envoyer » (a new dictation adds to the text), and the
     * dictation that follows a relay too. Otherwise it is sent `autoSendDelay` ms after the phrase.
     */
    manual?: boolean
    autoSendDelay?: number
    onToggleMode?: () => void
    /** The agent asked a question: what is heard answers it instead of becoming a command. */
    answering?: boolean
    /** Answers the pending question (a choice, « ignorer », or the person's own words); false if nothing to answer. */
    onAnswer?: (said: string) => boolean
    /** The microphone starts listening (to stop a reply being read aloud). */
    onListen?: () => void
    /** `dictated`: the command is the dictated text, unchanged, with the other readings (and Whisper's). */
    onSubmit: (command: string, dictated?: Dictation) => void
    onStop: () => void
    onClearSelection: () => void
    /** Likely next commands, sent with one tap. */
    suggestions?: Suggestion[]
    onSuggest?: (suggestion: Suggestion) => void
    /** Previous commands, the last one first: ↑ and ↓ in the field go through them, as in a shell. */
    previous?: string[]
    /** The browser can record music: shows the record button. */
    recorder?: boolean
    /** A recording in progress, or its transcription. */
    recording?: RecordingView
    /** Why the last recording gave nothing ("rien entendu", microphone refused…). */
    recordNotice?: string
    onRecord?: () => void
    onFinishRecording?: () => void
    onCancelRecording?: () => void
    /** The count-in next to the record button (a right click or a long press changes the tempo). */
    countIn?: Pick<RecordingSettings, 'countIn' | 'tempo' | 'metronome'>
    onCountIn?: (patch: Partial<Pick<RecordingSettings, 'countIn' | 'tempo' | 'metronome'>>) => void
    /**
     * Relay: a dictated phrase that ends with an announcement of music ("transcris ceci") hands the
     * microphone to the music, then the dictation goes on with the rest of the command.
     */
    relay?: {
      /** The phrase so far ends with an announcement of music. */
      triggers: (phrase: string) => boolean
      /** Records the music; resolves when it has ended, with true when something was played. */
      play: () => Promise<boolean>
      /** The recognizer's last words go on after the announcement: handed over too early. */
      overrun: (before: string, final: string) => boolean
      /** Drops the music being recorded (the person was still speaking). */
      cancel: () => void
    }
  }

  let {
    busy,
    selection,
    notice,
    speech,
    manual = false,
    autoSendDelay = 1500,
    onToggleMode,
    answering = false,
    onAnswer,
    onListen,
    onSubmit,
    onStop,
    onClearSelection,
    suggestions = [],
    onSuggest,
    previous = [],
    recorder = false,
    recording,
    recordNotice,
    onRecord,
    onFinishRecording,
    onCancelRecording,
    countIn,
    onCountIn,
    relay,
  }: Props = $props()
  let text = $state('')
  let field: HTMLInputElement | undefined = $state()
  /** The previous command shown by ↑ (-1: none), and what was in the field before. */
  let recalled = -1
  let draft = ''
  let listening = $state(false)
  let sendingSoon = $state(false)
  let voiceNotice = $state<string | undefined>()
  let timer: ReturnType<typeof setTimeout> | undefined
  /** Relay: the music is being played, or the dictation goes on after it. */
  let relayPhase = $state<'music' | 'continuing' | undefined>()
  let relayTimer: ReturnType<typeof setTimeout> | undefined
  /** The command was sent during the relay: it stops without sending it again. */
  let relayStop: (() => void) | undefined
  /** The relay handed over too early: the whole phrase heard, to go on with the dictation. */
  let relayOverrun: Head | undefined
  /** What was dictated before the relay handed over. */
  let relayBefore = ''
  /** The music of the relay is being recorded. */
  let relayPlaying = false
  /** Words dictated before the rest of the command, with their other readings and Whisper's. */
  interface Head {
    text: string
    alternatives: string[]
    later?: Promise<string | undefined>
  }
  /**
   * An announcement at the end of the phrase hands over once the words have not changed for this long,
   * if the browser has not ended the phrase before (its end of phrase hears hesitations, the words do
   * not). 400 ms cut André's "transcrit ceci à partir de la mesure 3" after "ceci".
   */
  const RELAY_PAUSE_MS = 1500
  /** After the music, the command is complete if nothing more is said within this time. */
  const RELAY_CONTINUE_MS = 3000

  const micDisabled = $derived((busy && !answering) || !!recording)
  const seconds = (value: number) =>
    value.toLocaleString('fr-FR', { maximumFractionDigits: 1, minimumFractionDigits: 1 })
  const recordingText: Record<RecordingView['phase'], string> = {
    starting: 'Ouverture du micro…',
    'count-in': 'Décompte… jouez au premier temps',
    recording: 'À vous : jouez',
    waiting: 'Enregistré, l’agent continue…',
    analyzing: 'Transcription de l’enregistrement…',
  }

  function record(): void {
    if (listening) speech?.stop()
    cancelAutoSend()
    onRecord?.()
  }

  /** ↑ and ↓ in the field: the previous commands, then back to what was being written. */
  function browse(event: KeyboardEvent): void {
    const step = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0
    if (!step || event.isComposing || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return
    if (answering || listening || relayPhase) return
    const next = recalled + step
    if (next < -1 || next >= previous.length) return
    event.preventDefault()
    if (recalled === -1) draft = text
    recalled = next
    void show(next === -1 ? draft : previous[next])
  }

  async function show(command: string): Promise<void> {
    text = command
    await tick()
    field?.setSelectionRange(text.length, text.length)
  }

  /** « Reprendre » in the history: the command in the field, ready to be sent or changed. */
  export function recall(command: string): void {
    if (answering || listening || relayPhase) return
    cancelAutoSend()
    recalled = -1
    void show(command)
    // Not with a finger: the keyboard would cover the score, and « Envoyer » is enough to send it again.
    if (!matchMedia('(pointer: coarse)').matches) field?.focus()
  }

  /** A suggestion is sent as it is; what is being written stays in the field. */
  function suggest(suggestion: Suggestion): void {
    if (busy) return
    cancelAutoSend()
    onSuggest?.(suggestion)
  }

  const showSuggestions = $derived(
    suggestions.length > 0 && !busy && !listening && !recording && !relayPhase && !sendingSoon,
  )

  /** The text last filled in by the dictation, with its other readings; sent along if unchanged. */
  let dictatedText: (Dictation & { text: string }) | undefined

  /**
   * Whisper's reading of the whole bar in manual mode: its reading of each phrase, or what the browser
   * heard where Whisper gave nothing. Undefined when no phrase has one coming.
   */
  function joinLater(
    before: Dictation & { text: string },
    heard: string,
    later: Promise<string | undefined> | undefined,
  ): Promise<string | undefined> | undefined {
    if (!before.later && !later) return undefined
    return Promise.all([before.later, later]).then(([first, second]) => joined(first ?? before.text, second ?? heard))
  }

  function send(): void {
    cancelAutoSend()
    const command = text.trim()
    // A question from the agent: what is typed (or dictated in manual mode) answers it.
    if (answering && command) {
      if (onAnswer?.(command)) {
        text = ''
        dictatedText = undefined
      }
      return
    }
    if (!command || busy) return
    // Sent during a relay: the music being played ends here (it belongs to this command), or the
    // dictation that follows it stops. A recording started with ⏺ is ended by the app.
    relayStop?.()
    if (listening && !answering) {
      dictation++
      speech?.stop()
    }
    const dictated: Dictation | undefined =
      dictatedText && dictatedText.text === command
        ? {
            alternatives: dictatedText.alternatives,
            ...(dictatedText.later ? { later: dictatedText.later } : {}),
          }
        : undefined
    dictatedText = undefined
    recalled = -1
    onSubmit(command, dictated)
    text = ''
  }

  /** Results of a dictation stopped by sending the command are ignored (they would refill the bar). */
  let dictation = 0

  /** Text dictated in manual mode adds to what is already in the bar. */
  const joined = (base: string, heard: string) => [base, heard.trim()].filter(Boolean).join(' ')

  function submit(event: SubmitEvent): void {
    event.preventDefault()
    send()
  }

  /**
   * « Arrêter » takes the place of « Envoyer »: a double click or tap on « Envoyer » would stop the
   * command it has just sent (seen in André's sessions, aborted after 7 and 11 ms).
   */
  const STOP_GUARD_MS = 600
  let busySince = 0
  $effect(() => {
    if (busy) busySince = Date.now()
  })
  function stop(): void {
    if (Date.now() - busySince < STOP_GUARD_MS) return
    onStop()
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
    const base = manual && !answering ? text.trim() : ''
    const id = ++dictation
    speech.start(
      {
        onInterim: (heard) => {
          if (answering || relayPhase || id !== dictation) return
          text = joined(base, heard)
          // A pause right after "transcris ceci": the music comes now.
          clearTimeout(relayTimer)
          if (relay?.triggers(heard))
            relayTimer = setTimeout(() => void startRelay(joined(base, heard)), RELAY_PAUSE_MS)
        },
        onFinal: (heard, alternatives, later) => {
          clearTimeout(relayTimer)
          if (id !== dictation) return
          // The last words, given when the relay stopped the dictation, go on after the announcement:
          // the person was still speaking. The music is dropped and the dictation goes on.
          const phrase = joined(base, heard)
          if (relayPhase === 'music' && !relayOverrun && relay?.overrun(relayBefore, phrase)) {
            relayOverrun = { text: phrase, alternatives: alternatives.map((reading) => joined(base, reading)), later }
            text = phrase
            // Given at once when the dictation stops (before the music starts), or a little later.
            if (relayPlaying) relay.cancel()
            return
          }
          if (relayPhase) return
          if (!answering && relay?.triggers(heard)) {
            void startRelay(joined(base, heard))
            return
          }
          if (answering) {
            if (!onAnswer?.(heard))
              voiceNotice = 'Je n’ai rien entendu. Dites « la première », « la deuxième »… ou votre réponse.'
            return
          }
          text = joined(base, heard)
          // Manual mode: the readings of each phrase follow what is already in the bar.
          const before: Dictation & { text: string } =
            dictatedText && dictatedText.text === base ? dictatedText : { text: base, alternatives: [] }
          const whisper = joinLater(before, heard, later)
          dictatedText = {
            text,
            alternatives: [
              ...before.alternatives.map((reading) => joined(reading, heard)),
              ...alternatives.map((reading) => joined(base, reading)),
            ],
            ...(whisper ? { later: whisper } : {}),
          }
          if (!manual && !busy) {
            sendingSoon = true
            timer = setTimeout(send, autoSendDelay)
          }
        },
        onEnd: () => (listening = false),
        onError: (message) => {
          voiceNotice = message
          listening = false
        },
      },
      { plain: answering, continuous: manual && !answering },
    )
  }

  /** Hands the microphone to the music, then back to the dictation for the rest of the command. */
  async function startRelay(before: string): Promise<void> {
    if (relayPhase || !relay || !speech) return
    clearTimeout(relayTimer)
    cancelAutoSend()
    relayPhase = 'music'
    relayOverrun = undefined
    relayBefore = before
    speech.stop()
    text = relayedCommand(before, '')
    let sent = false
    relayStop = () => {
      sent = true
      onFinishRecording?.()
    }
    const playing = relay.play()
    relayPlaying = true
    if (relayOverrun) relay.cancel()
    const played = await playing
    relayPlaying = false
    relayStop = undefined
    const overrun = relayOverrun
    relayOverrun = undefined
    if (sent) {
      relayPhase = undefined
      return
    }
    if (overrun) {
      // No music in the middle: the phrase goes on, and the command, sent whole, records afterwards
      // (anticipation) since it still announces music.
      continueDictation(overrun, joined)
      return
    }
    if (!played) {
      relayPhase = undefined
      text = before
      return
    }
    continueDictation({ text: before, alternatives: [] }, relayedCommand)
  }

  /** After the music (or a relay started too early), the dictation goes on with the rest of the command. */
  function continueDictation(head: Head, compose: (head: string, after: string) => string): void {
    if (!speech) return
    relayPhase = 'continuing'
    text = compose(head.text, '')
    let after = ''
    let afterAlternatives: string[] = []
    let afterLater: Promise<string | undefined> | undefined
    let finished = false
    const finish = (sendNow: boolean) => {
      if (finished) return
      finished = true
      relayStop = undefined
      clearTimeout(silence)
      relayPhase = undefined
      listening = false
      if (!sendNow) return
      text = compose(head.text, after)
      const later =
        head.later || afterLater
          ? Promise.all([head.later, afterLater]).then(([first, second]) =>
              first || second ? compose(first ?? head.text, second ?? after).trim() : undefined,
            )
          : undefined
      dictatedText = {
        text: text.trim(),
        alternatives: [
          ...afterAlternatives.map((reading) => compose(head.text, reading).trim()),
          ...head.alternatives.map((reading) => compose(reading, after).trim()),
        ],
        ...(later ? { later } : {}),
      }
      if (!manual && !busy) send()
    }
    relayStop = () => {
      finish(false)
      speech.stop()
    }
    // Nothing more said: the command is complete as it is.
    const silence = setTimeout(() => speech.stop(), RELAY_CONTINUE_MS)
    listening = true
    speech.start({
      onInterim: (heard) => {
        clearTimeout(silence)
        after = heard
        text = compose(head.text, heard)
      },
      onFinal: (heard, alternatives, later) => {
        clearTimeout(silence)
        after = heard
        afterAlternatives = alternatives
        afterLater = later
      },
      onEnd: () => finish(true),
      onError: () => finish(true),
    })
  }

  const modeTitle = $derived(
    manual
      ? 'Mode manuel : rien ne part avant « Envoyer », un enregistrement s’arrête sur « Terminer ». Passer en mode automatique'
      : 'Mode automatique : la commande dictée part à la fin de la phrase, l’enregistrement s’arrête après un silence. Passer en mode manuel',
  )

  onDestroy(() => {
    clearTimeout(timer)
    clearTimeout(relayTimer)
    speech?.stop()
  })
</script>

<form class="command-bar" onsubmit={submit}>
  {#if recording}
    <div class="recording" role="status" data-testid="recording" data-phase={recording.phase}>
      {#if recording.phase === 'analyzing' || recording.phase === 'waiting' || recording.phase === 'starting'}
        <span class="spinner" aria-hidden="true"></span>
        <span>
          {recording.midi && recording.phase === 'starting'
            ? 'Écoute du clavier MIDI…'
            : recordingText[recording.phase]}
        </span>
      {:else}
        <span class="dot" aria-hidden="true"></span>
        <!-- First, after the dot: the texts that follow change width, the marker must not move. -->
        {#if recording.beat}
          <BeatMarker clock={recording.beat} />
        {/if}
        <strong>
          {recording.midi && recording.phase === 'recording'
            ? 'À vous : jouez au clavier'
            : recordingText[recording.phase]}{manual && recording.phase === 'recording' ? ', puis « Terminer »' : ''}
        </strong>
        <span class="meta">
          {seconds(recording.seconds)} s · {recording.onsets}
          {recording.midi ? 'note' : 'attaque'}{recording.onsets > 1 ? 's' : ''}
        </span>
        <span class="level" aria-hidden="true"><span style:width="{Math.round(recording.level * 100)}%"></span></span>
        <span class="actions">
          <button type="button" class="small" onclick={onFinishRecording}>Terminer</button>
          <button type="button" class="small secondary" onclick={onCancelRecording}>Abandonner</button>
        </span>
      {/if}
    </div>
  {/if}
  {#if selection || showSuggestions || notice || voiceNotice || recordNotice || sendingSoon || relayPhase === 'continuing' || (answering && speech)}
    <div class="context">
      {#if selection}
        <span class="chip" data-testid="selection">
          Sélection : {selection}
          <button type="button" class="clear" aria-label="Effacer la sélection" onclick={onClearSelection}>×</button>
        </span>
      {/if}
      {#if showSuggestions}
        <span class="suggestions" role="group" aria-label="Commandes proposées" data-testid="suggestions">
          {#each suggestions as suggestion (suggestion.label)}
            <button type="button" class="suggestion" title={suggestion.command} onclick={() => suggest(suggestion)}>
              {suggestion.label}
            </button>
          {/each}
        </span>
      {/if}
      {#if notice}<span class="notice" role="status">{notice}</span>{/if}
      {#if relayPhase === 'continuing'}
        <span class="hint" role="status" data-testid="relay-continue">
          {manual
            ? 'Continuez la commande, puis « Envoyer ».'
            : 'Continuez la commande… (sinon, elle part telle quelle)'}
        </span>
      {:else if sendingSoon}
        <span class="hint" role="status" data-testid="sending-soon">
          Envoi dans un instant : touchez le texte pour le corriger.
        </span>
      {:else if answering && speech && !voiceNotice}
        <span class="hint" role="status">
          Répondez avec les boutons, ou au micro : « la première », « la deuxième »… ou avec vos mots.
        </span>
      {/if}
      {#if voiceNotice}<span class="notice" role="status" data-testid="voice-notice">{voiceNotice}</span>{/if}
      {#if recordNotice}<span class="notice" role="status" data-testid="record-notice">{recordNotice}</span>{/if}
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
          {#if listening}
            <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
          {:else}
            <path
              fill="currentColor"
              d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2Z"
            />
          {/if}
        </svg>
      </button>
    {/if}
    {#if recorder}
      <button
        type="button"
        class="mic record"
        class:recording={!!recording}
        aria-label="Enregistrer de la musique"
        title="Enregistrer ce que vous jouez, chantez ou tapez"
        disabled={busy || !!recording}
        onclick={record}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
          <path
            fill="currentColor"
            d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16Zm0-13a5 5 0 1 0 0 10 5 5 0 0 0 0-10Z"
          />
        </svg>
      </button>
      {#if countIn && onCountIn}
        <CountInButton
          countIn={countIn.countIn}
          tempo={countIn.tempo}
          metronome={countIn.metronome}
          disabled={!!recording}
          onChange={onCountIn}
        />
      {/if}
    {/if}
    {#if onToggleMode}
      <button
        type="button"
        class="mode"
        class:manual
        aria-label="Envoi manuel"
        aria-pressed={manual}
        title={modeTitle}
        data-testid="send-mode"
        onclick={() => {
          cancelAutoSend()
          onToggleMode()
        }}
      >
        {manual ? 'Manuel' : 'Auto'}
      </button>
    {/if}
    <input
      bind:this={field}
      bind:value={text}
      aria-label="Commande"
      placeholder={answering
        ? 'Votre réponse à la question, avec vos mots'
        : speech
          ? 'Dictez ou tapez une modification, ex. « violoncelles arpèges do mi bémol sol en triolets pendant 2 mesures »'
          : 'Décrivez une modification, ex. « Violoncelles : arpèges do-mib-sol en triolets pendant 2 mesures »'}
      autocomplete="off"
      enterkeyhint="send"
      oninput={cancelAutoSend}
      onpointerdown={cancelAutoSend}
      onkeydown={(event) => {
        if (event.key !== 'Enter') cancelAutoSend()
        browse(event)
      }}
    />
    {#if answering && text.trim()}
      <button type="submit">Répondre</button>
    {:else if busy}
      <button type="button" class="stop" onclick={stop}>Arrêter</button>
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

  .suggestions {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .suggestion {
    min-height: 34px;
    padding: 5px 12px;
    border: 1px solid var(--accent);
    border-radius: 999px;
    background: var(--panel);
    color: var(--accent);
    font: inherit;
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

  .record {
    color: var(--danger);
  }

  .mode {
    padding: 10px 8px;
    min-width: 4.2em;
    background: var(--panel);
    color: var(--muted);
    border: 1px solid var(--border);
    font-size: 0.85rem;
  }

  .mode.manual {
    color: var(--accent);
    border-color: var(--accent);
    font-weight: 600;
  }

  @media (max-width: 600px) {
    .row {
      gap: 6px;
    }

    .mic,
    .mode {
      padding: 8px 6px;
    }

    .mode {
      min-width: 0;
      font-size: 0.75rem;
    }

    button[type='submit'],
    .stop {
      padding: 10px 12px;
    }
  }

  .record.recording {
    background: var(--danger);
    border-color: var(--danger);
    color: #fff;
  }

  .recording {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    border: 1px solid var(--danger);
    border-radius: 10px;
    background: var(--panel);
    font-size: 0.9rem;
  }

  .recording .meta {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }

  .recording .actions {
    display: flex;
    gap: 6px;
    margin-left: auto;
  }

  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--danger);
    animation: pulse 1.2s ease-in-out infinite;
  }

  .level {
    width: 80px;
    height: 6px;
    border-radius: 3px;
    background: var(--border);
    overflow: hidden;
  }

  .level span {
    display: block;
    height: 100%;
    background: var(--accent);
    transition: width 0.1s linear;
  }

  .spinner {
    width: 14px;
    height: 14px;
    border: 2px solid var(--border);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  button.small {
    padding: 4px 10px;
    font-size: 0.85rem;
  }

  button.secondary {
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
    .record {
      color: var(--danger);
    }

    .record.recording {
      background: var(--danger);
      border-color: var(--danger);
      color: #fff;
    }

    .recording {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      padding: 6px 10px;
      border: 1px solid var(--danger);
      border-radius: 10px;
      background: var(--panel);
      font-size: 0.9rem;
    }

    .recording .meta {
      color: var(--muted);
      font-variant-numeric: tabular-nums;
    }

    .recording .actions {
      display: flex;
      gap: 6px;
      margin-left: auto;
    }

    .dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: var(--danger);
      animation: pulse 1.2s ease-in-out infinite;
    }

    .level {
      width: 80px;
      height: 6px;
      border-radius: 3px;
      background: var(--border);
      overflow: hidden;
    }

    .level span {
      display: block;
      height: 100%;
      background: var(--accent);
      transition: width 0.1s linear;
    }

    .spinner {
      width: 14px;
      height: 14px;
      border: 2px solid var(--border);
      border-top-color: var(--accent);
      border-radius: 50%;
      animation: spin 0.8s linear infinite;
    }

    @keyframes spin {
      to {
        transform: rotate(360deg);
      }
    }

    button.small {
      padding: 4px 10px;
      font-size: 0.85rem;
    }

    button.secondary {
      background: var(--panel);
      color: var(--text);
      border: 1px solid var(--border);
    }

    .mic.listening {
      animation: none;
    }
  }
</style>
