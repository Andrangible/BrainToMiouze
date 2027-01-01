<script lang="ts">
  import { CLAUDE_PRICES } from '../agent/cost'
  import { CLAUDE_EFFORTS, CLAUDE_MODELS } from '../agent/providers/claude'
  import { availableModels, needsKey, PROVIDER_LABELS, type ProviderKind } from '../agent/providers/index'
  import { OPENAI_PRESETS } from '../agent/providers/openai'
  import { TRIGGERS } from '../audio/anticipate'
  import {
    DEFAULT_DEBUG,
    DEFAULT_RECORDING,
    clampTempo,
    MAX_TEMPO,
    MIN_TEMPO,
    DEFAULT_VOICE,
    sendMode,
    settingsFor,
    type StoredSettings,
    type WhisperState,
  } from './settings'
  import { lockPageScroll } from './scrollLock'
  import {
    DESTINATION_LABELS,
    emptyDestination,
    GITHUB_TOKEN_PAGE,
    openDestination,
    type DestinationKind,
  } from '../cloud/destinations'

  interface Props {
    open: boolean
    stored: StoredSettings
    /** The browser can recognize speech (not Firefox) and read text aloud. */
    speechInput: boolean
    speechOutput: boolean
    /** The browser can record the microphone (audio captures). */
    audioInput?: boolean
    /** The browser has Web MIDI (Chrome, Edge): takes can come from a MIDI keyboard. */
    midiAvailable?: boolean
    /** MIDI keyboards connected, once access is granted. */
    midiDevices?: string[]
    /** Why MIDI access failed (refused, no Web MIDI). */
    midiError?: string
    onSave: (stored: StoredSettings) => void
    onClose: () => void
    /** Builds and saves the debug .zip; resolves with a message for the person. */
    /** Whisper en renfort: where its model is. */
    whisperState?: WhisperState
    onExportDebug?: () => Promise<string>
    onClearDebug?: () => Promise<void>
    /** OneDrive account signed in, if any. */
    backupAccount?: string
    /** Name given to this device when the person gave none. */
    guessedDeviceName?: string
    /** The sign-in to OneDrive expired: nothing is saved online until the person signs in again. */
    backupExpired?: boolean
    /** Last backup, or what went wrong, for the person. */
    backupState?: string
    /** Saves the settings shown (OneDrive chosen), then leaves for Microsoft's sign-in. */
    onBackupSignIn?: (settings: StoredSettings) => void
    onBackupSignOut?: () => void
    onBackupNow?: () => void
  }

  let {
    open,
    stored,
    speechInput,
    speechOutput,
    audioInput = false,
    midiAvailable = false,
    midiDevices = [],
    midiError,
    onSave,
    onClose,
    onExportDebug,
    onClearDebug,
    backupAccount,
    guessedDeviceName = '',
    backupExpired = false,
    backupState,
    onBackupSignIn,
    onBackupSignOut,
    onBackupNow,
    whisperState = { phase: 'off' },
  }: Props = $props()
  let debugNotice = $state<string | undefined>()
  let debugBusy = $state(false)

  async function exportDebug(): Promise<void> {
    if (!onExportDebug) return
    debugBusy = true
    debugNotice = 'Préparation du fichier…'
    try {
      debugNotice = await onExportDebug()
    } catch (error) {
      debugNotice = `Échec : ${error instanceof Error ? error.message : String(error)}`
    } finally {
      debugBusy = false
    }
  }

  let uploadKind = $state<DestinationKind | ''>('')
  let uploadNotice = $state<{ text: string; error: boolean } | undefined>()
  let checking = $state(false)
  /** The upload token shown in clear, to check what was pasted; hidden again at each opening. */
  let showToken = $state(false)

  function changeUploadKind(): void {
    if (!draft.debug) return
    draft.debug.upload = uploadKind ? emptyDestination(uploadKind) : undefined
    uploadNotice = undefined
  }

  /** « Vérifier l'accès »: reads the destination with what is typed, before saving. */
  async function checkUpload(): Promise<void> {
    const destination = draft.debug?.upload
    if (!destination) return
    checking = true
    uploadNotice = { text: 'Vérification…', error: false }
    try {
      uploadNotice = { text: await openDestination($state.snapshot(destination)).check(), error: false }
    } catch (error) {
      uploadNotice = { text: error instanceof Error ? error.message : String(error), error: true }
    } finally {
      checking = false
    }
  }

  async function clearDebug(): Promise<void> {
    await onClearDebug?.()
    debugNotice = 'Journal et sons des dictées effacés.'
  }

  let dialog: HTMLDialogElement
  /** The page behind does not scroll while the window is open. */
  let unlockScroll: (() => void) | undefined
  let draft = $state<StoredSettings>({ active: 'gemini', byKind: {} })
  let models = $state<string[]>([])
  let modelsError = $state<string | undefined>()
  /** « Autre… »: the model's name is typed instead of chosen in the list. */
  let typedModel = $state(false)
  const OTHER_MODEL = '…'
  let loadingModels = $state(false)

  const kinds = Object.keys(PROVIDER_LABELS) as ProviderKind[]

  function ensure(kind: ProviderKind): void {
    draft.byKind[kind] ??= settingsFor(draft, kind)
  }

  $effect(() => {
    if (open && !dialog.open) {
      draft = structuredClone($state.snapshot(stored))
      draft.sendMode = sendMode(draft)
      draft.voice = { ...DEFAULT_VOICE, ...draft.voice }
      delete draft.voice.autoSend
      draft.recording = { ...DEFAULT_RECORDING, ...draft.recording }
      draft.debug = { ...DEFAULT_DEBUG, ...draft.debug }
      debugNotice = undefined
      uploadKind = draft.debug.upload?.kind ?? ''
      uploadNotice = undefined
      showToken = false
      ensure(draft.active)
      models = draft.active === 'claude' ? [...CLAUDE_MODELS] : []
      modelsError = undefined
      page = undefined
      active = 'agent'
      typedModel = false
      initial = JSON.stringify($state.snapshot(draft))
      dialog.showModal()
      // Claude's newest models, without a click; the ones known here stay when it fails.
      if (draft.active === 'claude' && current?.apiKey) void loadModels(true)
      body?.scrollTo({ top: 0, behavior: 'instant' })
      unlockScroll ??= lockPageScroll()
    } else if (!open && dialog.open) {
      dialog.close()
    }
  })
  $effect(() => () => unlockScroll?.())

  function closed(): void {
    initial = ''
    unlockScroll?.()
    unlockScroll = undefined
    onClose()
  }

  const current = $derived(draft.byKind[draft.active])
  const help = $derived(
    draft.active === 'claude'
      ? 'Clé créée sur platform.claude.com. Modèle par défaut : Claude Haiku 5.5, le plus rapide et le moins cher ; Sonnet 5.6 ou Opus 5.6 pour les demandes difficiles.'
      : OPENAI_PRESETS[draft.active].help,
  )

  const defaultModel = $derived(
    draft.active === 'claude'
      ? CLAUDE_MODELS[0]
      : draft.active === 'openai'
        ? ''
        : OPENAI_PRESETS[draft.active].defaultModel,
  )
  /** The models of the list, with the chosen one when it is not among them. */
  const modelChoices = $derived(current?.model && !models.includes(current.model) ? [current.model, ...models] : models)

  function changeKind(): void {
    ensure(draft.active)
    typedModel = false
    models = draft.active === 'claude' ? [...CLAUDE_MODELS] : []
    modelsError = undefined
  }

  /** Price of a Claude model, in US dollars. */
  function priceText(model: string): string {
    const prices = CLAUDE_PRICES[model.trim()]
    if (!prices) return 'Prix de ce modèle inconnu de l’application : l’historique n’affichera que les jetons.'
    const [input, output] = prices.map((price) => price.toLocaleString('fr-FR'))
    return `${input} $ US par million de jetons envoyés, ${output} $ US par million de jetons reçus.`
  }

  async function loadModels(quiet = false): Promise<void> {
    if (!current) return
    loadingModels = true
    modelsError = undefined
    try {
      const kind = draft.active
      const found = await availableModels($state.snapshot(current))
      if (kind !== draft.active) return
      if (found.length > 0) {
        models = found
        if (!quiet) typedModel = false
      } else if (!quiet) modelsError = 'Aucun modèle renvoyé.'
    } catch (error) {
      if (!quiet) modelsError = error instanceof Error ? error.message : String(error)
    } finally {
      loadingModels = false
    }
  }

  /** The window's groups of settings, in order. */
  /** « Build 42 · 18 déc. 2026, 23:41 · a9e3b6d », the time in the device's zone. */
  const buildLabel = (() => {
    const { number, commit, builtAt } = __APP_BUILD__
    const time = new Date(builtAt).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })
    return [number === null ? 'Build local' : `Build ${number}`, time, commit].join(' · ')
  })()

  const SECTIONS = [
    { id: 'agent', label: 'Modèle d’IA' },
    { id: 'dictation', label: 'Dictée et envoi' },
    { id: 'recording', label: 'Enregistrement' },
    { id: 'backup', label: 'Sauvegarde en ligne' },
    { id: 'debug', label: 'Débogage' },
  ] as const
  type SectionId = (typeof SECTIONS)[number]['id']

  /** Phone: a list of the groups, then one group at a time. Wider: the groups on the left, all of them in one scroll. */
  let narrow = $state(false)
  /** The group shown on a phone (none: the list), or the one in view on a wider screen. */
  let page = $state<SectionId | undefined>()
  let active = $state<SectionId>('agent')
  let body = $state<HTMLDivElement>()
  /** The settings as they were on opening, to tell unsaved changes. */
  let initial = $state('')

  $effect(() => {
    const query = matchMedia('(max-width: 600px)')
    narrow = query.matches
    const changed = () => (narrow = query.matches)
    query.addEventListener('change', changed)
    return () => query.removeEventListener('change', changed)
  })

  const dirty = $derived(open && initial !== '' && JSON.stringify($state.snapshot(draft)) !== initial)
  const pageLabel = $derived(SECTIONS.find((section) => section.id === page)?.label)

  /** One line under each group in the phone's list: what is chosen there. */
  const summaries = $derived.by((): Record<SectionId, string> => {
    const kind = draft.active
    const model =
      current?.model ||
      (kind === 'claude'
        ? CLAUDE_MODELS[0]
        : kind === 'openai'
          ? 'modèle à choisir'
          : OPENAI_PRESETS[kind].defaultModel)
    const key = needsKey(kind) ? (current?.apiKey ? ' · clé présente' : ' · clé absente') : ''
    const voice = draft.voice
    const recording = draft.recording
    const upload = draft.debug?.upload
    return {
      agent: `${PROVIDER_LABELS[kind]} · ${model}${key}`,
      dictation: [
        draft.sendMode === 'manual' ? 'Envoi manuel' : 'Envoi automatique',
        voice?.speakReplies ? 'réponses lues' : '',
        voice?.whisperBoost ? 'Whisper' : '',
      ]
        .filter(Boolean)
        .join(' · '),
      recording: recording
        ? [
            recording.source === 'midi'
              ? 'Clavier MIDI'
              : recording.transcription === 'onsets-frames'
                ? 'Micro (piano)'
                : 'Micro',
            `♩ = ${recording.tempo}`,
            recording.countIn ? 'avec décompte' : 'sans décompte',
            recording.relay && speechInput ? 'relais' : '',
          ]
            .filter(Boolean)
            .join(' · ')
        : '',
      backup:
        draft.backup?.kind === 'onedrive'
          ? `OneDrive · ${backupExpired ? 'reconnexion nécessaire' : backupAccount ? 'connecté' : 'non connecté'}`
          : 'Ce navigateur seulement',
      debug: upload ? `Envoi à l’analyse : ${DESTINATION_LABELS[upload.kind]}` : 'Journal et export .zip',
    }
  })

  /** Wider screens: brings a group to the top of the scroll. */
  function goTo(id: SectionId): void {
    if (narrow) {
      page = id
      body?.scrollTo({ top: 0, behavior: 'instant' })
      return
    }
    const target = body?.querySelector<HTMLElement>(`[data-section="${id}"]`)
    if (!body || !target) return
    active = id
    body.scrollTo({ top: target.offsetTop - body.offsetTop - 8, behavior: 'smooth' })
  }

  /** Wider screens: the group in view is marked on the left. */
  function scrolled(): void {
    if (narrow || !body) return
    const top = body.scrollTop + body.offsetTop + 40
    let current: SectionId = 'agent'
    for (const section of body.querySelectorAll<HTMLElement>('[data-section]')) {
      if (section.offsetTop <= top) current = section.dataset.section as SectionId
    }
    // At the end of the scroll, the last group even if it is short.
    if (body.scrollTop + body.clientHeight >= body.scrollHeight - 2) current = SECTIONS.at(-1)!.id
    active = current
  }

  function save(event: SubmitEvent): void {
    event.preventDefault()
    onSave($state.snapshot(draft))
  }
