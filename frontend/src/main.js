import './vendor/postrboard.css';
import './style.css';
import {
  state, load, receiveEngineEvent, receiveSettingsUpdate, receiveLogWarning, navigate, tickConnection,
  receiveCastEvent, hideWindow,
} from './state.js';
import { renderApp, refreshToasts, refreshReceiverStatus, refreshElapsed, refreshCastBanner, refreshFieldError, currentView } from './render.js';
import { bindEvents, bindShortcuts } from './events.js';
import { applyTheme } from './theme.js';
import { EventsOn } from '../wailsjs/runtime/runtime';

const app = document.querySelector('#app');
const selectedTheme = () => (state.route === 'settings' ? state.draft?.theme : state.settings?.theme) ?? 'system';

export function render(options = {}) {
  if (options.transient) refreshToasts(app);
  else if (options.statusOnly) refreshReceiverStatus(app);
  else if (options.castOnly) refreshCastBanner(app);
  else if (options.fieldOnly) refreshFieldError(app);
  else {
    applyTheme(selectedTheme(), Boolean(state.settings));
    renderApp(app);
  }
}

bindEvents(app, render);
bindShortcuts(document, render);
render();
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme(selectedTheme(), Boolean(state.settings)));

// Subscribe before the initial requests: live status always wins over a slow snapshot.
EventsOn('engine-status', event => receiveEngineEvent(event, render));
EventsOn('cast-status', snapshot => receiveCastEvent(snapshot, render));
EventsOn('settings-updated', settings => receiveSettingsUpdate(settings, render));
EventsOn('log-warning', message => receiveLogWarning(message, render));
EventsOn('navigate', route => navigate(route, render));
load(render);

// The panel behaves like a tray flyout: clicking elsewhere puts it away.
// Settings, casting, and the intro stay open until closed. Showing the window
// can briefly bounce focus, so only a settled loss of focus hides it.
let focusedAt = 0;
window.addEventListener('focus', () => { focusedAt = Date.now(); });
window.addEventListener('blur', () => {
  if (!focusedAt || Date.now() - focusedAt < 500) return;
  setTimeout(() => {
    if (!document.hasFocus() && currentView() === 'panel' && !state.busy) hideWindow();
  }, 150);
});

setInterval(() => {
  tickConnection(render);
  refreshElapsed(app);
}, 1000);
