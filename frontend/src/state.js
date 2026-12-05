import {
  GetSettings, SaveSettings, RegeneratePinCode, GetStatus, StartMirroring,
  StopMirroring, ShowMirroredScreen, GetVersion,
  GetSettingsFolder, GetLogsFolder, OpenLogsFolder, OpenExternalURL, Quit,
  ChooseScreenshotsFolder, ChooseVideosFolder,
  GetCastStatus, DiscoverCastTargets, StartDesktopCast, SubmitCastPIN, StopDesktopCast, ForgetCastTarget,
} from '../wailsjs/go/main/App';
import { WindowHide } from '../wailsjs/runtime/runtime';
import { friendlyErrorMessage, MAX_PC_NAME_BYTES } from './format.js';

export const CONNECTION_WAIT_MS = 12000;
export const state = {
  settings: null,
  draft: null,
  version: '',
  settingsFolder: '',
  logsFolder: '',
  logWarning: '',
  status: { status: 'stopped' },
  statusSince: 0,
  connectionSlow: false,
  route: 'panel',
  renaming: false,
  details: {},
  scrollPositions: {},
  focusTarget: '',
  toasts: [],
  error: '',
  fieldError: '',
  loading: true,
  saving: false,
  busy: false,
  busyAction: '',
  cast: { revision: 0, status: 'stopped', available: false, targets: [] },
  castSelected: '',
  castPin: '',
  castError: '',
  castAction: '',
};

let nextToastId = 1;
let engineEventRevision = 0;
let settingsEventRevision = 0;
let commandRevision = 0;
let castCommandRevision = 0;

export function clone(value) { return JSON.parse(JSON.stringify(value)); }

function persisted(settings) {
  if (!settings) return null;
  const { loadError, logWarning, ...rest } = settings;
  return rest;
}

export function hasDraftChanges() {
  return state.draft !== null
    && JSON.stringify(persisted(state.draft)) !== JSON.stringify(persisted(state.settings));
}

function acceptSettings(settings, preserveDraft = true) {
  // Rebase only edited fields. Background updates must neither erase edits nor
  // make untouched, stale fields look like new changes.
  const edits = preserveDraft && state.draft && state.settings
    ? Object.fromEntries(Object.entries(persisted(state.draft))
      .filter(([key, value]) => value !== state.settings[key]))
    : {};
  state.settings = settings;
  state.logWarning = settings.logWarning || '';
  state.draft = { ...clone(settings), ...edits };
}

function acceptSnapshot(snapshot) {
  if (!state.statusSince || snapshot.status !== state.status.status
    || snapshot.deviceName !== state.status.deviceName
    || Boolean(snapshot.videoReceived) !== Boolean(state.status.videoReceived)) {
    state.statusSince = Date.now();
    state.connectionSlow = false;
  }
  if (snapshot.status !== 'connecting') state.connectionSlow = false;
  state.status = snapshot;
}

export function clearError() {
  state.error = '';
  state.fieldError = '';
}

function setError(error, render) {
  state.error = friendlyErrorMessage(error);
  render();
}

export function pushToast(message, tone, render) {
  const id = nextToastId++;
  state.toasts = [...state.toasts.slice(-2), { id, message, tone: tone ?? 'info' }];
  render({ transient: true });
  const timer = setTimeout(() => dismissToast(id, render), 4500);
  timer.unref?.();
}

export function dismissToast(id, render) {
  state.toasts = state.toasts.filter(toast => toast.id !== id);
  render({ transient: true });
}

export async function load(render) {
  const engineRevisionAtLoad = engineEventRevision;
  const settingsRevisionAtLoad = settingsEventRevision;
  state.loading = true;
  clearError();
  render();
  try {
    const [settings, version, status, settingsFolder, logsFolder, cast] = await Promise.all([
      GetSettings(), GetVersion(), GetStatus(), GetSettingsFolder(), GetLogsFolder(), GetCastStatus(),
    ]);
    if (settingsEventRevision === settingsRevisionAtLoad) acceptSettings(settings);
    if (engineEventRevision === engineRevisionAtLoad) acceptSnapshot(status);
    state.version = version;
    state.settingsFolder = settingsFolder;
    state.logsFolder = logsFolder;
    acceptCastSnapshot(cast);
    if (state.route === 'panel' && castIsActive()) state.route = 'cast';
    state.error = state.settings.loadError || '';
  } catch (error) {
    state.error = friendlyErrorMessage(error);
  } finally {
    state.loading = false;
    render();
  }
  if (state.route === 'cast') enterCast(render);
}

