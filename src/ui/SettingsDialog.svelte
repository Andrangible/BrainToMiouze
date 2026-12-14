<script lang="ts">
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
      ensure(draft.active)
      models = draft.active === 'claude' ? [...CLAUDE_MODELS] : []
      modelsError = undefined
      dialog.showModal()
      unlockScroll ??= lockPageScroll()
    } else if (!open && dialog.open) {
      dialog.close()
    }
  })
  $effect(() => () => unlockScroll?.())

  function closed(): void {
    unlockScroll?.()
    unlockScroll = undefined
    onClose()
  }

  const current = $derived(draft.byKind[draft.active])
  const help = $derived(
    draft.active === 'claude'
      ? 'Clé créée sur platform.claude.com. Modèle par défaut : Claude Haiku 5.5, le plus rapide et le moins cher ; Opus 5.5 pour les demandes difficiles.'
      : OPENAI_PRESETS[draft.active].help,
  )

  function changeKind(): void {
    ensure(draft.active)
    models = draft.active === 'claude' ? [...CLAUDE_MODELS] : []
    modelsError = undefined
  }

  async function loadModels(): Promise<void> {
    if (!current) return
    loadingModels = true
    modelsError = undefined
    try {
      models = await availableModels($state.snapshot(current))
      if (models.length === 0) modelsError = 'Aucun modèle renvoyé.'
    } catch (error) {
      modelsError = error instanceof Error ? error.message : String(error)
    } finally {
      loadingModels = false
    }
  }

  function save(event: SubmitEvent): void {
    event.preventDefault()
    onSave($state.snapshot(draft))
  }
</script>

