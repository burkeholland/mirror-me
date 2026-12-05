import {
  state, load, navigate, setDraftField, changeSetting, saveDraft, regeneratePin, dismissFirstRun,
  startRename, finishRename, cancelRename,
  startMirroring, stopMirroring, showMirroredScreen, openLogsFolder,
  chooseCaptureFolder, resetCaptureFolder, openExternalURL, hideWindow, quitApp, dismissToast,
  discoverCastTargets, selectCastTarget, startDesktopCast, stopDesktopCast, submitCastPIN, forgetCastTarget,
} from './state.js';
import { refreshFieldError } from './render.js';
import { applyTheme } from './theme.js';

const NUMERIC_FIELDS = new Set(['maxFps', 'idleTimeoutSeconds']);
const boundApps = new WeakSet();

export function bindEvents(app, render) {
  if (boundApps.has(app)) return;
  boundApps.add(app);
  // Delegate to the stable root so replacing a view never duplicates listeners.
  app.addEventListener('click', async event => {
    const control = event.target.closest?.('[data-action], [data-waction]');
    if (!control || control.disabled) return;
    event.preventDefault();
    if (control.dataset.waction === 'hide') { hideWindow(); return; }
    switch (control.dataset.action) {
      case 'nav-panel': await navigate('panel', render); break;
      case 'nav-cast': await navigate('cast', render); break;
      case 'nav-settings': await navigate('settings', render); break;
      case 'cast-discover': await discoverCastTargets(render); break;
      case 'cast-select': selectCastTarget(control.dataset.targetId, render); break;
      case 'cast-start': await startDesktopCast(render); break;
      case 'cast-stop': await stopDesktopCast(render); break;
      case 'cast-forget': await forgetCastTarget(render); break;
      case 'start-mirroring': await startMirroring(render); break;
      case 'stop-mirroring': await stopMirroring(render); break;
      case 'show-mirrored-screen': await showMirroredScreen(render); break;
      case 'rename': startRename(render); break;
      case 'dismiss-first-run': await dismissFirstRun(render); break;
      case 'regenerate-pin': await regeneratePin(render); break;
      case 'dismiss-toast': dismissToast(Number(control.dataset.toastId), render); break;
      case 'reload': await load(render); break;
      case 'open-link': await openExternalURL(control.dataset.url, render); break;
      case 'quit': await quitApp(render); break;
      case 'open-logs-folder': await openLogsFolder(render); break;
      case 'choose-capture-folder': await chooseCaptureFolder(control.dataset.field, render); break;
      case 'reset-capture-folder': await resetCaptureFolder(control.dataset.field, render); break;
    }
  });

  app.addEventListener('submit', event => {
    event.preventDefault();
    if (event.target.id === 'cast-pair-form') submitCastPIN(render);
    if (event.target.id === 'rename-form') finishRename(render);
  });

  app.addEventListener('input', event => {
    const field = event.target;
    if (field.id === 'cast-pin') {
      state.castPin = field.value;
      return;
    }
    // The PC name saves when the field is committed (Enter or leaving it), not per keystroke.
    if (field.id === 'field-deviceName') setDraftField('deviceName', field.value, () => refreshFieldError(app));
  });
  app.addEventListener('change', event => {
    const field = event.target;
    const key = field.dataset.field;
    if (!key) return;
    if (key === 'deviceName') {
      saveDraft(render);
      return;
    }
    const value = field.type === 'checkbox' ? field.checked
      : NUMERIC_FIELDS.has(key) ? Number(field.value) : field.value;
    if (key === 'theme') applyTheme(value, true);
    changeSetting(key, value, render);
  });
  app.addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.target.id === 'field-deviceName' && !event.target.form) {
      event.preventDefault();
      saveDraft(render);
    }
  });
  app.addEventListener('toggle', event => {
    const key = event.target.dataset.disclosure;
    if (key) state.details[key] = event.target.open;
  }, true);
}

export function bindShortcuts(target, render) {
  target.addEventListener('keydown', event => {
    if (event.altKey || event.shiftKey) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (state.renaming) cancelRename(render);
      else if (state.route === 'settings') navigate('panel', render);
      else hideWindow();
      return;
    }
    if (event.ctrlKey && event.key === ',') {
      event.preventDefault();
      navigate('settings', render);
    }
  });
}
