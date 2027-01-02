<script lang="ts">
  import { keepSelectionVisible } from './ui/reveal'
  import { selectionMoves } from './session/navigate'
  import { onMount, untrack } from 'svelte'
  import type { LLMProvider } from './agent/provider'
  import { createProvider, PROVIDER_LABELS, settingsProblem } from './agent/providers/index'
  import { referenceProvider } from './agent/providers/scripted'
  import type { RecordRequest } from './agent/agent'
  import type { Dictation } from './agent/prompt'
  import type { CaptureKind, Recording } from './audio/analyze'
  import { endsWithTrigger, expectsRecording, PLAYED_MARK, relayOverrun } from './audio/anticipate'
  import { preloadTranscription, transcribeRecording, transcriptionInfo } from './audio/capture'
  import { decodeAudioFile, MAX_FILE_SECONDS } from './audio/file'
  import { type RecordingHandle, webAudioInput } from './audio/input'
  import { MANUAL_MONITOR } from './audio/monitor'
  import { ANALYSIS_RATE, resample } from './audio/resample'
  import { encodeWav } from './audio/wav'
  import { captureToMidiFile } from './midi/file'
  import { midiCapture, type MidiInput, type MidiRecording, type MidiTakeHandle, webMidiInput } from './midi/input'
  import { MANUAL_MIDI_TAKE } from './midi/take'
  import { AUDIO_CORPUS } from './corpus/audio'
  import { CORPUS } from './corpus/commands'
  import { createEmptyScore } from './engine/empty'
  import { toMusicXml } from './engine/export/musicxml'
  import { buildTestScore } from './engine/fixtures/testScore'
  import type { CaptureData, Score } from './engine/model/types'
  import { measureEvents } from './engine/voices'
  import { fileBaseName, parseProject, PROJECT_EXTENSION, PROJECT_MIME, serializeProject } from './project/format'
  import { browserParseXml, importScoreFile } from './project/import'
  import { openFile } from './project/open'
  import { openedForSharedFile, takeSharedFile } from './project/shared'
  import {
    canRedo,
    canUndo,
    localIntent,
    newSession,
    recordCapture,
    redo,
    renameSession,
    runSessionCommand,
    selectionFocus,
    selectionFromIds,
    selectionStart,
    selectionLabel as labelOfSelection,
    type SessionState,
    type UISelection,
    undo,
  } from './session/session'
  import { notesFrom, type PlaybackNote, playbackNotes } from './playback/events'
  import { fakePlayer, type Player, soundfontPlayer } from './playback/player'
  import { matchChoice } from './speech/choice'
  import { webSpeechInput } from './speech/input'
  import { webSpeechOutput } from './speech/output'
  import {
    deleteProject,
    duplicateProject,
    listProjects,
    loadCurrentProject,
    loadProject,
    loadSounds,
    newProjectId,
    type ProjectSummary,
    saveProject,
    saveSound,
    setCurrentProjectId,
    splitSounds,
  } from './storage/db'
  import { saveFile } from './ui/files'
  import ProjectsDialog from './ui/ProjectsDialog.svelte'
  import DebugSendDialog from './ui/DebugSendDialog.svelte'
  import { destinationLabel, openDestination } from './cloud/destinations'
  import type { Fragment } from './engine/ops/clipboard'
  import RadialMenu from './ui/RadialMenu.svelte'
  import { loadRadialPrefs, type RadialPrefs, saveRadialPrefs, shortcutAction } from './ui/radial'
  import {
    fragmentText,
    type ManualAction,
    previewChords,
    runManualCommand,
    selectionDurationInfo,
  } from './session/manual'
  import type { ChordAction } from './session/chords'
  import { previousCommands, suggestedCommands, type Suggestion } from './session/suggest'
  import { RULES_LABEL, runDirect } from './session/transcribe'
  import { differingMeasures, keptAside, sharedTakes, versionChanges } from './session/versions'
  import CommandBar from './ui/CommandBar.svelte'
  import ConflictDialog, { type ConflictChoice, type ConflictView } from './ui/ConflictDialog.svelte'
  import HistoryPanel from './ui/HistoryPanel.svelte'
  import InkStrip from './ui/InkStrip.svelte'
  import type { InkBook } from './ink/book'
  import type { PendingCommand, RecordingView } from './ui/pending'
  import ScoreView from './ui/ScoreView.svelte'
  import { voiceIds } from './ui/voiceColors'
  import SettingsDialog from './ui/SettingsDialog.svelte'
  import {
    loadSettings,
    quickModels,
    type QuickModel,
    recordingSettings,
    sendMode,
    saveSettings,
    settingsFor,
    debugSettings,
    settingsWithoutKeys,
    type StoredSettings,
    voiceSettings,
    withModel,
  } from './ui/settings'
  import Toolbar from './ui/Toolbar.svelte'
  import { scoreDiff } from './debug/scoreDiff'
  import { debugSpeechInput } from './debug/speech'
  import { whisperBoost, type BoostTranscriber } from './speech/boost'
  import type { WhisperState } from './ui/settings'
  import { clearDebugData, listDictations, listEvents, logEvent } from './debug/store'
  import { type BackupConflict, ProjectBackups, type BackupStatus } from './cloud/backup'
  import { guessDeviceName } from './cloud/device'
  import { OneDriveFolder } from './cloud/onedrive'
  import { fakeAuth, msalAuth, returnsFromSignIn, type OneDriveAuth } from './cloud/onedriveAuth'
  import { CloudError, type RemoteItem } from './cloud/folder'

  // Development only: ?provider=scripted answers the corpus commands with their reference tool calls.
  const scripted = import.meta.env.DEV && new URLSearchParams(location.search).get('provider') === 'scripted'

  let session = $state.raw<SessionState>(newSession())
  /** The project in the browser's list that this session is saved to. */
  let projectId = $state(newProjectId())
  /** When this session last changed (ms): opening it does not count. */
  let changedAt = Date.now()
  let projects = $state<ProjectSummary[]>([])
  let projectsOpen = $state(false)
  let notice = $state<{ text: string; error: boolean; copied?: boolean } | undefined>()
  let noticeTimer: ReturnType<typeof setTimeout> | undefined
  const storageAvailable = typeof indexedDB !== 'undefined'
  let selection = $state<UISelection | undefined>()
  /** The radial menu of the selection, where it opened (client coordinates); a new object reopens it. */
  let radial = $state<{ x: number; y: number } | undefined>()
  /** Music copied or cut, for the page only: it stays when another score is opened, and can be pasted there. */
  let clipboard = $state.raw<Fragment | undefined>()
  let scoreView = $state<ReturnType<typeof ScoreView>>()
  let radialPrefs = $state<RadialPrefs>(loadRadialPrefs())
  /** Heights of the toolbar and of the command bar, which stay on screen while the score scrolls. */
  let topHeight = $state(0)
  let bottomHeight = $state(0)
  let pending = $state<PendingCommand | undefined>()
  let stored = $state<StoredSettings>(loadSettings())
  let settingsOpen = $state(false)
  let controller: AbortController | undefined
  // Control listening. Development only: ?player=fake records the notes in window.__played (tests).
  // ?player=fake-timed plays for the real duration.
  const fakePlayerMode = import.meta.env.DEV ? new URLSearchParams(location.search).get('player') : null
  const player: Player =
    fakePlayerMode === 'fake' || fakePlayerMode === 'fake-timed'
      ? fakePlayer(
          (notes) => ((window as unknown as { __played: unknown[] }).__played = notes),
          fakePlayerMode === 'fake-timed',
        )
      : soundfontPlayer()
  let playState = $state<'idle' | 'loading' | 'playing'>('idle')
  /** The score being played (not a take): as it was at the start, and where, in seconds at its tempo. */
  let listening: { score: Score; fromMeasure: number; tempo: number; from: number } | undefined
  let playRun = 0
  const TEMPO_SETTLE_MS = 250
  let playError = $state<string | undefined>()
  // Voice: the browser's speech recognition and synthesis, when it has them.
  // Whisper en renfort (setting): the sound of each phrase is also read by Whisper, loaded on demand.
  let whisperState = $state<WhisperState>({ phase: 'off' })
  let boostTranscriber: BoostTranscriber | undefined
  // Development only: ?whisper=fake reads every phrase as window.__whisperText (tests).
  const fakeWhisper = import.meta.env.DEV && new URLSearchParams(location.search).get('whisper') === 'fake'

  async function ensureWhisper(): Promise<void> {
    if (whisperState.phase === 'loading' || whisperState.phase === 'ready') return
    if (fakeWhisper) {
      boostTranscriber = {
        transcribe: async () => (window as unknown as { __whisperText?: string }).__whisperText ?? '',
      }
      whisperState = { phase: 'ready' }
      return
    }
    whisperState = { phase: 'loading', percent: 0 }
    try {
      const { startWhisperWorker } = await import('./speech/whisperClient')
      const files = new Map<string, { loaded: number; total: number }>()
      const client = await startWhisperWorker({
        // ?models=<url> serves the model files from elsewhere (tests without Hugging Face, a mirror).
        modelsHost: new URLSearchParams(location.search).get('models') ?? undefined,
        onProgress: ({ file, loaded, total }) => {
          files.set(file, { loaded, total })
          const all = [...files.values()]
          const sum = all.reduce((acc, f) => acc + f.total, 0)
          if (sum > 0)
            whisperState = {
              phase: 'loading',
              percent: Math.round((100 * all.reduce((acc, f) => acc + f.loaded, 0)) / sum),
            }
        },
      })
      void logEvent('speech', { phase: 'whisper-ready', warmupMs: client.warmupMs, crossOriginIsolated })
      boostTranscriber = client
      whisperState = { phase: 'ready' }
    } catch (error) {
      whisperState = { phase: 'error', message: error instanceof Error ? error.message : String(error) }
      void logEvent('error', { type: 'whisper-load', message: String(error) })
    }
  }

  // Wrapped for the debug log: every phrase is noted, and its sound kept when the debug setting asks.
  const rawSpeechInput = webSpeechInput()
  const speechInput =
    rawSpeechInput &&
    debugSpeechInput(
      whisperBoost(rawSpeechInput, {
        enabled: () => voiceSettings(stored).whisperBoost === true,
        // Not loaded yet: this phrase goes as the browser heard it, and the model loads for the next ones.
        transcriber: () => {
          if (!boostTranscriber) void ensureWhisper()
          return boostTranscriber
        },
        onResult: (result) => void logEvent('speech', { phase: 'whisper', ...result }, projectId),
      }),
      {
        keepAudio: () => debugSettings(stored).keepDictationAudio,
        projectId: () => projectId,
      },
    )
  const speechOutput = webSpeechOutput()
  // Music into the microphone (audio captures), when the browser can record.
  const audioInput = webAudioInput()
  // Or on a MIDI keyboard (setting): access asked for only once the setting is chosen (a prompt in Chrome).
  let midiInput = $state.raw<MidiInput | undefined>()
  let midiDevices = $state<string[]>([])
  let midiError = $state<string | undefined>()
  /** A take from the microphone or from the MIDI keyboard. */
  type TakeHandle = RecordingHandle | MidiTakeHandle
  let recording = $state<RecordingView | undefined>()
  let recordNotice = $state<string | undefined>()
  let recorder: TakeHandle | undefined
  /** Started when the command announced music to come, before the agent asks for it. */
  let anticipated: TakeHandle | undefined
  /** Sounds recorded during the current command, in order, for the history's download links. */
  let commandSounds: Uint8Array[] = []
  /** Sound of each capture recorded in this page ("entry id:capture id" → object URL). */
  let captureAudio = $state<Record<string, string>>({})
  /** The last take of the project, downloadable from the « ⋯ » menu. */
  let lastSound = $state<{ captureId: string; wav: Uint8Array } | undefined>()

  const score = $derived(session.score)
  // On screen, hidden rests are drawn (pale, see hiddenIds) so that they can be picked and shown again;
  // the exported file hides them.
  const musicXml = $derived(score.staves.length > 0 ? toMusicXml(score, { showHidden: true, noDegrees: true }) : '')
  /**
   * The chord form shows what its OK would write (the notes respelled under the chords) while it is open:
   * a copy of the score, for the score on the screen only. It goes with the score it was made from.
   */
  let chordPreview = $state.raw<{ base: Score; score: Score; changedIds: string[] }>()
  const previewed = $derived(chordPreview?.base === score ? chordPreview : undefined)
  const shownXml = $derived(previewed ? toMusicXml(previewed.score, { showHidden: true, noDegrees: true }) : musicXml)

  function previewChordAction(action: ChordAction | undefined): void {
    if (!action || !selection) {
      chordPreview = undefined
      return
    }
    const preview = previewChords(score, action, $state.snapshot(selection))
    chordPreview = preview && { base: score, ...preview }
  }

  // The preview ends with the menu.
  $effect(() => {
    if (!radial && untrack(() => chordPreview)) chordPreview = undefined
  })
  const hiddenIds = $derived(
    score.staves.flatMap((staff) =>
      staff.measures.flatMap((measure) =>
        measureEvents(measure).flatMap((event) => (event.kind === 'rest' && event.hidden ? [event.id] : [])),
      ),
    ),
  )
  /** Voices 2 to 4 of the score on the screen, for the voices in colors (button « Couleurs »). */
  const shownVoiceIds = $derived(voiceIds(previewed?.score ?? score))
  const measureIds = $derived(score.staves[0]?.measures.map((measure) => measure.id) ?? [])
  const staffIds = $derived(score.staves.map((staff) => staff.id))
  const settings = $derived(settingsFor(stored))
  const voice = $derived(voiceSettings(stored))
  // The model loads as soon as the setting is on (about 250 MB the first time, then from the cache).
  // Only the setting is a dependency: a failed load is not retried in a loop (it is retried at the next
  // dictation, or when the setting is turned off and on again).
  $effect(() => {
    if (voice.whisperBoost && speechInput) untrack(() => void ensureWhisper())
    else if (whisperState.phase === 'error') untrack(() => (whisperState = { phase: 'off' }))
  })
  const recordingPrefs = $derived(recordingSettings(stored))
  /** Takes come from the MIDI keyboard (setting, and access granted), else from the microphone. */
  const useMidi = $derived(recordingPrefs.source === 'midi' && !!midiInput)
  const canRecord = $derived(useMidi || !!audioInput)
  $effect(() => {
    if (recordingPrefs.source === 'midi') untrack(() => void connectMidi())
  })

  /** Asks the browser for the MIDI keyboards, once; the list follows what is plugged in. */
  async function connectMidi(): Promise<void> {
    if (midiInput) return
    try {
      const input = await webMidiInput()
      midiInput = input
      midiError = undefined
      midiDevices = input.devices()
      input.onDevicesChange((names) => (midiDevices = names))
      void logEvent('midi', { phase: 'access', devices: midiDevices }, projectId)
    } catch (error) {
      midiError = error instanceof Error ? error.message : String(error)
      void logEvent('midi', { phase: 'access', error: midiError }, projectId)
    }
  }
  /** Manual: nothing is sent before « Envoyer », and only « Terminer » ends a recording. */
  const manual = $derived(sendMode(stored) === 'manual')
  const captureIds = $derived((score.captures ?? []).map((capture) => capture.id))
  const problem = $derived(scripted ? undefined : settingsProblem(settings))
  const agentLabel = $derived(
    scripted
      ? 'Agent : scripté (tests)'
      : problem
        ? 'Configurer l’agent'
        : `Agent : ${PROVIDER_LABELS[settings.kind]}${settings.model ? ` · ${settings.model}` : ''}`,
  )
  /** The models of the quick switch (toolbar, Alt+M). */
  const models = $derived(quickModels(stored))
  let commandBar = $state<ReturnType<typeof CommandBar>>()

  /** Another model for the next commands, saved at once. */
  function chooseModel(model: QuickModel): void {
    stored = withModel($state.snapshot(stored), model)
    saveSettings(stored)
    showNotice(`Modèle des prochaines commandes : ${model.label}.`)
  }

  const undoableId = $derived(session.undoStack.at(-1)?.entryId)
  const selectionLabel = $derived(labelOfSelection(score, selection))
  const suggestions = $derived(suggestedCommands(session, { hasSelection: !!selectionLabel }))
  const previous = $derived(previousCommands(session.entries))

  // Online backups (OneDrive): started when chosen in the settings, or when the page comes back from
  // Microsoft's sign-in.
  let backups = $state<ProjectBackups | undefined>()
  let oneDrive: OneDriveAuth | undefined
  let backupAccount = $state<string | undefined>()
  let backupStatus = $state<BackupStatus | undefined>()
  /** OneDrive no longer lets the page in: every backup waits until the person signs in again. */
  let backupExpired = $state(false)
  let backupWarned = false
  const EXPIRED_NOTICE =
    'La connexion à OneDrive a expiré : pour reprendre les sauvegardes, ⚙ → Sauvegarde en ligne → « Se reconnecter à OneDrive ».'
  let driveItems = $state<RemoteItem[] | undefined>()
  let driveError = $state<string | undefined>()

  /** Last silent renewal of the OneDrive sign-in (ms), and how often one may be tried. */
  const RENEW_KEY = 'btm.onedriveRenew'
  const RENEW_EVERY = 6 * 3600_000

  /** No account in the page any more, or a token that only a new sign-in gives. */
  async function needsRenewal(account: string | undefined): Promise<boolean> {
    if (!account || !oneDrive) return true
    try {
      await oneDrive.token()
      return false
    } catch (error) {
      return error instanceof CloudError && error.reason === 'signin'
    }
  }

  async function startBackups(): Promise<void> {
    if (backups) return
    oneDrive =
      new URL(location.href).searchParams.get('onedrive') === 'fake'
        ? fakeAuth()
        : msalAuth(new URL(import.meta.env.BASE_URL, location.origin).href)
    backups = new ProjectBackups(
      new OneDriveFolder(oneDrive),
      {
        project: async (id) => {
          const version = await localVersion(id)
          if (!version) return undefined
          const { score } = version.session
          return {
            title: score.title,
            btm: serializeProject(version.session, id, new Date(version.changedAt), deviceName),
            musicXml: score.staves.length > 0 ? toMusicXml(score) : undefined,
            revision: version.revision,
          }
        },
        replace: loadNewerVersion,
        sounds: async (id) =>
          (await loadSounds(id)).map((sound) => ({
            key: sound.key,
            // With the time: another device's take can have the same numbers.
            name: `commande-${String(sound.entryId).padStart(3, '0')}-${sound.captureId}-${new Date(sound.savedAt).toISOString().slice(0, 19).replace(/[-:]/g, '')}.wav`,
            wav: sound.wav,
          })),
      },
      {
        onStatus: (status) => {
          backupStatus = status
          if (status.phase === 'error' && status.reason === 'signin') backupExpired = true
          if (status.phase === 'idle' || status.phase === 'conflict') backupExpired = false
          if (status.phase !== 'saving') void logEvent('app', { backup: status })
          if (status.phase === 'error' && !backupWarned) {
            backupWarned = true
            showNotice(
              status.reason === 'signin' ? EXPIRED_NOTICE : `Sauvegarde sur OneDrive : ${status.message}`,
              status.reason !== 'offline',
            )
          }
          if (status.phase === 'idle' || status.phase === 'conflict') backupWarned = false
        },
        onConflict: (conflict) => {
          if (postponed.has(conflictKey(conflict))) return
          void logEvent('app', { backupConflict: { title: conflict.title, file: conflict.item.name } })
          conflicts = [...conflicts.filter((other) => other.projectId !== conflict.projectId), conflict]
        },
        onError: (id, error) =>
          void logEvent('error', {
            type: 'backup',
            project: id,
            message: error instanceof Error ? error.message : String(error),
            status: error instanceof CloudError ? error.status : undefined,
          }),
      },
    )
    let account: string | undefined
    const returning = returnsFromSignIn(location.href)
    const lastRenew = Number(localStorage.getItem(RENEW_KEY) ?? 0)
    try {
      account = await oneDrive.ready()
    } catch (error) {
      void logEvent('error', { type: 'onedrive-signin', message: String(error) })
      // A silent renewal Microsoft refused: the reconnection notice below says what to do.
      if (!returning || Date.now() - lastRenew > 5 * 60_000) {
        backupWarned = true
        showNotice(`Connexion à OneDrive : ${error instanceof Error ? error.message : String(error)}`, true)
      }
    }
    backupAccount = account
    const known = stored.backup?.kind === 'onedrive' ? stored.backup.account : undefined
    if (known && (!account || account === known) && (await needsRenewal(account))) {
      // The account was lost, or its token can no longer be renewed in the page: once in a while, through
      // Microsoft's page without a prompt, which signs in again while Microsoft still knows the person.
      const clean = !returning && !location.search && !location.hash
      if (clean && Date.now() - lastRenew > RENEW_EVERY && navigator.onLine) {
        localStorage.setItem(RENEW_KEY, String(Date.now()))
        void logEvent('app', { onedrive: 'renew', lost: !account })
        try {
          await oneDrive.renew(known)
          return
        } catch (error) {
          void logEvent('error', { type: 'onedrive-renew', message: String(error) })
        }
      }
      // Nothing may be waiting for a backup, which would have told: said at once, here and in the settings.
      backupExpired = true
      if (!backupWarned) showNotice(EXPIRED_NOTICE, true)
      backupWarned = true
      return
    }
    if (!account) return
    if (stored.backup?.account !== account || stored.backup?.kind !== 'onedrive') {
      // A new sign-in: every project of this browser is backed up.
      stored = { ...stored, backup: { kind: 'onedrive', account } }
      saveSettings(stored)
      for (const project of await listProjects()) backups.schedule(project.id, 0)
      showNotice(`Connecté à OneDrive (${account}) : sauvegarde de vos partitions.`)
    }
    void backups.flush()
    backups.check(projectId)
  }

  /** A project as this device has it: the open one from the page, the others from the browser. */
  async function localVersion(id: string) {
    if (id === projectId) return { session, changedAt, revision: session as unknown }
    const stored = await loadProject(id)
    if (!stored) return undefined
    const { updatedAt } = stored
    return { session: stored.session, changedAt: stored.changedAt ?? updatedAt, revision: updatedAt as unknown }
  }

  const timeOf = (iso: string) => {
    const date = new Date(iso)
    return Number.isNaN(date.getTime())
      ? ''
      : date.toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  }
  const working = () => !!pending || !!recording || !!recorder || !!anticipated

  /** Another version of a project takes its place here: on the screen if it is open, and in the browser. */
  async function showVersion(id: string, next: SessionState, at: number, shared: string[], keepIn?: string) {
    // On the screen at once: nothing can change the version replaced in the meantime.
    const open = id === projectId
    if (open) openProject(id, next, at)
    else await saveProject(id, next, undefined, at)
    await splitSounds(id, shared, keepIn)
    if (!open || id !== projectId) return
    forgetSounds()
    await loadProjectSounds(id)
  }

  /** A project changed on another device and not here: its version online is taken, without a question. */
  async function loadNewerVersion(id: string, online: Uint8Array, revision: unknown): Promise<boolean> {
    const newer = parseProject(new TextDecoder().decode(online))
    const local = await localVersion(id)
    const open = id === projectId
    if (!local || local.revision !== revision || (open && working())) return false
    const at = Date.parse(newer.savedAt) || Date.now()
    await showVersion(id, newer.session, at, sharedTakes(local.session, newer.session))
    void logEvent('app', { newerVersion: { device: newer.device, savedAt: newer.savedAt } }, id)
    if (open) {
      const from = [newer.device, timeOf(newer.savedAt)].filter(Boolean).join(', ')
      showNotice(`Version plus récente chargée depuis OneDrive${from ? ` (${from})` : ''}.`)
    }
    return true
  }

  /** Projects changed on two devices, waiting for the person's choice, one window at a time. */
  let conflicts = $state.raw<BackupConflict[]>([])
  let conflictView = $state.raw<{ conflict: BackupConflict; view: ConflictView } | undefined>()
  /** « Plus tard »: not asked again for that version before the score is opened or the app comes back. */
  const postponed = new Set<string>()
  const conflictKey = (conflict: BackupConflict) => `${conflict.projectId} ${conflict.item.version}`

  // Asked between two things, never over a command, a recording or another window.
  $effect(() => {
    const next = conflicts[0]
    const busy = !!pending || !!recording || settingsOpen || projectsOpen || debugSendOpen
    if (!next || busy) conflictView = undefined
    else if (untrack(() => conflictView?.conflict) !== next) void askVersion(next)
  })

  async function askVersion(conflict: BackupConflict): Promise<void> {
    try {
      const local = await localVersion(conflict.projectId)
      const online = parseProject(new TextDecoder().decode(conflict.online))
      if (conflicts[0] !== conflict || working() || settingsOpen || projectsOpen || debugSendOpen) return
      if (!local || !backups?.isWaiting(conflict)) return dropConflict(conflict)
      radial = undefined
      conflictView = {
        conflict,
        view: {
          title: local.session.score.title,
          here: {
            ...versionChanges(local.session, online.session),
            device: deviceName,
            at: new Date(local.changedAt).toISOString(),
          },
          online: {
            ...versionChanges(online.session, local.session),
            device: online.device ?? 'Un autre appareil',
            at: online.savedAt,
          },
          differing: differingMeasures(local.session, online.session),
        },
      }
    } catch (error) {
      // Damaged, or written by a newer app: nothing to choose from, both versions stay where they are.
      postponeConflict(conflict)
      showNotice(
        `« ${conflict.title} » a changé aussi sur OneDrive, mais sa version en ligne ne s’ouvre pas. ${error instanceof Error ? error.message : String(error)}`,
        true,
      )
    }
  }

  function dropConflict(conflict: BackupConflict): void {
    conflicts = conflicts.filter((other) => other.projectId !== conflict.projectId)
    conflictView = undefined
  }

  function postponeConflict(conflict: BackupConflict): void {
    postponed.add(conflictKey(conflict))
    dropConflict(conflict)
  }

  async function chooseVersion(choice: ConflictChoice): Promise<void> {
    const conflict = conflictView?.conflict
    if (!conflict || !backups) return
    const id = conflict.projectId
    const online = parseProject(new TextDecoder().decode(conflict.online))
    const local = await localVersion(id)
    if (!local) return dropConflict(conflict)
    const onlineAt = Date.parse(online.savedAt) || Date.now()
    // First, the version that does not stay under this name is saved as a score of its own.
    const aside = newProjectId()
    const [kept, device, at] =
      choice === 'here'
        ? ([online.session, online.device ?? 'autre appareil', onlineAt] as const)
        : ([local.session, deviceName, local.changedAt] as const)
    const asideSession = keptAside(kept, device, timeOf(new Date(at).toISOString()))
    if (!(await saveProject(aside, asideSession, undefined, at)))
      throw new Error('L’autre version n’a pas pu être gardée dans le navigateur (espace plein ?) : rien n’a changé.')
    const open = id === projectId
    if (choice !== 'here') {
      const shared = sharedTakes(local.session, online.session)
      await backups.settled()
      backups.adopt(id, conflict.item, conflict.online)
      await showVersion(id, online.session, onlineAt, shared, aside)
      if (choice === 'both' && open) openProject(aside, asideSession, at)
    } else {
      await backups.settled()
      backups.adopt(id, conflict.item, conflict.online)
      backups.schedule(id, 0)
    }
    backups.schedule(aside, 0)
    void logEvent('app', { backupChoice: { choice, aside } }, id)
    dropConflict(conflict)
    showNotice(
      choice === 'both'
        ? `Deux partitions : « ${online.session.score.title} » et « ${asideSession.score.title} »${open ? ', ouverte ici' : ''}.`
        : `Version gardée. L’autre est dans « Mes partitions » : « ${asideSession.score.title} ».`,
    )
  }

  const backupState = $derived.by(() => {
    const status = backupStatus
    if (!status) return undefined
    if (status.phase === 'saving') return 'Sauvegarde en cours…'
    if (status.phase === 'conflict')
      return `En attente de votre choix entre deux versions : ${status.titles.map((title) => `« ${title} »`).join(', ')}.`
    if (status.phase === 'error')
      return status.reason === 'offline'
        ? 'Hors ligne : la sauvegarde reprendra au retour du réseau.'
        : // The settings say it in full, with the button to sign in again.
          status.reason === 'signin'
          ? undefined
          : `Dernier essai : ${status.message}`
    return status.at
      ? `Dernière sauvegarde : ${new Date(status.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}.`
      : undefined
  })

  function stopBackups(): void {
    backups = undefined
    oneDrive = undefined
    backupAccount = undefined
    backupStatus = undefined
    backupExpired = false
    backupWarned = false
    driveItems = undefined
    conflicts = []
  }

  /** Settings → Sauvegarde en ligne → « Se connecter »: the settings are kept, then Microsoft's page. */
  async function signInOneDrive(fromSettings: StoredSettings = stored): Promise<void> {
    settingsOpen = false
    stored = { ...fromSettings, backup: { kind: 'onedrive', account: stored.backup?.account } }
    saveSettings(stored)
    await startBackups()
    try {
      await oneDrive?.signIn(backupExpired ? stored.backup?.account : undefined)
    } catch (error) {
      void logEvent('error', { type: 'onedrive-signin', message: String(error) })
      showNotice(`Connexion à OneDrive impossible : ${error instanceof Error ? error.message : String(error)}`, true)
    }
  }

  /** Why OneDrive could not be read, for « Mes partitions »; an expired sign-in shows in the settings too. */
  function driveProblem(error: unknown): string {
    if (error instanceof CloudError && error.reason === 'signin') {
      backupExpired = true
      return EXPIRED_NOTICE
    }
    return error instanceof Error ? error.message : String(error)
  }

  async function signOutOneDrive(): Promise<void> {
    await oneDrive?.signOut()
    stored = { ...stored, backup: undefined }
    saveSettings(stored)
    stopBackups()
  }

  async function listDrive(): Promise<void> {
    driveError = undefined
    try {
      driveItems = (await backups?.list()) ?? []
      backupExpired = false
    } catch (error) {
      driveError = driveProblem(error)
    }
  }

  /** Mes partitions → Sur OneDrive: opened like a .btm file; later backups write over that file. */
  async function openFromDrive(item: RemoteItem): Promise<void> {
    if (!backups || !oneDrive) return
    try {
      const bytes = await new OneDriveFolder(oneDrive).read(item.id)
      projectsOpen = false
      await backups.settled()
      // Before it opens, which compares it with the file this device followed until now.
      await openChosenFile(new File([bytes as BlobPart], item.name), (opened) => {
        if (item.name.includes(`(${opened.slice(0, 8)})`)) backups?.adopt(opened, item, bytes)
      })
    } catch (error) {
      driveError = driveProblem(error)
    }
  }

  onMount(() => {
    if (stored.backup?.kind === 'onedrive' || returnsFromSignIn(location.href)) void startBackups()
    const flushBackups = () => void backups?.flush()
    // Back to the front (another tab or window, a phone taken again): changed elsewhere meanwhile?
    let lastCheck = 0
    const checkOpen = () => {
      if (document.visibilityState !== 'visible' || Date.now() - lastCheck < 2000) return
      lastCheck = Date.now()
      postponed.clear()
      backups?.check(projectId)
    }
    addEventListener('online', flushBackups)
    addEventListener('focus', checkOpen)
    document.addEventListener('visibilitychange', checkOpen)
    return () => {
      removeEventListener('online', flushBackups)
      removeEventListener('focus', checkOpen)
      document.removeEventListener('visibilitychange', checkOpen)
    }
  })

  /** Name of this device in its backups: the person's (settings), or a guess from the browser. */
  let guessedDeviceName = $state('')
  const deviceName = $derived(stored.deviceName || guessedDeviceName || 'Appareil sans nom')
  void guessDeviceName().then((name) => (guessedDeviceName = name))

  onMount(() => {
    // Reopen the project that was open last time in this browser, then a file shared to the app
    // (OneDrive, Drive… → Partager → BrainToMiouze), which opens as a new project.
    void loadCurrentProject().then(async (saved) => {
      if (saved && session.entries.length === 0 && session.score.staves.length === 0) {
        session = saved.session
        projectId = saved.id
        changedAt = saved.changedAt ?? saved.updatedAt
        void loadProjectSounds(saved.id)
        backups?.check(saved.id)
      }
      if (!openedForSharedFile(location.href)) return
      const url = new URL(location.href)
      url.searchParams.delete('shared')
      history.replaceState(history.state, '', url)
      const file = await takeSharedFile(new URL(import.meta.env.BASE_URL, location.origin).href)
      if (file) await openChosenFile(file)
      else showNotice('Le fichier partagé n’a pas pu être reçu : ouvrez-le avec « Ouvrir un fichier… ».', true)
    })
  })

  function showNotice(text: string, error = false): void {
    notice = { text, error }
    clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => (notice = undefined), error ? 12000 : 8000)
  }

  async function persist(id: string, next: SessionState, at = Date.now()): Promise<void> {
    const saved = await saveProject(id, next, undefined, at)
    if (saved) backups?.schedule(id)
    if (!saved && storageAvailable) {
      showNotice('Sauvegarde dans le navigateur impossible (espace plein ?) : enregistrez le projet en fichier.', true)
    }
  }

  let stopRevealing: (() => void) | undefined

  /**
   * On a phone, tapping the command field opens the keyboard and the browser scrolls the page to the
   * field: the selection the command is about is brought back between the bars.
   */
  function onBottomFocus(event: FocusEvent): void {
    if (!(event.target instanceof HTMLInputElement) || !selection) return
    if (!matchMedia('(pointer: coarse)').matches) return
    stopRevealing?.()
    stopRevealing = keepSelectionVisible(() => ({ top: topHeight, bottom: bottomHeight }))
  }

  /**
   * The selections that agent commands were sent with, cleared once the command was done: undoing the
   * command brings its selection back (« je parlais de la mesure 11, celle qui était sélectionnée »),
   * redoing it clears it again. Kept for the page only.
   */
  const usedSelections = new Map<number, UISelection>()

  function update(next: SessionState): void {
    logUndo(session, next)
    const last = next.entries.at(-1)
    if (next.entries.length > session.entries.length && last?.status === 'done') {
      if (last.kind === 'undo') {
        const used = usedSelections.get(next.redoStack.at(-1)?.entryId ?? -1)
        if (used && !selection) selection = used
      } else if (last.kind === 'redo') {
        const used = usedSelections.get(next.undoStack.at(-1)?.entryId ?? -1)
        if (used && JSON.stringify($state.snapshot(selection)) === JSON.stringify(used)) selection = undefined
      }
    }
    session = next
    changedAt = Date.now()
    void persist(projectId, next, changedAt)
    if (!selectionLabel) selection = undefined
  }

  /**
   * Undo and redo in the debug log, with what the score had and has over the measures that changed:
   * the snapshot of an undone command is dropped at the next command, and with it what it wrote.
   */
  function logUndo(previous: SessionState, next: SessionState): void {
    const last = next.entries.at(-1)
    if (next.entries.length <= previous.entries.length || !last || last.status !== 'done') return
    if (last.kind !== 'undo' && last.kind !== 'redo') return
    const target = (last.kind === 'undo' ? next.redoStack : next.undoStack).at(-1)?.entryId
    void logEvent(
      'undo',
      {
        kind: last.kind,
        entryId: target,
        command: next.entries.find((entry) => entry.id === target)?.command,
        diff: scoreDiff(previous.score, next.score),
      },
      projectId,
    )
  }

  /** Shows another session, last changed at `at`; the previous project stays in « Mes partitions ». */
  function openProject(id: string, next: SessionState, at = Date.now()): void {
    selection = undefined
    usedSelections.clear()
    stopPlay()
    // A recording in progress belongs to the project it started in; recorded sounds are keyed by entry id.
    if (recorder) recorder.cancel()
    recording = undefined
    forgetSounds()
    session = next
    projectId = id
    changedAt = at
    void loadProjectSounds(id)
    void persist(id, next, at)
    void setCurrentProjectId(id)
    postponed.clear()
    backups?.check(id)
  }

  /** A new project; an untouched empty project is reused instead of piling up in the list. */
  function openNewProject(next: SessionState): void {
    const untouched = session.entries.length === 0 && session.score.staves.length === 0
    openProject(untouched ? projectId : newProjectId(), next)
  }

  async function showProjects(): Promise<void> {
    projects = await listProjects()
    projectsOpen = true
  }

  async function openStoredProject(id: string): Promise<void> {
    const project = await loadProject(id)
    if (!project) {
      projects = await listProjects()
      return
    }
    projectsOpen = false
    openProject(project.id, project.session, project.changedAt ?? project.updatedAt)
  }

  async function duplicateStoredProject(id: string): Promise<void> {
    await duplicateProject(id)
    projects = await listProjects()
  }

  async function deleteStoredProject(id: string): Promise<void> {
    await deleteProject(id)
    projects = await listProjects()
    if (id !== projectId) return
    // The open project was deleted: show the most recent other one, or an empty score.
    const next = projects[0] ? await loadProject(projects[0].id) : undefined
    if (next) openProject(next.id, next.session, next.changedAt ?? next.updatedAt)
    else openProject(newProjectId(), newSession())
    projects = await listProjects()
  }

  function rename(title: string): void {
    update(renameSession(session, title))
  }

  /** « Mes partitions → ⋯ → Renommer »: the open score, or one kept in the browser. */
  async function renameStoredProject(id: string, title: string): Promise<void> {
    if (id === projectId) rename(title)
    else {
      const project = await loadProject(id)
      if (project) await persist(id, renameSession(project.session, title))
    }
    projects = await listProjects()
  }

  /** « Mes partitions → ⋯ → Enregistrer le fichier .btm ». */
  async function saveStoredProjectFile(id: string): Promise<void> {
    if (id === projectId) return saveProjectFile()
    const project = await loadProject(id)
    if (!project) return
    const hint = await saveFile(
      serializeProject(project.session, id),
      `${fileBaseName(project.session.score.title)}${PROJECT_EXTENSION}`,
      PROJECT_MIME,
      {
        title: project.session.score.title,
        downloadedHint: 'rouvrez-le avec « Ouvrir un fichier… » dans BrainToMiouze.',
      },
    )
    if (hint) showNotice(hint)
  }

  async function exportMusicXml(): Promise<void> {
    const hint = await saveFile(
      toMusicXml(score),
      `${fileBaseName(score.title)}.musicxml`,
      'application/vnd.recordare.musicxml+xml',
      {
        title: score.title,
        downloadedHint: 'ouvrez-le depuis l’app Fichiers avec MuseScore.',
      },
    )
    if (hint) showNotice(hint)
  }

  async function saveProjectFile(): Promise<void> {
    const hint = await saveFile(
      serializeProject(session, projectId),
      `${fileBaseName(score.title)}${PROJECT_EXTENSION}`,
      PROJECT_MIME,
      { title: score.title, downloadedHint: 'rouvrez-le avec « Ouvrir un fichier… » dans BrainToMiouze.' },
    )
    if (hint) showNotice(hint)
  }

  /** Opens a file; `beforeOpening` gets the id of a .btm's project just before it shows. */
  async function openChosenFile(file: File, beforeOpening?: (id: string) => void): Promise<void> {
    try {
      const opened = await openFile(file, (bytes, name) => importScoreFile(bytes, name, browserParseXml))
      // A MIDI file: its tracks become captures of the score already open, to place with a command.
      if (opened.kind === 'midi') {
        if (pending) {
          showNotice('Attendez la fin de la commande en cours pour ouvrir un fichier MIDI.', true)
          return
        }
        void logEvent('midi', { phase: 'file', name: opened.name, written: opened.read.written }, projectId)
        update(recordCapture(session, opened.read.captures, `Fichier MIDI « ${opened.name} »`, opened.read.warnings))
        return
      }
      if (opened.kind === 'audio') {
        await openAudioFile(opened.name, opened.bytes)
        return
      }
      if (opened.kind === 'import') {
        openNewProject(opened.session)
        return
      }
      const existing = await loadProject(opened.id)
      const replace =
        !existing ||
        confirm(
          `« ${existing.title} » est déjà dans Mes partitions. OK : remplacer la version du navigateur par celle du fichier. Annuler : ouvrir le fichier comme une copie.`,
        )
      const id = replace ? opened.id : newProjectId()
      beforeOpening?.(id)
      openProject(id, opened.session, Date.parse(opened.savedAt) || undefined)
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error), true)
    }
  }

  /**
   * An audio file becomes a capture of the open score, transcribed like a take of the microphone
   * (without a count-in: the tempo is estimated); its sound is kept like a take's.
   */
  async function openAudioFile(name: string, bytes: Uint8Array): Promise<void> {
    if (pending || recorder || recording) {
      return showNotice(
        'Attendez la fin de la commande ou de l’enregistrement en cours pour ouvrir un fichier audio.',
        true,
      )
    }
    recordNotice = undefined
    recording = { phase: 'analyzing', seconds: 0, onsets: 0, level: 0, forAgent: false }
    const startedIn = projectId
    try {
      let decoded: Awaited<ReturnType<typeof decodeAudioFile>>
      try {
        decoded = await decodeAudioFile(bytes)
      } catch (error) {
        void logEvent('recording', { kind: 'auto', file: name, result: 'error', message: String(error) }, projectId)
        return showNotice(`« ${name} » : le navigateur ne sait pas lire ce son.`, true)
      }
      const started = Date.now()
      const data = await transcribeRecording(decoded.recording, 'auto', recordingPrefs.transcription)
      const { samples, sampleRate } = decoded.recording
      void logEvent(
        'recording',
        { kind: 'auto', file: name, seconds: decoded.seconds, analysisMs: Date.now() - started, capture: data },
        projectId,
      )
      if (projectId !== startedIn) return
      if (data.notes.length === 0) return showNotice(`« ${name} » : aucune note ni attaque entendue.`, true)
      const warnings =
        decoded.seconds > MAX_FILE_SECONDS
          ? [`Seules les ${MAX_FILE_SECONDS / 60} premières minutes du fichier ont été transcrites.`]
          : []
      const before = session.entries.length
      const next = recordCapture(session, { ...data, file: name }, `Fichier audio « ${name} »`, warnings)
      keepSounds(next.entries.slice(before), [encodeWav(samples, sampleRate)])
      update(next)
    } catch (error) {
      void logEvent('recording', { kind: 'auto', file: name, result: 'error', message: String(error) }, projectId)
      showNotice(`Transcription impossible : ${error instanceof Error ? error.message : String(error)}`, true)
    } finally {
      recording = undefined
    }
  }

  function provider(): LLMProvider {
    if (scripted) {
      const scriptedProvider = referenceProvider(
        (command) => [...CORPUS, ...AUDIO_CORPUS].find((entry) => entry.command === command)?.reference,
      )
      // For the tests: what the model would have read.
      const w = window as unknown as { __scriptedProviders?: unknown[] }
      w.__scriptedProviders = [...(w.__scriptedProviders ?? []), scriptedProvider]
      return scriptedProvider
    }
    return createProvider(settings, {
      onRetry: ({ reason, delayMs }) => {
        if (!pending) return
        const why = reason === 429 ? 'Quota atteint' : reason === 503 ? 'Fournisseur surchargé' : 'Pas de réponse'
        pending.notice = `${why}, nouvel essai${delayMs > 0 ? ` dans ${Math.round(delayMs / 1000)} s` : ''}…`
      },
    })
  }

  function askUser(question: string, choices: string[]): Promise<string | undefined> {
    return new Promise((resolve) => {
      if (!pending) return resolve(undefined)
      pending.question = {
        question,
        choices,
        answer: (choice) => {
          if (pending) pending.question = undefined
          resolve(choice)
        },
      }
      if (voice.speakReplies) {
        speechOutput?.speak(`${question} ${choices.map((choice, i) => `Choix ${i + 1} : ${choice}.`).join(' ')}`)
      }
      controller?.signal.addEventListener('abort', () => resolve(undefined), { once: true })
    })
  }

  async function submit(command: string, dictated?: Dictation): Promise<void> {
    if (!localIntent(command) && problem) {
      settingsOpen = true
      return
    }
    controller = new AbortController()
    pending = { command, startedAt: Date.now(), calls: [] }
    recordNotice = undefined
    commandSounds = []
    // Sent while recording with ⏺: the take ends here and the command applies to it.
    if (firstTake) {
      recorder?.finish()
      await firstTake
    }
    const before = session.entries.length
    // Music played in the middle of the dictated command (relay): it is this command's recording.
    const played = command.includes(PLAYED_MARK) ? relayed : undefined
    relayed = undefined
    // "Insère ce motif…": listen right away, the agent will ask for this recording.
    if (
      !played &&
      canRecord &&
      recordingPrefs.anticipate &&
      !localIntent(command) &&
      expectsRecording(command, { hasSelection: !!selection, justRecorded: session.entries.at(-1)?.kind === 'capture' })
    ) {
      anticipated = startRecording(true)
    }
    const commandProject = projectId
    void logEvent(
      'command',
      {
        command,
        dictated: dictated && { alternatives: dictated.alternatives, whisper: !!dictated.later },
        selection: $state.snapshot(selection),
        played: !!played,
        anticipated: !!anticipated,
        sendMode: manual ? 'manual' : 'auto',
        provider: scripted ? 'scripted' : `${settings.kind} ${settings.model}`,
      },
      commandProject,
    )
    const next = await runSessionCommand(session, command, {
      provider,
      onExchange: (exchange) => void logEvent('exchange', exchange, commandProject),
      onUndo: (before, after) => logUndo(before, after),
      onLateReading: (second) => {
        void logEvent('speech', { phase: 'late-reading', second }, commandProject)
        if (pending) pending.notice = 'Whisper a relu la dictée : vérification…'
      },
      selection: $state.snapshot(selection),
      askUser,
      recordAudio: played ? () => takePlayed(played) : canRecord ? recordForAgent : undefined,
      listening: played ? 'played' : !!anticipated,
      dictated,
      signal: controller.signal,
      onToolCall: (call) => {
        if (!pending) return
        pending.calls.push(call)
        pending.notice = undefined
      },
    })
    // A recording the agent did not ask for is dropped.
    if (anticipated)
      void logEvent('recording', { kind: 'auto', result: 'dropped', reason: 'not asked by the agent' }, commandProject)
    anticipated?.cancel()
    anticipated = undefined
    if (recorder) recorder.cancel()
    recording = undefined
    pending = undefined
    controller = undefined
    keepSounds(next.entries.slice(before), commandSounds)
    // A selection applies to the command it was sent with: keeping it would silently redirect the
    // next commands (their default position is the selection). It stays when the command failed.
    const last = next.entries.at(-1)
    void logEvent(
      'command-end',
      { entries: next.entries.slice(before), score: next.score.title, measures: next.score.measures.length },
      commandProject,
    )
    if (selection && last?.kind === 'agent' && last.status === 'done') {
      usedSelections.set(last.id, $state.snapshot(selection))
      selection = undefined
    }
    update(next)
    // Every command adds an entry to the history: its summary is the reply read aloud.
    if (voice.speakReplies && last) speechOutput?.speak(last.summary)
  }

  /** A suggestion, in one tap: by fixed rules when it has them, else by the model. */
  async function suggest({ command, direct }: Suggestion): Promise<void> {
    if (!direct) return submit(command)
    if (pending) return
    controller = new AbortController()
    pending = { command, startedAt: Date.now(), calls: [], direct: true }
    recordNotice = undefined
    const before = session.entries.length
    const used = $state.snapshot(selection)
    const commandProject = projectId
    void logEvent('command', { command, selection: used, provider: RULES_LABEL }, commandProject)
    // The page shows « Transcription… » first: a long take holds it a second or more.
    await new Promise((resolve) => setTimeout(resolve, 20))
    const outcome = await runDirect(session, command, direct, {
      selection: used,
      askUser,
      signal: controller.signal,
    }).finally(() => {
      pending = undefined
      controller = undefined
    })
    if ('model' in outcome) return submit(outcome.model)
    const next = outcome.state
    void logEvent(
      'command-end',
      { entries: next.entries.slice(before), score: next.score.title, measures: next.score.measures.length },
      commandProject,
    )
    const last = next.entries.at(-1)
    if (used && last?.status === 'done') {
      usedSelections.set(last.id, used)
      selection = undefined
    }
    update(next)
    if (voice.speakReplies && last) speechOutput?.speak(last.summary)
  }

  /**
   * A command of the radial menu or of the keyboard, on the selection, without the model: one step of
   * the history and of undo. The selection follows (the inserted note, the same notes moved).
   */
  function manualCommand(action: ManualAction): void {
    if (!selection || pending) return
    chordPreview = undefined
    const before = $state.snapshot(selection)
    const outcome = runManualCommand(session, action, before, clipboard)
    if (outcome.clipboard) clipboard = outcome.clipboard
    if (outcome.notice) {
      // A copy: the score and the history stay as they are.
      void logEvent('manual', { action, selection: before, status: 'done', summary: outcome.notice }, projectId)
      showNotice(outcome.notice)
      if (notice) notice.copied = true
      return
    }
    const entry = outcome.state.entries.at(-1)
    void logEvent('manual', { action, selection: before, status: entry?.status, summary: entry?.summary }, projectId)
    selection = outcome.selection
    update(outcome.state)
    // « Copié… Choisissez où coller » is over once something else is done.
    if (notice?.copied) notice = undefined
    if (entry?.status === 'failed') showNotice(entry.summary, true)
  }

  /**
   * A press outside the buttons of the radial menu closes it (at once with a mouse or a pen, when the finger
   * is lifted without scrolling on a touch screen). On the score, it does not select: its tap clears the
   * selection (or keeps it, when on it). On the bars and the history, it does what it does.
   */
  function radialOutside(event: PointerEvent, phase: 'press' | 'release'): void {
    if (phase === 'release') {
      radial = undefined
      return
    }
    const target = event.target instanceof Element ? event.target : undefined
    if (event.button === 0 && target?.closest('.score-area') && !target.closest('button')) {
      scoreView?.closeMenuWith(event)
    }
  }

  /** The handwriting strip: open on a staff, at a measure (0-based). It follows the selection. */
  let writing = $state.raw<{ staffId?: string; measure?: number } | undefined>()
  const writingStaff = $derived(
    writing && (score.staves.find((staff) => staff.id === writing?.staffId) ?? score.staves[0])?.id,
  )
  /** The ink of each staff, by project and staff: kept for the page only, until it can be recognized. */
  let ink = $state.raw<Record<string, InkBook>>({})
  const inkKey = $derived(`${projectId} ${writingStaff}`)
  const selectionPlace = $derived(selectionStart(score, selection))

  function toggleWriting(): void {
    writing = writing ? undefined : (selectionPlace ?? {})
  }

  $effect(() => {
    const place = selectionPlace
    if (place && untrack(() => writing)) writing = place
  })

  /** Where the arrows of the radial menu lead from the selection. */
  const radialMoves = $derived(radial ? selectionMoves(score, selection) : {})

  // The menu goes with its selection, and waits while the agent works.
  $effect(() => {
    if ((!selection || pending) && untrack(() => radial)) radial = undefined
  })

  /** Opens the microphone, or listens to the MIDI keyboard; the progress shows in the command bar. */
  function startRecording(forAgent: boolean, endSilence?: number): TakeHandle | undefined {
    if (useMidi && midiInput) return startMidiTake(midiInput, forAgent, endSilence)
    if (!audioInput) return undefined
    speechOutput?.cancel()
    preloadTranscription(recordingPrefs.transcription)
    const prefs = recordingPrefs
    recording = { phase: 'starting', seconds: 0, onsets: 0, level: 0, forAgent }
    const handle: TakeHandle = audioInput.start({
      countIn: prefs.countIn ? { qpm: prefs.tempo, beats: score.measures.at(-1)?.time.beats ?? 4 } : undefined,
      metronome: prefs.countIn && prefs.metronome,
      monitor: manual ? MANUAL_MONITOR : { endSilence: endSilence ?? prefs.endSilence },
      onBeatClock: (clock) => {
        if (recording && recorder === handle) recording.beat = clock
      },
      onProgress: (progress) => {
        if (!recording || recorder !== handle) return
        recording.phase = progress.phase
        recording.seconds = progress.seconds
        recording.onsets = progress.onsets
        recording.level = progress.level
      },
    })
    recorder = handle
    void handle.done.then(() => {
      if (recording && recorder === handle && recording.forAgent && handle === anticipated) recording.phase = 'waiting'
    })
    return handle
  }

  /** A take on the MIDI keyboard: same view, same end after a silence, a count-in if set. */
  function startMidiTake(input: MidiInput, forAgent: boolean, endSilence?: number): TakeHandle {
    speechOutput?.cancel()
    const prefs = recordingPrefs
    recording = { phase: 'starting', seconds: 0, onsets: 0, level: 0, forAgent, midi: true }
    const handle = input.start({
      countIn: prefs.countIn ? { qpm: prefs.tempo, beats: score.measures.at(-1)?.time.beats ?? 4 } : undefined,
      metronome: prefs.countIn && prefs.metronome,
      take: manual ? MANUAL_MIDI_TAKE : { endSilence: endSilence ?? prefs.endSilence },
      onBeatClock: (clock) => {
        if (recording && recorder === handle) recording.beat = clock
      },
      onProgress: (progress) => {
        if (!recording || recorder !== handle) return
        recording.phase = progress.phase
        recording.seconds = progress.seconds
        recording.onsets = progress.onsets
        recording.level = progress.level
      },
    })
    midiHandles.add(handle)
    if (debugSettings(stored).micWithMidi && audioInput) listenAlongside(handle)
    recorder = handle
    void handle.done.then(() => {
      if (recording && recorder === handle && recording.forAgent && handle === anticipated) recording.phase = 'waiting'
    })
    return handle
  }

  const midiHandles = new WeakSet<TakeHandle>()

  /** The microphone recorded during a MIDI take (debug setting), and when it was stopped (page clock, ms). */
  interface MicAlongside {
    handle: RecordingHandle
    stoppedAt?: number
  }
  const micAlongside = new WeakMap<TakeHandle, MicAlongside>()
  /** Longest sound kept along a MIDI take (seconds): 10 minutes of samples are about 100 MB in memory. */
  const MIC_ALONGSIDE_SECONDS = 600

  /** Debug: the microphone records the piano while the MIDI take goes on, and stops with it. */
  function listenAlongside(take: MidiTakeHandle): void {
    if (!audioInput) return
    const mic: MicAlongside = {
      handle: audioInput.start({
        monitor: { endSilence: Infinity, maxSeconds: MIC_ALONGSIDE_SECONDS, waitSeconds: Infinity },
      }),
    }
    micAlongside.set(take, mic)
    void take.done.then((result) => {
      mic.stoppedAt = performance.now()
      if (result) mic.handle.finish()
      else mic.handle.cancel()
    })
  }

  /**
   * The sound recorded along a MIDI take, as WAV, and where the MIDI capture starts in it (seconds): the
   * microphone stopped with the take, so its first sample came its duration earlier, to a block of samples.
   */
  async function soundAlongside(
    take: TakeHandle,
    result: MidiRecording,
  ): Promise<{ wav: Uint8Array; log: Record<string, unknown> } | undefined> {
    const mic = micAlongside.get(take)
    if (!mic) return undefined
    const audio = await mic.handle.done
    if (!audio) return undefined
    const seconds = audio.samples.length / audio.sampleRate
    const origin = result.origin ?? result.take.firstNote()
    // From the first sample when the recording knows it: sound lost on the way shortens the end.
    const audioStart = audio.clock?.startedAt || (mic.stoppedAt ?? performance.now()) - seconds * 1000
    const offset = origin === undefined ? undefined : Math.round(origin - audioStart) / 1000
    return {
      wav: encodeWav(resample(audio.samples, audio.sampleRate, ANALYSIS_RATE), ANALYSIS_RATE),
      log: {
        seconds: Math.round(seconds * 1000) / 1000,
        sampleRate: audio.sampleRate,
        offset,
        filled: audio.clock?.filled,
        short: audio.clock?.short,
      },
    }
  }

  const RECORD_REASONS: Record<string, string> = {
    nothing: 'Rien entendu : jouez, chantez ou tapez plus près du micro.',
    cancelled: 'Enregistrement annulé.',
  }
  /** The microphone gave only zeros for a while (screen turned off on a phone). */
  const mutedNotice = (seconds: number) =>
    `Le micro n’a rien donné pendant ${Math.round(seconds)} s de la prise (écran éteint ?) : ce passage manque.`
  const MIDI_REASONS: Record<string, string> = {
    nothing: 'Aucune note jouée sur le clavier MIDI.',
    cancelled: 'Prise MIDI annulée.',
  }

  /** Waits for the end of a recording and transcribes it; the sound is kept for the history. */
  async function finishRecording(
    handle: TakeHandle,
    kind: CaptureKind,
  ): Promise<{ data?: CaptureData; wav?: Uint8Array; reason?: string }> {
    const result: Recording | MidiRecording | undefined = await handle.done
    if (recorder === handle) recorder = undefined
    const midi = midiHandles.has(handle)
    if (!result) {
      recording = undefined
      void logEvent('recording', { kind, result: 'none', reason: handle.reason, midi }, projectId)
      const reasons = midi ? MIDI_REASONS : RECORD_REASONS
      return { reason: handle.reason && (reasons[handle.reason] ?? handle.reason) }
    }
    // MIDI: the notes are exact, nothing to transcribe and no sound to keep (a .mid is made from the capture),
    // except the microphone recorded alongside (debug setting).
    if ('take' in result) {
      recording = undefined
      const data = midiCapture(result, kind)
      const mic = await soundAlongside(handle, result)
      void logEvent(
        'recording',
        {
          kind,
          source: 'midi',
          end: result.end,
          devices: result.devices,
          messages: result.take.messages,
          capture: data,
          // Debug: the microphone along the take; `offset`, seconds into the sound where the capture starts.
          ...(mic ? { mic: mic.log } : {}),
        },
        projectId,
      )
      return data.notes.length > 0 ? { data, wav: mic?.wav } : { reason: MIDI_REASONS.nothing }
    }
    if (recording) recording.phase = 'analyzing'
    try {
      const started = Date.now()
      const data = await transcribeRecording(result, kind, recordingPrefs.transcription)
      const piano = await transcriptionInfo(recordingPrefs.transcription)
      void logEvent(
        'recording',
        {
          kind,
          seconds: result.samples.length / result.sampleRate,
          sampleRate: result.sampleRate,
          ...(result.latency ? { latency: result.latency } : {}),
          ...(result.end ? { end: result.end } : {}),
          ...(result.clock
            ? { clock: { filled: result.clock.filled, short: result.clock.short, muted: result.clock.muted } }
            : {}),
          transcription: recordingPrefs.transcription,
          ...(piano ? { piano } : {}),
          analysisMs: Date.now() - started,
          capture: data,
        },
        projectId,
      )
      const wav = encodeWav(resample(result.samples, result.sampleRate, ANALYSIS_RATE), ANALYSIS_RATE)
      if ((result.clock?.muted ?? 0) >= 2) recordNotice = mutedNotice(result.clock!.muted!)
      return data.notes.length > 0 ? { data, wav } : { reason: RECORD_REASONS.nothing, wav }
    } catch (error) {
      void logEvent('recording', { kind, result: 'error', message: String(error) }, projectId)
      return { reason: `Transcription impossible : ${error instanceof Error ? error.message : String(error)}` }
    } finally {
      recording = undefined
    }
  }

  /** record_audio: the agent asks for the music announced by the command. */
  async function recordForAgent(request: RecordRequest): Promise<CaptureData | undefined> {
    const handle = anticipated ?? startRecording(true)
    anticipated = undefined
    if (!handle) return undefined
    if (recording) recording.forAgent = true
    const { data, wav, reason } = await finishRecording(handle, request.kind)
    if (wav && data) commandSounds.push(wav)
    if (reason) recordNotice = reason
    return data
  }

  type Take = Awaited<ReturnType<typeof finishRecording>>
  /** Music played in the middle of a dictated command (relay), transcribed while the dictation goes on. */
  let relayed: Promise<Take> | undefined

  /** Relay: records the music announced by the dictated phrase; true when something was played. */
  async function playForRelay(): Promise<boolean> {
    if (!canRecord || recorder || pending) return false
    recordNotice = undefined
    const handle = startRecording(true, recordingPrefs.relaySilence)
    if (!handle) return false
    const take = finishRecording(handle, 'auto')
    relayed = take
    if (await handle.done) return true
    if (relayed === take) relayed = undefined
    const { reason } = await take
    // Cancelled: by the person, or because they were still speaking (the dictation goes on).
    if (reason && handle.reason !== 'cancelled') recordNotice = reason
    return false
  }

  /** record_audio for a relayed command: the music was already played. */
  async function takePlayed(take: Promise<Take>): Promise<CaptureData | undefined> {
    const { data, wav, reason } = await take
    if (wav && data) commandSounds.push(wav)
    if (reason) recordNotice = reason
    return data
  }

  /** A take recorded with ⏺, until it is transcribed and kept in the history. */
  let firstTake: Promise<void> | undefined

  /** The record button: play first, then describe what to do with it. */
  function recordFirst(): void {
    if (pending || recorder) return
    const take = recordTake().finally(() => {
      if (firstTake === take) firstTake = undefined
    })
    firstTake = take
  }

  async function recordTake(): Promise<void> {
    recordNotice = undefined
    const handle = startRecording(false)
    if (!handle) return
    const startedIn = projectId
    const { data, wav, reason } = await finishRecording(handle, 'auto')
    if (projectId !== startedIn) return
    if (!data) {
      recordNotice = reason
      return
    }
    const before = session.entries.length
    const next = recordCapture(session, data)
    keepSounds(next.entries.slice(before), wav ? [wav] : [])
    update(next)
  }

  /**
   * Links the recorded sounds to the captures of new history entries, in order, and keeps them in the
   * project (IndexedDB), so that they can still be downloaded after the app is reopened.
   */
  function keepSounds(entries: SessionState['entries'], sounds: Uint8Array[]): void {
    const ids = entries.flatMap((entry) => (entry.captures ?? []).map((id) => ({ entry: entry.id, id })))
    // A failed command lists its captures, then keeps them in entries of their own: same sounds.
    const byCapture = new Map<string, Uint8Array>()
    let next = 0
    for (const { entry, id } of ids) {
      if (!byCapture.has(id) && next < sounds.length) byCapture.set(id, sounds[next++])
      const wav = byCapture.get(id)
      if (!wav) continue
      showSound(`${entry}:${id}`, id, wav)
      const savedIn = projectId
      void saveSound(projectId, entry, id, wav).then(() => backups?.schedule(savedIn))
    }
  }

  /** Makes a recorded sound downloadable in the history, and the last one from the « ⋯ » menu. */
  function showSound(key: string, captureId: string, wav: Uint8Array): void {
    URL.revokeObjectURL(captureAudio[key] ?? '')
    captureAudio[key] = URL.createObjectURL(new Blob([wav as BlobPart], { type: 'audio/wav' }))
    lastSound = { captureId, wav }
  }

  /** The sounds kept for a project, when it is opened. */
  async function loadProjectSounds(id: string): Promise<void> {
    const sounds = await loadSounds(id)
    if (id !== projectId) return
    for (const sound of [...sounds].reverse()) showSound(sound.key, sound.captureId, sound.wav)
  }

  function forgetSounds(): void {
    for (const url of Object.values(captureAudio)) URL.revokeObjectURL(url)
    captureAudio = {}
    lastSound = undefined
  }

  /** A MIDI capture as a .mid file: for the corpus, or to open it elsewhere. */
  async function downloadMidi(id: string): Promise<void> {
    const capture = score.captures?.find((candidate) => candidate.id === id)
    if (!capture) return
    const name = `${capture.midi?.name ? `${capture.midi.name}-` : ''}${capture.id}`.replace(/[\\/:*?"<>|]+/g, '-')
    const hint = await saveFile(captureToMidiFile(capture), `${name}.mid`, 'audio/midi', {
      title: `Prise MIDI ${capture.id}`,
      downloadedHint: 'la prise MIDI, pour le corpus ou pour l’ouvrir ailleurs.',
    })
    if (hint) showNotice(hint)
  }

  async function downloadLastSound(): Promise<void> {
    if (!lastSound) return
    const hint = await saveFile(lastSound.wav, `enregistrement-${lastSound.captureId}.wav`, 'audio/wav', {
      title: `Enregistrement ${lastSound.captureId}`,
      downloadedHint: 'le son de la dernière prise, pour le corpus ou pour l’écouter ailleurs.',
    })
    if (hint) showNotice(hint)
  }

  /** Plays the notes heard in a capture, with a piano (a rhythm on one note). */
  async function playCapture(id: string): Promise<void> {
    const capture = score.captures?.find((candidate) => candidate.id === id)
    if (!capture || capture.notes.length === 0) return
    const first = capture.notes[0].start
    const notes = capture.notes.map((note) => ({
      instrument: 'piano',
      midi: note.midi ?? 76,
      time: note.start - first,
      duration: Math.max(0.12, note.duration),
      velocity: note.velocity ?? 80,
    }))
    const duration = Math.max(...notes.map((note) => note.time + note.duration))
    // A take keeps its own timing, whatever the tempo of the ♩ button.
    listening = undefined
    await startPlayback(notes, duration)
  }

  /** Gives the notes to the player; only the latest call changes the state of the button. */
  async function startPlayback(notes: PlaybackNote[], duration: number): Promise<void> {
    const run = ++playRun
    playError = undefined
    if (playState === 'idle') playState = 'loading'
    try {
      await player.play(notes, duration, endPlayback)
      if (run === playRun && playState === 'loading') playState = 'playing'
    } catch (error) {
      if (run !== playRun) return
      endPlayback()
      playError = `Sons indisponibles : ${error instanceof Error ? error.message : String(error)}`
    }
  }

  function endPlayback(): void {
    listening = undefined
    playState = 'idle'
  }

  /** Plays the score from the selected measure, or from the start, at the tempo of the ♩ button. */
  async function play(): Promise<void> {
    playError = undefined
    const fromMeasure = selectionFocus(score, selection)?.from ?? 1
    const tempo = recordingPrefs.tempo
    const { notes, duration } = playbackNotes(score, { fromMeasure, tempo })
    if (notes.length === 0) {
      playError = 'Aucune note à écouter.'
      return
    }
    listening = { score, fromMeasure, tempo, from: 0 }
    await startPlayback(notes, duration)
  }

  /** The tempo changed while the score plays: goes on from the same place, at the new tempo. */
  function followTempo(tempo: number): void {
    if (!listening || listening.tempo === tempo) return
    const { score: played, fromMeasure } = listening
    const from = ((listening.from + (player.position() ?? 0)) * listening.tempo) / tempo
    const { notes, duration } = playbackNotes(played, { fromMeasure, tempo })
    const left = notesFrom(notes, from)
    // The last notes are fading: let them end.
    if (left.length === 0) return
    listening = { score: played, fromMeasure, tempo, from }
    void startPlayback(left, duration - from)
  }

  // Once the tempo has settled: the slider of the ♩ button goes through many values.
  $effect(() => {
    const { tempo } = recordingPrefs
    const timer = setTimeout(() => followTempo(tempo), TEMPO_SETTLE_MS)
    return () => clearTimeout(timer)
  })

  function stopPlay(): void {
    playRun++
    player.stop()
    endPlayback()
  }

  /**
   * An answer to the agent's question, spoken or typed in the command bar: a choice (« la deuxième »,
   * words of a choice), « ignorer », or else the person's own words. False when there is nothing to answer.
   */
  function answerQuestion(said: string): boolean {
    const question = pending?.question
    const text = said.trim()
    if (!question || !text) return false
    const answer = matchChoice(text, question.choices)
    question.answer(answer ? (answer.kind === 'choice' ? answer.choice : undefined) : text)
    return true
  }

  function replaceScore(next: Score): void {
    openNewProject(newSession(next))
  }

  /** What the debug export and the upload hold: the open project, the log, the device. */
  async function debugInput() {
    const [sounds, events, dictations, device] = await Promise.all([
      loadSounds(projectId),
      listEvents(),
      listDictations(),
      (await import('./debug/export')).describeDevice(),
    ])
    return {
      projectId,
      session,
      settings: settingsWithoutKeys(stored),
      sounds,
      events,
      dictations,
      device,
      build: { ...__APP_BUILD__, url: location.href.split('?')[0] },
    }
  }

  /** Settings → Débogage: everything needed to analyse a session, in one .zip. */
  async function exportDebug(): Promise<string> {
    const { buildDebugZip } = await import('./debug/export')
    const input = await debugInput()
    const { events, sounds, dictations } = input
    const zip = await buildDebugZip(input)
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
    const name = `braintomiouze-debug-${stamp}.zip`
    const notice = await saveFile(zip, name, 'application/zip', {
      title: 'Données de débogage',
      downloadedHint: 'envoyez-le depuis l’app Fichiers.',
    })
    const size = `${(zip.length / 1e6).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Mo`
    return (
      notice ??
      `${name} (${size}) : ${events.length} événements, ${sounds.length} prise(s), ${dictations.length} dictée(s).`
    )
  }

  let debugSendOpen = $state(false)
  const uploadDestination = $derived(stored.debug?.upload)

  /** ⋯ → Envoyer à l'analyse: the same data, unzipped, into the chosen online folder, with a message. */
  async function sendDebug(note: string, onProgress: (done: number, total: number) => void) {
    const destination = uploadDestination
    if (!destination) throw new Error('Aucune destination choisie.')
    const { uploadDebug } = await import('./debug/upload')
    const folder = openDestination($state.snapshot(destination))
    const sent = await uploadDebug(folder, await debugInput(), note, onProgress)
    void logEvent('app', { debugUpload: sent.folder, bytes: sent.bytes, id: sent.receipt.id })
    const size = `${(sent.bytes / 1e6).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Mo`
    return { url: sent.receipt.url, text: `Envoyé (${size}) : ${sent.folder}.` }
  }

  function saveAgentSettings(next: StoredSettings): void {
    // The dialog's copy may predate the sign-in: the account signed in stays (otherwise every reload
    // took it for a new sign-in and backed up every project again).
    if (next.backup && stored.backup?.kind === next.backup.kind && !next.backup.account)
      next = { ...next, backup: { ...next.backup, account: stored.backup.account } }
    stored = next
    saveSettings(next)
    settingsOpen = false
    if (!next.backup && backups) void signOutOneDrive()
    else if (next.backup && !backups) void startBackups()
  }

  function onkeydown(event: KeyboardEvent): void {
    const typing =
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLTextAreaElement ||
      (event.target instanceof HTMLElement && event.target.isContentEditable)
    if (pending || settingsOpen || projectsOpen || debugSendOpen || conflictView) return
    // Alt+M, in the command field too: the next model (« µ » is what Alt+M types on a Mac).
    if (event.altKey && !event.ctrlKey && !event.metaKey && /^[mµ]$/i.test(event.key)) {
      event.preventDefault()
      const next = models[(models.findIndex((model) => model.current) + 1) % models.length]
      if (next && !next.current) chooseModel(next)
      return
    }
    if (typing) return
    // ↑/↓ a semitone, Ctrl+↑/↓ an octave, Suppr. to erase: on the selection, without the model.
    // Ctrl+C, Ctrl+X, Ctrl+V: copy, cut, paste.
    const action = shortcutAction(event, radialPrefs.modes.paste)
    // Text selected in the page (a summary of the history): the browser copies it.
    if ((action?.kind === 'copy' || action?.kind === 'cut') && !getSelection()?.isCollapsed) return
    if (action?.kind === 'paste' && !selection && clipboard) {
      showNotice('Choisissez où coller : une note, un silence ou une mesure.', true)
      return
    }
    if (action && selection) {
      event.preventDefault()
      manualCommand(action)
      return
    }
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z') return
    event.preventDefault()
    if (event.shiftKey) {
      if (canRedo(session)) update(redo(session))
    } else if (canUndo(session)) {
      update(undo(session))
    }
  }
</script>

<svelte:window {onkeydown} />

<div class="app" style:--top-h="{topHeight}px" style:--bottom-h="{bottomHeight}px">
  <div class="top" bind:clientHeight={topHeight}>
    <Toolbar
      title={score.title}
      {musicXml}
      {agentLabel}
      agentReady={!problem}
      {models}
      onModel={chooseModel}
      busy={!!pending}
      canUndo={canUndo(session)}
      canRedo={canRedo(session)}
      onUndo={() => update(undo(session))}
      onRedo={() => update(redo(session))}
      onExport={exportMusicXml}
      onProjects={showProjects}
      onSaveProject={saveProjectFile}
      lastSound={lastSound?.captureId}
      onDownloadSound={downloadLastSound}
      onSendDebug={() => (debugSendOpen = true)}
      onOpenFile={openChosenFile}
      onRename={rename}
      onNewScore={() => replaceScore(createEmptyScore())}
      onTestScore={() => replaceScore(buildTestScore())}
      onSettings={() => (settingsOpen = true)}
      {playState}
      tempo={recordingPrefs.tempo}
      onPlay={play}
      onStopPlay={stopPlay}
    />
  </div>
  {#if playError || notice}
    <div class="notices">
      <div class="notice-line">
        {#if playError}<span class="error" role="status">{playError}</span>{/if}
        {#if notice}<span class:error={notice.error} role="status" data-testid="export-notice">{notice.text}</span>{/if}
      </div>
    </div>
  {/if}
  <main>
    <section class="score-area" aria-label="Partition">
      {#if musicXml}
        <ScoreView
          bind:this={scoreView}
          musicXml={shownXml}
          bind:selection
          highlightIds={previewed?.changedIds ?? session.lastChangedIds}
          previewing={!!previewed}
          {hiddenIds}
          voiceIds={shownVoiceIds}
          {measureIds}
          {staffIds}
          fromStroke={(ids, previous) => selectionFromIds(score, ids, previous)}
          onMenu={(point) => (radial = point)}
          onWrite={toggleWriting}
          writing={!!writing}
        />
      {:else}
        <div class="empty-score" data-testid="empty-score">
          <p><strong>La partition est vide.</strong></p>
          <p>
            Décrivez ce que vous voulez écrire dans la barre en bas, par exemple « Partition pour flûte et violoncelles,
            do mineur, 4/4 ».
          </p>
          {#if problem}
            <p>
              Configurez d’abord l’agent :
              <button type="button" class="link" onclick={() => (settingsOpen = true)}>ouvrir les réglages</button>.
            </p>
          {/if}
        </div>
      {/if}
    </section>
    <HistoryPanel
      items={session.entries}
      {pending}
      {undoableId}
      onUndo={() => update(undo(session))}
      onRecall={(command) => commandBar?.recall(command)}
      {captureAudio}
      {captureIds}
      midiCaptureIds={(score.captures ?? []).filter((capture) => capture.midi).map((capture) => capture.id)}
      onPlayCapture={playCapture}
      onDownloadMidi={downloadMidi}
    />
  </main>
  <div class="bottom" bind:clientHeight={bottomHeight} onfocusin={onBottomFocus}>
    {#if writing && writingStaff}
      {#key inkKey}
        <InkStrip
          {score}
          staffId={writingStaff}
          measure={writing.measure}
          book={ink[inkKey]}
          onBook={(book) => (ink = { ...ink, [inkKey]: book })}
          onClose={() => (writing = undefined)}
        />
      {/key}
    {/if}
    <CommandBar
      bind:this={commandBar}
      {suggestions}
      onSuggest={suggest}
      {previous}
      busy={!!pending}
      selection={selectionLabel}
      notice={problem}
      speech={speechInput}
      {manual}
      onToggleMode={() => saveSettings((stored = { ...stored, sendMode: manual ? 'auto' : 'manual' }))}
      answering={!!pending?.question}
      onAnswer={answerQuestion}
      onListen={() => speechOutput?.cancel()}
      onSubmit={submit}
      onStop={() => {
        anticipated?.cancel()
        recorder?.cancel()
        controller?.abort()
      }}
      onClearSelection={() => (selection = undefined)}
      recorder={canRecord}
      {recording}
      {recordNotice}
      onRecord={recordFirst}
      onFinishRecording={() => recorder?.finish()}
      onCancelRecording={() => recorder?.cancel()}
      countIn={recordingPrefs}
      onCountIn={(patch) => saveSettings((stored = { ...stored, recording: { ...recordingPrefs, ...patch } }))}
      relay={canRecord && speechInput && recordingPrefs.relay
        ? {
            triggers: (phrase) =>
              endsWithTrigger(phrase, {
                hasSelection: !!selection,
                justRecorded: session.entries.at(-1)?.kind === 'capture',
              }),
            play: playForRelay,
            overrun: (before, final) =>
              relayOverrun(before, final, {
                hasSelection: !!selection,
                justRecorded: session.entries.at(-1)?.kind === 'capture',
              }),
            cancel: () => {
              void logEvent('speech', { phase: 'relay-overrun' }, projectId)
              recorder?.cancel()
            },
          }
        : undefined}
    />
  </div>
</div>

{#if radial && selection}
  {#key radial}
    <RadialMenu
      x={radial.x}
      y={radial.y}
      busy={!!pending}
      prefs={radialPrefs}
      durations={{
        ...selectionDurationInfo(score, selection),
        ...(clipboard ? { clipboard: fragmentText(clipboard) } : {}),
      }}
      margins={{ top: topHeight, bottom: bottomHeight }}
      moves={radialMoves}
      measures={selection.kind === 'range'}
      onMove={(direction) => (selection = radialMoves[direction] ?? selection)}
      onPrefs={(next) => saveRadialPrefs((radialPrefs = next))}
      onAction={manualCommand}
      onPreview={previewChordAction}
      onClose={() => (radial = undefined)}
      onOutside={radialOutside}
    />
  {/key}
{/if}

<DebugSendDialog
  open={debugSendOpen}
  destination={uploadDestination ? destinationLabel(uploadDestination) : undefined}
  onSend={sendDebug}
  onSettings={() => {
    debugSendOpen = false
    settingsOpen = true
  }}
  onClose={() => (debugSendOpen = false)}
/>
<ProjectsDialog
  open={projectsOpen}
  {projects}
  currentId={projectId}
  onOpen={openStoredProject}
  onDuplicate={duplicateStoredProject}
  onDelete={deleteStoredProject}
  onClose={() => (projectsOpen = false)}
  drive={backups && backupAccount ? { account: backupAccount, items: driveItems, error: driveError } : undefined}
  backedUp={(id) => backups?.state(id)?.at}
  onListDrive={listDrive}
  onOpenDrive={openFromDrive}
  onRename={renameStoredProject}
  onSaveFile={saveStoredProjectFile}
  onNew={() => {
    projectsOpen = false
    replaceScore(createEmptyScore())
  }}
  onOpenFile={(file) => {
    projectsOpen = false
    void openChosenFile(file)
  }}
/>

<ConflictDialog
  view={conflictView?.view}
  onChoose={chooseVersion}
  onLater={() => conflictView && postponeConflict(conflictView.conflict)}
/>

<SettingsDialog
  open={settingsOpen}
  {stored}
  speechInput={!!speechInput}
  speechOutput={!!speechOutput}
  audioInput={!!audioInput}
  midiAvailable={typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator}
  {midiDevices}
  midiError={recordingPrefs.source === 'midi' ? midiError : undefined}
  onSave={saveAgentSettings}
  onClose={() => (settingsOpen = false)}
  {whisperState}
  onExportDebug={exportDebug}
  onClearDebug={clearDebugData}
  {backupAccount}
  {guessedDeviceName}
  {backupExpired}
  {backupState}
  onBackupSignIn={(next) => void signInOneDrive(next)}
  onBackupSignOut={() => void signOutOneDrive()}
  onBackupNow={() => void listProjects().then((list) => list.forEach((project) => backups?.schedule(project.id, 0)))}
/>

<style>
  .app {
    display: flex;
    flex-direction: column;
    min-height: 100vh;
    min-height: 100dvh;
  }

  main {
    flex: 1;
    display: grid;
    grid-template-columns: minmax(0, 1fr) 340px;
    gap: 16px;
    padding: 16px;
    align-items: start;
  }

  /* History folded away: the score takes the width. */
  main:has(> :global(.history.folded.wide)) {
    grid-template-columns: minmax(0, 1fr) auto;
  }

  /* The toolbar and the command bar stay on screen; only the score scrolls under them. */
  .top {
    position: sticky;
    top: 0;
    z-index: 30;
    background: var(--bg);
  }

  /* Messages float under the toolbar without taking room: one that comes or goes must not move the score
     (nor the radial menu open on it). Outside the toolbar, to stay above the score but below every menu:
     those of the toolbar (30) and the radial menu (20). */
  .notices {
    position: sticky;
    top: var(--top-h);
    z-index: 10;
    height: 0;
  }

  .notice-line {
    padding: 6px 16px;
    background: var(--bg);
    border-bottom: 1px solid var(--border);
    box-shadow: 0 2px 6px rgb(0 0 0 / 0.12);
    font-size: 0.85rem;
    color: var(--muted);
  }

  .notice-line .error {
    color: var(--danger);
  }

  .bottom {
    position: sticky;
    bottom: 0;
    z-index: 30;
  }

  /* Computer: the history stays beside the score, between the two bars. */
  main > :global(.history) {
    position: sticky;
    top: calc(var(--top-h) + 16px);
    max-height: calc(100dvh - var(--top-h) - var(--bottom-h) - 32px);
  }

  /* Phone: under the score, kept just above the command bar. */
  @media (max-width: 900px) {
    main {
      grid-template-columns: minmax(0, 1fr);
    }

    main > :global(.history) {
      top: auto;
      bottom: calc(var(--bottom-h) + 4px);
      z-index: 2;
      max-height: min(50vh, calc(100dvh - var(--top-h) - var(--bottom-h) - 16px));
      box-shadow: 0 -2px 10px rgb(0 0 0 / 0.08);
    }
  }

  .empty-score {
    padding: 24px;
    border: 1px dashed var(--border);
    border-radius: 8px;
    background: var(--panel);
    color: var(--muted);
  }

  .empty-score p {
    margin: 0 0 8px;
  }

  .empty-score strong {
    color: var(--text);
  }

  .link {
    border: none;
    background: none;
    padding: 0;
    color: var(--accent);
    text-decoration: underline;
    cursor: pointer;
    font: inherit;
  }
</style>