<dialog bind:this={dialog} onclose={closed} aria-labelledby="settings-title">
  <form onsubmit={save}>
    <h2 id="settings-title">Réglages</h2>
    <h3>Agent</h3>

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
          <input
            bind:value={current.model}
            list="model-list"
            placeholder={draft.active === 'claude'
              ? CLAUDE_MODELS[0]
              : draft.active === 'openai'
                ? 'Choisir un modèle'
                : OPENAI_PRESETS[draft.active].defaultModel}
            spellcheck="false"
          />
          {#if draft.active !== 'claude'}
            <button type="button" class="secondary" onclick={loadModels} disabled={loadingModels}>
              {loadingModels ? 'Chargement…' : 'Charger la liste'}
            </button>
          {/if}
        </div>
        <datalist id="model-list">
          {#each models as model (model)}
            <option value={model}></option>
          {/each}
        </datalist>
      </label>
      {#if modelsError}<p class="error">{modelsError}</p>{/if}
      {#if models.length > 0 && draft.active !== 'claude'}
        <p class="help">{models.length} modèles disponibles : choisissez-en un dans la liste du champ.</p>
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
      Les clés restent dans ce navigateur et partent directement vers le fournisseur, sans passer par un serveur.
    </p>

    <h3>Envoi</h3>
    <label class="field">
      Mode d’envoi
      <select bind:value={draft.sendMode} data-testid="send-mode-setting">
        <option value="auto">Automatique</option>
        <option value="manual">Manuel</option>
      </select>
    </label>
    <p class="help">
      Automatique : la commande dictée part à la fin de la phrase, et un enregistrement de musique s’arrête après un
      silence. Manuel : rien ne part avant « Envoyer » (une nouvelle dictée s’ajoute au texte), et un enregistrement ne
      s’arrête que sur « Terminer » ou à l’envoi de la commande. Le bouton « Auto / Manuel » de la barre de commande
      bascule aussi.
    </p>

    <h3>Voix</h3>
    {#if draft.voice}
      {#if speechInput}
        <p class="help">
          Le bouton micro de la barre de commande écoute une phrase. La reconnaissance vocale du navigateur envoie le
          son à Google (Chrome), Microsoft (Edge) ou Apple (Safari).
        </p>
      {:else}
        <p class="help">
          Ce navigateur n’a pas de reconnaissance vocale (Firefox) : utilisez Chrome, Edge ou Safari, ou la dictée du
          clavier du téléphone.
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
      <p class="help">
        La commande part tout de suite avec la dictée du navigateur ; Whisper la relit en même temps, dans ce navigateur
        (rien n’est envoyé), et l’agent corrige avant d’appliquer si Whisper a entendu autre chose. Compter quelques
        secondes de plus par commande : environ 4 s de relecture sur un ordinateur récent, bien plus sur une tablette.
        Le modèle (environ 250 Mo) se télécharge une fois.
        {#if whisperState.phase === 'loading'}
          <span data-testid="whisper-state">Téléchargement du modèle : {whisperState.percent} %.</span>
        {:else if whisperState.phase === 'ready'}
          <span data-testid="whisper-state">Modèle prêt.</span>
          {#if !globalThis.crossOriginIsolated}
            <span>Whisper n’utilise qu’un cœur du processeur : rechargez la page pour qu’il aille plus vite.</span>
          {/if}
        {:else if whisperState.phase === 'error'}
          <span class="error" data-testid="whisper-state">Whisper n’a pas pu se charger : {whisperState.message}</span>
        {/if}
      </p>
    {/if}

    <h3>Enregistrement de musique</h3>
    {#if draft.recording && (audioInput || midiAvailable)}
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
              Clavier{midiDevices.length > 1 ? 's' : ''} : {midiDevices.join(', ')}. Les notes, la vélocité et la pédale
              sont reçues telles quelles, sans transcription.
            {/if}
          </p>
        {/if}
      {/if}
      <label class="check">
        <input type="checkbox" bind:checked={draft.recording.anticipate} />
        Écouter dès qu’une commande annonce un motif (« insère ce motif… »), sans attendre l’agent
      </label>
      <label class="check">
        <input type="checkbox" bind:checked={draft.recording.countIn} />
        Décompte d’une mesure avant de jouer (aussi par le bouton ♩ à côté de ⏺)
      </label>
      <label class="field">
        Tempo du décompte et du métronome (♩ par minute ; clic droit ou appui long sur le bouton ♩)
        <input
          type="number"
          min={MIN_TEMPO}
          max={MAX_TEMPO}
          value={draft.recording.tempo}
          onchange={(event) => (draft.recording!.tempo = clampTempo(Number(event.currentTarget.value)))}
        />
      </label>
      <label class="check">
        <input type="checkbox" bind:checked={draft.recording.metronome} disabled={!draft.recording.countIn} />
        Métronome pendant l’enregistrement ({draft.recording.source === 'midi'
          ? 'possible sans écouteurs au clavier MIDI'
          : 'avec des écouteurs'})
      </label>
      <label class="field">
        Fin après un silence de (mode automatique)
        <select bind:value={draft.recording.endSilence}>
          {#each [1.5, 2, 3, 4] as seconds (seconds)}
            <option value={seconds}>{String(seconds).replace('.', ',')} s</option>
          {/each}
        </select>
      </label>
      <p class="help">
        Le bouton ⏺ enregistre ce que vous jouez, chantez ou tapez ; la transcription se fait dans ce navigateur, le son
        n’est envoyé nulle part. Sans décompte, le tempo est estimé. Un fichier MIDI (.mid) s’ouvre aussi par « Ouvrir
        un fichier… » : ses notes deviennent une prise à placer.
      </p>
      {#if speechInput}
        <label class="check">
          <input type="checkbox" bind:checked={draft.recording.relay} />
          Relais dictée ↔ musique : jouer au milieu d’une commande dictée
        </label>
        {#if draft.recording.relay}
          <div class="help" data-testid="relay-help">
            <p>
              Dites la tournure, attendez « À vous : jouez », jouez, marquez une courte pause, puis continuez la
              commande : « transcris ceci… [vous jouez] … à la main gauche mesure 18 ». Tournures qui déclenchent
              l’enregistrement :
            </p>
            <ul class="triggers">
              {#each TRIGGERS as trigger (trigger.label)}
                <li>{trigger.label}</li>
              {/each}
            </ul>
            <p>
              Au milieu d’une phrase (« insère ce motif à la mesure 33 »), elles font écouter après l’envoi de la
              commande.
            </p>
          </div>
          <label class="field">
            Fin de la musique après un silence de (mode automatique)
            <select bind:value={draft.recording.relaySilence}>
              {#each [0.8, 1.2, 1.5, 2] as seconds (seconds)}
                <option value={seconds}>{String(seconds).replace('.', ',')} s</option>
              {/each}
            </select>
          </label>
        {/if}
      {/if}
    {:else}
      <p class="help">Ce navigateur ne peut pas enregistrer le micro ni écouter un clavier MIDI.</p>
    {/if}

    <h3>Sauvegarde en ligne</h3>
    <p class="help">
      Chaque partition (projet .btm et MusicXML) et le son de ses prises sont copiés en ligne quelques secondes après
      chaque changement, et se rouvrent sur un autre appareil depuis « Mes partitions ».
    </p>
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
    {#if draft.backup?.kind === 'onedrive'}
      {#if backupAccount}
        <p class="help" data-testid="backup-account">
          Connecté : {backupAccount}. Dossier OneDrive : Applications/BrainToMiouze.
        </p>
        <div class="debug-actions">
          <button type="button" onclick={onBackupNow}>Sauvegarder maintenant</button>
          <button type="button" class="secondary" onclick={onBackupSignOut}>Se déconnecter</button>
        </div>
      {:else}
        <p class="help">
          Une page de Microsoft s’ouvre pour vous connecter, puis l’application revient. Elle ne voit que son dossier
          (Applications/BrainToMiouze), pas le reste de votre OneDrive.
        </p>
        <div class="debug-actions">
          <button type="button" onclick={() => onBackupSignIn?.($state.snapshot(draft))}>
            Se connecter à OneDrive
          </button>
        </div>
      {/if}
      {#if backupState}<p class="help" data-testid="backup-state">{backupState}</p>{/if}
    {/if}

    <h3>Débogage</h3>
    <p class="help">
      L’application note ce qui se passe : commandes, échanges avec le modèle, dictée (texte et autres lectures),
      enregistrements, erreurs. L’export réunit ce journal, le projet ouvert, le son de ses prises et l’appareil dans un
      fichier .zip, sans les clés d’API, pour analyser une séance d’essais.
    </p>
    {#if draft.debug}
      <label class="check">
        <input type="checkbox" bind:checked={draft.debug.keepDictationAudio} disabled={!speechInput} />
        Garder aussi le son des commandes dictées (le micro est ouvert deux fois : sur certains téléphones, la dictée peut
        en souffrir)
      </label>
      <label class="check">
        <input type="checkbox" bind:checked={draft.debug.micWithMidi} disabled={!audioInput || !midiAvailable} />
        Enregistrer aussi le micro pendant une prise MIDI (le son du piano est gardé avec la prise, pour comparer la transcription
        audio à ce qui a été joué)
      </label>
    {/if}
    <div class="debug-actions">
      <button type="button" onclick={exportDebug} disabled={debugBusy || !onExportDebug}>
        Exporter les données de débogage (.zip)
      </button>
      <button type="button" onclick={clearDebug} disabled={debugBusy || !onClearDebug}>Effacer le journal</button>
    </div>
    {#if debugNotice}<p class="help" data-testid="debug-notice">{debugNotice}</p>{/if}

    <h4>Envoi à l’analyse</h4>
    <p class="help">
      « ⋯ → Envoyer à l’analyse… » écrit ces mêmes données, avec votre message, dans un dossier en ligne, prêtes à être
      analysées.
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
        <input
          type="password"
          bind:value={draft.debug.upload.token}
          autocomplete="off"
          spellcheck="false"
          data-testid="upload-token"
        />
      </label>
      <p class="help">
        Un jeton « fine-grained » limité à ce dépôt, avec la seule permission « Contents : Read and write » :
        <a href={GITHUB_TOKEN_PAGE} target="_blank" rel="noopener">créer le jeton sur GitHub</a> (choisir le dépôt dans «
        Repository access »). Il reste dans ce navigateur et n’entre pas dans les exports.
      </p>
      <div class="debug-actions">
        <button type="button" onclick={checkUpload} disabled={checking}>Vérifier l’accès</button>
      </div>
    {/if}
    {#if uploadNotice}
      <p class="help" class:error={uploadNotice.error} data-testid="upload-notice">{uploadNotice.text}</p>
    {/if}

    <div class="actions">
      <button type="button" class="secondary" onclick={onClose}>Annuler</button>
      <button type="submit">Enregistrer</button>
    </div>
  </form>
</dialog>

<style>
  dialog {
    width: min(480px, calc(100vw - 32px));
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 0;
    background: var(--panel);
    color: var(--text);
    overscroll-behavior: contain;
  }

  dialog::backdrop {
    background: rgb(0 0 0 / 0.4);
  }

  form {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 20px;
  }

  h2 {
    margin: 0;
    font-size: 1.15rem;
  }

  h3 {
    margin: 4px 0 0;
    font-size: 1rem;
  }

  h4 {
    margin: 8px 0 0;
    font-size: 0.95rem;
  }

  .triggers {
    margin: 4px 0;
    padding-left: 20px;
  }

  .help p {
    margin: 0;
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

  .row {
    display: flex;
    gap: 8px;
  }

  .row input {
    flex: 1;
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

  .debug-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 4px;
  }

  button {
    padding: 8px 14px;
    border: none;
    border-radius: 8px;
    background: var(--accent);
    color: var(--accent-text);
    cursor: pointer;
    white-space: nowrap;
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
</style>