function acceptCastSnapshot(snapshot) {
  if (!snapshot || snapshot.revision < state.cast.revision) return;
  if (snapshot.status !== 'pairing') state.castPin = '';
  if (snapshot.status === 'discovering') state.castError = '';
  state.cast = snapshot;
  if (snapshot.status !== 'discovering'
    && !snapshot.targets.some(target => target.id === state.castSelected && target.canMirror)) state.castSelected = '';
}

function castIsActive() {
  return ['connecting', 'pairing', 'streaming', 'stopping'].includes(state.cast.status);
}

export function receiveCastEvent(snapshot, render) {
  const previous = state.cast.status;
  acceptCastSnapshot(snapshot);
  if (state.route === 'cast' && previous !== 'pairing' && state.cast.status === 'pairing') state.focusTarget = 'cast-pin';
  render({ castOnly: state.route !== 'cast' });
}

function enterCast(render) {
  if (state.cast.available && state.cast.status === 'stopped' && !state.cast.targets.length && !state.castAction)
    discoverCastTargets(render);
}

async function castCommand(action, command, render) {
  if (state.castAction && (action !== 'stop' || state.castAction === 'stop')) return;
  const revision = ++castCommandRevision;
  state.castAction = action;
  state.castError = '';
  render();
  try {
    await command();
    const snapshot = await GetCastStatus();
    if (revision === castCommandRevision) acceptCastSnapshot(snapshot);
  } catch (error) {
    if (revision === castCommandRevision) state.castError = friendlyErrorMessage(error);
  } finally {
    if (revision === castCommandRevision) {
      state.castAction = '';
      render();
    }
  }
}

export const discoverCastTargets = render => castCommand('discover', DiscoverCastTargets, render);
export const stopDesktopCast = render => castCommand('stop', StopDesktopCast, render);
export const startDesktopCast = render => castCommand('start', () => StartDesktopCast(state.castSelected, state.cast.revision), render);
export const forgetCastTarget = render => castCommand('forget', async () => {
  await ForgetCastTarget(state.castSelected);
  pushToast('Pairing forgotten. The target will ask for a code next time.', 'success', render);
}, render);

export function selectCastTarget(id, render) {
  if (!['stopped', 'ready', 'error'].includes(state.cast.status) || state.castAction) return;
  if (!state.cast.targets.some(target => target.id === id && target.canMirror)) return;
  state.castSelected = id;
  state.castError = '';
  render();
}

export async function submitCastPIN(render) {
  if (!/^[0-9]{4}$/.test(state.castPin)) {
    state.castError = 'Enter the four-digit code shown on the AirPlay target.';
    render();
    return;
  }
  const pin = state.castPin;
  state.castPin = '';
  await castCommand('pin', () => SubmitCastPIN(pin, state.cast.revision), render);
}

export function receiveEngineEvent(event, render) {
  engineEventRevision++;
  const changed = event.Snapshot && JSON.stringify(event.Snapshot) !== JSON.stringify(state.status);
  if (event.Snapshot) acceptSnapshot(event.Snapshot);
  // In Settings, update the receiver indicator without interrupting typing,
  // keyboard focus, or an open native select menu.
  render({ statusOnly: state.route !== 'panel' || !changed });
  // A first connection is proof the setup worked; the intro has done its job.
  if (state.status.status === 'mirroring' && state.settings?.firstRun) dismissFirstRun(render, false);
}

export function receiveSettingsUpdate(settings, render) {
  settingsEventRevision++;
  acceptSettings(settings);
  render();
}

export function receiveLogWarning(message, render) {
  state.logWarning = String(message || '');
  render({ statusOnly: true });
}

export function tickConnection(render, now = Date.now()) {
  if (state.status.status === 'connecting' && !state.connectionSlow
    && state.statusSince && now - state.statusSince >= CONNECTION_WAIT_MS) {
    state.connectionSlow = true;
    render({ statusOnly: state.route !== 'panel' });
  }
}

export async function navigate(route, render) {
  if (!['panel', 'cast', 'settings'].includes(route)) route = 'panel';
  if (hasDraftChanges() && !await saveDraft(render)) return;
  state.renaming = false;
  if (state.route !== route) {
    state.route = route;
    state.focusTarget = 'page-title';
    render();
  }
  if (route === 'cast') enterCast(render);
}

export function setDraftField(field, value, render) {
  if (state.saving || !state.draft) return;
  clearError();
  state.draft = { ...state.draft, [field]: value };
  render();
}

export function revertDraft(render) {
  clearError();
  acceptSettings(state.settings, false);
  render();
}