</script>

<dialog bind:this={dialog} onclose={closed} aria-label="Réglages" class:narrow>
  <form onsubmit={save}>
    <header class="head">
      {#if narrow && page}
        <button type="button" class="icon-button" aria-label="Retour aux réglages" onclick={() => (page = undefined)}>
          ←
        </button>
        <h2>{pageLabel}</h2>
      {:else}
        <h2 id="settings-title">Réglages</h2>
        <button type="button" class="icon-button" aria-label="Fermer" onclick={onClose}>✕</button>
      {/if}
    </header>

    <div class="middle">
      {#if !narrow}
        <nav class="nav" aria-label="Rubriques des réglages">
          {#each SECTIONS as section (section.id)}
            <button
              type="button"
              class:active={active === section.id}
              aria-current={active === section.id ? 'true' : undefined}
              onclick={() => goTo(section.id)}
            >
              {section.label}
            </button>
          {/each}
        </nav>
      {/if}

      <div
        class="body"
        class:list-page={narrow && !page}
        bind:this={body}
        onscroll={scrolled}
        data-testid="settings-body"
      >
        {#if narrow && !page}
          <ul class="sections">
            {#each SECTIONS as section (section.id)}
              <li>
                <button type="button" onclick={() => goTo(section.id)}>
                  <span class="name">{section.label}</span>
                  <span class="summary">{summaries[section.id]}</span>
                  <span class="chevron" aria-hidden="true">›</span>
                </button>
              </li>
            {/each}
          </ul>
        {/if}

        <section data-section="agent" hidden={narrow && page !== 'agent'}>
          {#if !narrow}<h3>Modèle d’IA</h3>{/if}
          <div class="card">
            <label>
              Fournisseur
              <select bind:value={draft.active} onchange={changeKind}>
                {#each kinds as kind (kind)}
                  <option value={kind}>{PROVIDER_LABELS[kind]}</option>
                {/each}
              </select>
            </label>
            <p class="help">{help}</p>

            {#if current}
              {#if needsKey(draft.active) || draft.active === 'openai'}
                <label>
                  Clé API{needsKey(draft.active) ? '' : ' (facultative)'}
                  <input type="password" bind:value={current.apiKey} autocomplete="off" spellcheck="false" />
                </label>
              {/if}

              {#if draft.active !== 'gemini' && draft.active !== 'claude'}
                <label>
                  URL de base
                  <input
                    type="url"
                    bind:value={current.baseUrl}
                    placeholder={OPENAI_PRESETS[draft.active].baseUrl}
                    spellcheck="false"
                  />
                </label>
              {/if}

              <label>
                Modèle
                <div class="row">
                  {#if models.length > 0 && !typedModel}
                    <!-- A real list: a text field with suggestions only shows those that match its text. -->
                    <select
                      aria-label="Modèle"
                      value={current.model}
                      onchange={(event) => {
                        const chosen = event.currentTarget.value
                        if (chosen === OTHER_MODEL) typedModel = true
                        else current.model = chosen
                      }}
                    >
                      <option value="">{defaultModel ? `Par défaut (${defaultModel})` : 'Choisir un modèle'}</option>
                      {#each modelChoices as model (model)}
                        <option value={model}>{model}</option>
                      {/each}
                      <option value={OTHER_MODEL}>Autre…</option>
                    </select>
                  {:else}
                    <input
                      aria-label="Modèle"
                      bind:value={current.model}
                      placeholder={defaultModel || 'Choisir un modèle'}
                      spellcheck="false"
                    />
                  {/if}
                  <button type="button" class="secondary" onclick={() => loadModels()} disabled={loadingModels}>
                    {loadingModels ? 'Chargement…' : 'Charger la liste'}
                  </button>
                </div>
              </label>
              {#if modelsError}<p class="error">{modelsError}</p>{/if}
              {#if draft.active === 'claude'}
                <p class="help">{priceText(current.model || CLAUDE_MODELS[0])}</p>
              {/if}
              {#if models.length > 0 && draft.active !== 'claude'}
                <p class="help">{models.length} modèles disponibles.</p>
              {/if}

              {#if draft.active === 'claude'}
                <label>
                  Effort
                  <select bind:value={current.effort}>
                    {#each CLAUDE_EFFORTS as effort (effort)}
                      <option value={effort}>{effort}</option>
                    {/each}
                  </select>
                </label>
              {/if}
            {/if}
            <p class="help">
              Les clés restent dans ce navigateur et partent directement vers le fournisseur, sans passer par un
              serveur.
            </p>
          </div>
        </section>

        <section data-section="dictation" hidden={narrow && page !== 'dictation'}>
          {#if !narrow}<h3>Dictée et envoi</h3>{/if}
          <div class="card">
            <h4>Envoi</h4>
            <label class="field">
              Mode d’envoi
              <select bind:value={draft.sendMode} data-testid="send-mode-setting">
                <option value="auto">Automatique</option>
                <option value="manual">Manuel</option>
              </select>
            </label>
            <details class="more">
              <summary>En savoir plus</summary>
              <p>
                Automatique : la commande dictée part à la fin de la phrase, et un enregistrement de musique s’arrête
                après un silence. Manuel : rien ne part avant « Envoyer » (une nouvelle dictée s’ajoute au texte), et un
                enregistrement ne s’arrête que sur « Terminer » ou à l’envoi de la commande. Le bouton « Auto / Manuel »
                de la barre de commande bascule aussi.
              </p>
            </details>
          </div>
          {#if draft.voice}
            <div class="card">
              <h4>Voix</h4>
              {#if speechInput}
                <p class="help">
                  Le bouton micro de la barre de commande écoute une phrase. La reconnaissance vocale du navigateur
                  envoie le son à Google (Chrome), Microsoft (Edge) ou Apple (Safari).
                </p>
              {:else}
                <p class="help">
                  Ce navigateur n’a pas de reconnaissance vocale (Firefox) : utilisez Chrome, Edge ou Safari, ou la
                  dictée du clavier du téléphone.
                </p>
              {/if}
              <label class="check">
                <input type="checkbox" bind:checked={draft.voice.speakReplies} disabled={!speechOutput} />
                Lire à voix haute les réponses et les questions de l’agent
              </label>
              <label class="check">
                <input type="checkbox" bind:checked={draft.voice.whisperBoost} disabled={!speechInput} />
                Whisper en renfort : relire chaque dictée avec Whisper, qui entend mieux les noms de notes
              </label>
              {#if whisperState.phase === 'loading'}
                <p class="help" data-testid="whisper-state">Téléchargement du modèle : {whisperState.percent} %.</p>
              {:else if whisperState.phase === 'ready'}
                <p class="help">
                  <span data-testid="whisper-state">Modèle prêt.</span>
                  {#if !globalThis.crossOriginIsolated}
                    <span>
                      Whisper n’utilise qu’un cœur du processeur : rechargez la page pour qu’il aille plus vite.
                    </span>
                  {/if}
                </p>
              {:else if whisperState.phase === 'error'}
                <p class="error" data-testid="whisper-state">Whisper n’a pas pu se charger : {whisperState.message}</p>
              {/if}
              <details class="more">
                <summary>En savoir plus sur Whisper</summary>
                <p>
                  La commande part tout de suite avec la dictée du navigateur ; Whisper la relit en même temps, dans ce
                  navigateur (rien n’est envoyé), et l’agent corrige avant d’appliquer si Whisper a entendu autre chose.
                  Compter quelques secondes de plus par commande : environ 4 s de relecture sur un ordinateur récent,
                  bien plus sur une tablette. Le modèle (environ 250 Mo) se télécharge une fois.
                </p>
              </details>
            </div>
          {/if}
        </section>

        <section data-section="recording" hidden={narrow && page !== 'recording'}>
          {#if !narrow}<h3>Enregistrement de musique</h3>{/if}
          {#if draft.recording && (audioInput || midiAvailable)}
            <p class="help">
              Le bouton ⏺ enregistre ce que vous jouez, chantez ou tapez ; la transcription se fait dans ce navigateur,
              le son n’est envoyé nulle part.
            </p>
            <div class="card">
              <h4>Source</h4>
              {#if midiAvailable}
                <label class="field">
                  Jouer
                  <select bind:value={draft.recording.source} data-testid="recording-source">
                    <option value="microphone" disabled={!audioInput}>dans le micro (voix, piano, rythme tapé)</option>
                    <option value="midi">sur un clavier MIDI (USB)</option>
                  </select>
                </label>
                {#if draft.recording.source === 'midi'}
                  <p class="help" data-testid="midi-devices">
                    {#if midiError}
                      <span class="error">{midiError}</span>
                    {:else if stored.recording?.source !== 'midi'}
                      Enregistrez les réglages : le navigateur demandera l’accès aux claviers MIDI.
                    {:else if midiDevices.length === 0}
                      Aucun clavier MIDI branché : branchez-le en USB (il apparaît ici aussitôt).
                    {:else}
                      Clavier{midiDevices.length > 1 ? 's' : ''} : {midiDevices.join(', ')}. Les notes, la vélocité et
                      la pédale sont reçues telles quelles, sans transcription.
                    {/if}
                  </p>
                {/if}
              {:else}
                <p class="help">
                  Le micro (voix, piano, rythme tapé). Ce navigateur n’a pas d’accès aux claviers MIDI.
                </p>
              {/if}
              {#if draft.recording.source !== 'midi'}
                <label class="field">
                  Notes entendues au micro par
                  <select bind:value={draft.recording.transcription} data-testid="recording-transcription">
                    <option value="basic-pitch">Basic Pitch (voix, tout instrument)</option>
                    <option value="onsets-frames">Onsets &amp; Frames (piano seulement, plus juste)</option>
                  </select>
                </label>
              {/if}
              <details class="more">
                <summary>En savoir plus</summary>
                <p>
                  Onsets &amp; Frames, un modèle fait pour le piano, se trompe beaucoup moins sur le piano (pédale,
                  notes répétées, harmoniques) mais n’entend pas la voix ni les autres instruments ; il se télécharge
                  (31 Mo) à la première prise, puis reste dans le navigateur.
                </p>
                <p>
                  Sans décompte, le tempo est estimé. Un fichier MIDI (.mid) s’ouvre aussi par « Ouvrir un fichier… » :
                  ses notes deviennent une prise à placer.
                </p>
              </details>
            </div>
            <div class="card">
              <h4>Tempo, décompte et métronome</h4>
              <label class="check">
                <input type="checkbox" bind:checked={draft.recording.countIn} />
                Décompte d’une mesure avant de jouer (aussi par le bouton ♩ à côté de ⏺)
              </label>
              <div class="pair">
                <label class="field tempo">
                  Tempo (♩/min)
                  <input
                    type="number"
                    min={MIN_TEMPO}
                    max={MAX_TEMPO}
                    value={draft.recording.tempo}
                    title="Tempo de l’écoute de la partition, du décompte et du métronome ; aussi par un clic droit ou un appui long sur le bouton ♩"
                    onchange={(event) => (draft.recording!.tempo = clampTempo(Number(event.currentTarget.value)))}
                  />
                </label>
                <label class="field">
                  Fin après un silence de (automatique)
                  <select bind:value={draft.recording.endSilence}>
                    {#each [1.5, 2, 3, 4] as seconds (seconds)}
                      <option value={seconds}>{String(seconds).replace('.', ',')} s</option>
                    {/each}
                  </select>
                </label>
              </div>
              <label class="check">
                <input type="checkbox" bind:checked={draft.recording.metronome} disabled={!draft.recording.countIn} />
                Métronome pendant l’enregistrement ({draft.recording.source === 'midi'
                  ? 'possible sans écouteurs au clavier MIDI'
                  : 'avec des écouteurs'})
              </label>
            </div>
            <div class="card">
              <h4>Jouer au milieu d’une commande</h4>
              <label class="check">
                <input type="checkbox" bind:checked={draft.recording.anticipate} />
                Écouter dès qu’une commande annonce un motif (« insère ce motif… »), sans attendre l’agent
              </label>
              {#if speechInput}
                <label class="check">
                  <input type="checkbox" bind:checked={draft.recording.relay} />
                  Relais dictée ↔ musique : jouer au milieu d’une commande dictée
                </label>
                {#if draft.recording.relay}
                  <div class="help" data-testid="relay-help">
                    <p>
                      Dites la tournure, attendez « À vous : jouez », jouez, marquez une courte pause, puis continuez la
                      commande : « transcris ceci… [vous jouez] … à la main gauche mesure 18 ».
                    </p>
                    <details class="more">
                      <summary>Tournures qui déclenchent l’enregistrement ({TRIGGERS.length})</summary>
                      <ul class="triggers">
                        {#each TRIGGERS as trigger (trigger.label)}
                          <li>{trigger.label}</li>
                        {/each}
                      </ul>
                      <p>
                        Au milieu d’une phrase (« insère ce motif à la mesure 33 »), elles font écouter après l’envoi de
                        la commande.
                      </p>
                    </details>
                  </div>
                  <label class="field">
                    Fin de la musique après un silence de (automatique)
                    <select bind:value={draft.recording.relaySilence}>
                      {#each [0.8, 1.2, 1.5, 2] as seconds (seconds)}
                        <option value={seconds}>{String(seconds).replace('.', ',')} s</option>
                      {/each}
                    </select>
                  </label>
                {/if}
              {/if}
            </div>
          {:else}
            <p class="help">Ce navigateur ne peut pas enregistrer le micro ni écouter un clavier MIDI.</p>
          {/if}
        </section>

        <section data-section="backup" hidden={narrow && page !== 'backup'}>
          {#if !narrow}<h3>Sauvegarde en ligne</h3>{/if}
          <div class="card">
            <label>
              Sauvegarder sur
              <select
                value={draft.backup?.kind ?? ''}
                onchange={(event) =>
                  (draft.backup = event.currentTarget.value === 'onedrive' ? { kind: 'onedrive' } : undefined)}
                data-testid="backup-kind"
              >
                <option value="">Ce navigateur seulement</option>
                <option value="onedrive">OneDrive</option>
              </select>
            </label>
            <p class="help">
              Chaque partition (projet .btm et MusicXML) et le son de ses prises sont copiés en ligne quelques secondes
              après chaque changement, et se rouvrent sur un autre appareil depuis « Mes partitions ».
            </p>
            {#if draft.backup?.kind === 'onedrive'}
              <label>
                Nom de cet appareil
                <input
                  type="text"
                  value={draft.deviceName ?? ''}
                  placeholder={guessedDeviceName}
                  maxlength="40"
                  oninput={(event) => (draft.deviceName = event.currentTarget.value.trim() || undefined)}
                  data-testid="device-name"
                />
              </label>
              <p class="help">
                Écrit dans les sauvegardes, pour savoir d’où vient chaque version quand une partition a changé sur deux
                appareils.
              </p>
              {#if backupExpired}
                <p class="error" role="status" data-testid="backup-expired">
                  La connexion à OneDrive a expiré{(backupAccount ?? stored.backup?.account)
                    ? ` (${backupAccount ?? stored.backup?.account})`
                    : ''} : vos partitions ne sont plus sauvegardées en ligne. Elles restent dans ce navigateur ; celles qui
                  attendent partiront dès la reconnexion.
                </p>
                <p class="help">
                  « Se reconnecter » ouvre la page de Microsoft, puis l’application revient d’elle-même.
                </p>
                <div class="buttons">
                  <button type="button" onclick={() => onBackupSignIn?.($state.snapshot(draft))}>
                    Se reconnecter à OneDrive
                  </button>
                  <button type="button" class="secondary" onclick={onBackupSignOut}>Se déconnecter</button>
                </div>
              {:else if backupAccount}
                <p class="help" data-testid="backup-account">
                  Connecté : {backupAccount}. Dossier OneDrive : Applications/BrainToMiouze.
                </p>
                <div class="buttons">
                  <button type="button" onclick={onBackupNow}>Sauvegarder maintenant</button>
                  <button type="button" class="secondary" onclick={onBackupSignOut}>Se déconnecter</button>
                </div>
              {:else}
                <p class="help">
                  Une page de Microsoft s’ouvre pour vous connecter, puis l’application revient. Elle ne voit que son
                  dossier (Applications/BrainToMiouze), pas le reste de votre OneDrive.
                </p>
                <div class="buttons">
                  <button type="button" onclick={() => onBackupSignIn?.($state.snapshot(draft))}>
                    Se connecter à OneDrive
                  </button>
                </div>
              {/if}
              {#if backupState}<p class="help" data-testid="backup-state">{backupState}</p>{/if}
            {/if}
          </div>
        </section>

        <section data-section="debug" hidden={narrow && page !== 'debug'}>
          {#if !narrow}<h3>Débogage</h3>{/if}
          <div class="card">
            <h4>Journal</h4>
            <p class="help">
              Commandes, échanges avec le modèle, dictée, enregistrements et erreurs, pour analyser une séance d’essais.
            </p>
            {#if draft.debug}
              <label class="check">
                <input type="checkbox" bind:checked={draft.debug.keepDictationAudio} disabled={!speechInput} />
                Garder aussi le son des commandes dictées (le micro est ouvert deux fois : sur certains téléphones, la dictée
                peut en souffrir)
              </label>
              <label class="check">
                <input
                  type="checkbox"
                  bind:checked={draft.debug.micWithMidi}
                  disabled={!audioInput || !midiAvailable}
                />
                Enregistrer aussi le micro pendant une prise MIDI (pour comparer la transcription audio à ce qui a été joué)
              </label>
            {/if}
            <div class="buttons">
              <button type="button" onclick={exportDebug} disabled={debugBusy || !onExportDebug}>
                Exporter les données de débogage (.zip)
              </button>
              <button type="button" class="secondary" onclick={clearDebug} disabled={debugBusy || !onClearDebug}>
                Effacer le journal
              </button>
            </div>
            {#if debugNotice}<p class="help" data-testid="debug-notice">{debugNotice}</p>{/if}
            <details class="more">
              <summary>En savoir plus</summary>
              <p>
                L’export réunit ce journal, le projet ouvert, le son de ses prises et l’appareil dans un fichier .zip,
                sans les clés d’API.
              </p>
            </details>
          </div>
          <div class="card">
            <h4>Envoi à l’analyse</h4>
            <p class="help">
              « ⋯ → Envoyer à l’analyse… » écrit ces mêmes données, avec votre message, dans un dossier en ligne.
            </p>
            <label>
              Destination
              <select bind:value={uploadKind} onchange={changeUploadKind} data-testid="upload-kind">
                <option value="">Aucune</option>
                {#each Object.entries(DESTINATION_LABELS) as [kind, label] (kind)}
                  <option value={kind}>{label}</option>
                {/each}
              </select>
            </label>
            {#if draft.debug?.upload?.kind === 'github'}
              <label>
                Dépôt (propriétaire/nom, privé de préférence)
                <input
                  bind:value={draft.debug.upload.repo}
                  placeholder="andrangible/braintomiouze-debug"
                  spellcheck="false"
                  autocomplete="off"
                  data-testid="upload-repo"
                />
              </label>
              <label>
                Jeton d’accès
                <div class="row">
                  <input
                    type={showToken ? 'text' : 'password'}
                    bind:value={draft.debug.upload.token}
                    autocomplete="off"
                    spellcheck="false"
                    data-testid="upload-token"
                  />
                  <button
                    type="button"
                    class="secondary"
                    aria-pressed={showToken}
                    onclick={() => (showToken = !showToken)}
                    data-testid="upload-token-toggle"
                  >
                    {showToken ? 'Masquer' : 'Afficher'}
                  </button>
                </div>
              </label>
              <p class="help">
                Un jeton « fine-grained » limité à ce dépôt, avec la seule permission « Contents : Read and write » :
                <a href={GITHUB_TOKEN_PAGE} target="_blank" rel="noopener">créer le jeton sur GitHub</a> (choisir le dépôt
                dans « Repository access »). Il reste dans ce navigateur et n’entre pas dans les exports.
              </p>
              <div class="buttons">
                <button type="button" onclick={checkUpload} disabled={checking}>Vérifier l’accès</button>
              </div>
            {/if}
            {#if uploadNotice}
              <p class="help" class:error={uploadNotice.error} data-testid="upload-notice">{uploadNotice.text}</p>
            {/if}
          </div>
          <div class="card">
            <h4>Version</h4>
            <p class="help" data-testid="build-info">{buildLabel}</p>
          </div>
        </section>
      </div>
    </div>

    <footer class="foot">
      <span class="unsaved">{dirty ? '● Modifications non enregistrées' : ''}</span>
      <div class="buttons">
        <button type="button" class="secondary" onclick={onClose}>Annuler</button>
        <button type="submit">Enregistrer</button>
      </div>
    </footer>
  </form>
</dialog>

<style>
  /* Title and buttons stay put; only the middle scrolls. */
  dialog {
    width: min(820px, calc(100vw - 32px));
    height: min(760px, 85vh);
    max-height: none;
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 0;
    background: var(--panel);
    color: var(--text);
    overflow: hidden;
  }

  dialog[open] {
    display: flex;
  }

  /* Phone: the whole screen. */
  dialog.narrow {
    width: 100vw;
    max-width: none;
    height: 100dvh;
    margin: 0;
    border: none;
    border-radius: 0;
  }

  dialog::backdrop {
    background: rgb(0 0 0 / 0.4);
  }

  form {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .head {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    min-height: 56px;
    padding: 0 8px 0 20px;
    border-bottom: 1px solid var(--border);
  }

  .narrow .head {
    padding-left: 8px;
  }

  .narrow .head h2 {
    flex: 1;
  }

  .narrow .head h2:first-child {
    padding-left: 12px;
  }

  .icon-button {
    width: 44px;
    height: 44px;
    padding: 0;
    background: none;
    color: var(--text);
    font-size: 1.25rem;
  }

  .middle {
    flex: 1;
    min-height: 0;
    display: flex;
  }

  .nav {
    flex: none;
    width: 200px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 12px;
    border-right: 1px solid var(--border);
  }

  .nav button {
    text-align: left;
    background: none;
    color: var(--text);
    padding: 10px 12px;
  }

  .nav button:hover {
    background: color-mix(in srgb, var(--accent) 8%, transparent);
  }

  .nav button.active {
    background: color-mix(in srgb, var(--accent) 15%, transparent);
    color: var(--accent);
    font-weight: 600;
  }

  .body {
    flex: 1;
    min-width: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    background: var(--bg);
    padding: 16px 24px 24px;
    display: flex;
    flex-direction: column;
    gap: 24px;
  }

  .narrow .body {
    padding: 16px;
  }

  .body.list-page {
    background: var(--panel);
  }

  section {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  section[hidden] {
    display: none;
  }

  .card {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 16px;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--panel);
  }

  .sections {
    list-style: none;
    margin: -16px -16px 0;
    padding: 0;
    background: var(--panel);
  }

  .sections button {
    width: 100%;
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: center;
    gap: 2px 12px;
    padding: 14px 16px;
    border-radius: 0;
    border-bottom: 1px solid var(--border);
    background: none;
    color: var(--text);
    text-align: left;
    white-space: normal;
  }

  .sections .name {
    font-weight: 600;
  }

  .sections .summary {
    grid-column: 1;
    color: var(--muted);
    font-size: 0.85rem;
  }

  .sections .chevron {
    grid-column: 2;
    grid-row: 1 / 3;
    color: var(--muted);
    font-size: 1.3rem;
  }

  h2 {
    margin: 0;
    font-size: 1.15rem;
  }

  h3 {
    margin: 0;
    font-size: 1.05rem;
  }

  h4 {
    margin: 0;
    font-size: 0.75rem;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--muted);
  }

  .triggers {
    margin: 4px 0;
    padding-left: 20px;
  }

  .help p,
  .more p {
    margin: 0;
  }

  .more {
    color: var(--muted);
    font-size: 0.85rem;
  }

  .more summary {
    color: var(--accent);
    cursor: pointer;
    width: fit-content;
  }

  .more[open] summary {
    margin-bottom: 6px;
  }

  label.check {
    flex-direction: row;
    align-items: flex-start;
    gap: 8px;
    font-weight: 400;
  }

  /* The same box for every checkbox: a long label wrapping on several lines used to shrink its box. */
  label.check input {
    flex: none;
    width: 18px;
    height: 18px;
    margin: 1px 0 0;
    padding: 0;
  }

  label {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-weight: 600;
    font-size: 0.9rem;
  }

  input,
  select {
    font: inherit;
    font-weight: 400;
    padding: 8px 10px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg);
    color: var(--text);
    min-width: 0;
  }

  .row,
  .pair {
    display: flex;
    gap: 8px;
  }

  .pair {
    gap: 12px;
    align-items: flex-end;
  }

  .pair label {
    flex: 1;
  }

  .pair label.tempo {
    flex: 0 0 110px;
  }

  .row input,
  .row select {
    flex: 1;
    min-width: 0;
  }

  .help {
    margin: 0;
    color: var(--muted);
    font-size: 0.85rem;
  }

  .error {
    margin: 0;
    color: var(--danger);
    font-size: 0.85rem;
  }

  .buttons {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .foot {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 12px 16px 12px 20px;
    border-top: 1px solid var(--border);
  }

  .unsaved {
    color: var(--muted);
    font-size: 0.85rem;
  }

  .narrow .foot {
    padding: 12px 16px max(16px, env(safe-area-inset-bottom));
  }

  .narrow .unsaved {
    display: none;
  }

  .narrow .foot .buttons {
    flex: 1;
    flex-wrap: nowrap;
  }

  .narrow .foot button {
    flex: 1;
    height: 48px;
  }

  .foot button {
    min-height: 44px;
  }

  button {
    padding: 8px 14px;
    border: none;
    border-radius: 8px;
    background: var(--accent);
    color: var(--accent-text);
    cursor: pointer;
    white-space: nowrap;
    font: inherit;
  }

  button.secondary {
    background: transparent;
    color: var(--text);
    border: 1px solid var(--border);
  }

  button:disabled {
    opacity: 0.6;
    cursor: default;
  }

  .buttons button {
    white-space: normal;
  }
</style>