function validateName(name) {
  if (!name.trim()) {
    state.fieldError = 'Give this PC a name so you can find it on your iPhone.';
    return false;
  }
  if (new TextEncoder().encode(name.trim()).length > MAX_PC_NAME_BYTES) {
    state.fieldError = 'Use a shorter PC name so it fits in Screen Mirroring.';
    return false;
  }
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    state.fieldError = 'Use a PC name without control characters.';
    return false;
  }
  return true;
}

let pendingSave = null;

// Settings save as soon as they change; there is no Save button. Saves are
// serialized, and edits made while one is in flight are saved right after it.
export async function saveDraft(render) {
  if (pendingSave) {
    await pendingSave;
    if (pendingSave) return saveDraft(render);
  }
  if (!hasDraftChanges()) return true;
  clearError();
  if (!validateName(state.draft.deviceName)) {
    render({ fieldOnly: true });
    return false;
  }
  state.saving = true;
  let saved = false;
  pendingSave = (async () => {
    try {
      acceptSettings(await SaveSettings(clone(state.draft)));
      saved = true;
    } catch (error) {
      state.error = friendlyErrorMessage(error);
    } finally {
      state.saving = false;
      pendingSave = null;
    }
  })();
  await pendingSave;
  render();
  if (saved && hasDraftChanges()) return saveDraft(render);
  return saved;
}

export function changeSetting(field, value, render) {
  if (!state.draft) return Promise.resolve(false);
  clearError();
  state.draft = { ...state.draft, [field]: value };
  return saveDraft(render);
}

export function startRename(render) {
  state.renaming = true;
  state.focusTarget = 'field-deviceName';
  render();
}

export async function finishRename(render) {
  if (await saveDraft(render)) {
    state.renaming = false;
    render();
  }
}

export function cancelRename(render) {
  state.renaming = false;
  revertDraft(render);
}

export async function chooseCaptureFolder(field, render) {
  if (state.saving || !state.draft) return;
  try {
    const choose = field === 'screenshotsFolder' ? ChooseScreenshotsFolder : ChooseVideosFolder;
    const folder = await choose();
    if (folder) await changeSetting(field, folder, render);
  } catch (error) {
    setError(error, render);
  }
}

export function resetCaptureFolder(field, render) {
  return changeSetting(field, '', render);
}

export async function regeneratePin(render) {
  if (state.saving) return;
  clearError();
  state.saving = true;
  render();
  try {
    acceptSettings(await RegeneratePinCode());
  } catch (error) {
    state.error = friendlyErrorMessage(error);
  } finally {
    state.saving = false;
    render();
  }
}

// Got it ends the intro. MirrorMe keeps running by the clock, so the window
// hides; receiving has been running since launch.
export async function dismissFirstRun(render, hide = true) {
  if (state.saving || !state.settings?.firstRun) return;
  if (state.renaming && !await saveDraft(render)) return;
  clearError();
  state.saving = true;
  state.renaming = false;
  render();
  try {
    acceptSettings(await SaveSettings({ ...clone(state.settings), firstRun: false }), false);
    state.focusTarget = 'page-title';
  } catch (error) {
    state.error = friendlyErrorMessage(error);
    hide = false;
  } finally {
    state.saving = false;
    render();
  }
  if (hide) WindowHide();
}

async function receiverCommand(action, command, render) {
  if (state.busy && (action !== 'stop' || state.busyAction === 'stop')) return;
  const revision = ++commandRevision;
  clearError();
  state.busy = true;
  state.busyAction = action;
  render();
  try {
    await command();
  } catch (error) {
    if (revision === commandRevision) state.error = friendlyErrorMessage(error);
  } finally {
    // Cancel can supersede a pending start or setup request.
    if (revision === commandRevision) {
      state.busy = false;
      state.busyAction = '';
      render();
    }
  }
}

export const startMirroring = render => receiverCommand('start', StartMirroring, render);
export const stopMirroring = render => receiverCommand('stop', StopMirroring, render);

export async function showMirroredScreen(render) {
  if (state.status.status === 'paused') return;
  clearError();
  try {
    if (!await ShowMirroredScreen()) {
      pushToast('The video window is not available yet. Try reconnecting from your iPhone.', 'warning', render);
    }
  } catch (error) {
    setError(error, render);
  }
}

export async function openLogsFolder(render) {
  try { await OpenLogsFolder(); } catch (error) { setError(error, render); }
}

export async function openExternalURL(url, render) {
  try { await OpenExternalURL(url); } catch (error) { setError(error, render); }
}

export function hideWindow() { WindowHide(); }

export async function quitApp(render) {
  try { await Quit(); } catch (error) { setError(error, render); }
}
