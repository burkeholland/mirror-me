// Development fixture only. This file is not an entry point in production.
// No receiver, system settings, clipboard, or real phone is accessed.
import { settingsFixture, snapshotFixture, castSnapshotFixture } from './fixtures.mjs';

const params = new URLSearchParams(location.search);
if (params.get('frame') === '1') document.body.classList.add('preview-frame');
let settings = {
  ...settingsFixture,
  firstRun: params.get('onboarding') === '1',
  theme: params.get('theme') || 'light',
  deviceName: params.get('name') || settingsFixture.deviceName,
  requirePin: params.get('pin') === '1',
  pinCode: params.get('pin') === '1' ? '2468' : '',
};
function receiverSnapshot(status) {
  return { ...snapshotFixture(status), backend: 'native' };
}
let snapshot = receiverSnapshot(params.get('state') || 'advertising');
if (params.get('video') === '1') snapshot.videoReceived = true;
const listeners = new Map();
const calls = [];
let command = 0;
let cast = castSnapshotFixture(params.get('cast') || 'ready');
function setCast(status) {
  cast = castSnapshotFixture(status, cast.revision + 1);
  emit('cast-status', structuredClone(cast));
}

function emit(name, event) {
  for (const callback of listeners.get(name) || []) callback(event);
}

function setStatus(status) {
  snapshot = receiverSnapshot(status);
  emit('engine-status', { Snapshot: snapshot, Activity: `Preview: ${status}` });
}

window.go = { main: { App: {
  GetSettings: async () => structuredClone(settings),
  GetStatus: async () => structuredClone(snapshot),
  GetCastStatus: async () => structuredClone(cast),
  DiscoverCastTargets: async () => {
    calls.push(['cast-discover']);
    setCast('discovering');
    setTimeout(() => { if (cast.status === 'discovering') setCast('ready'); }, 300);
  },
  StartDesktopCast: async id => { calls.push(['cast-start', id]); setCast('pairing'); },
  SubmitCastPIN: async () => { calls.push(['cast-pin']); setCast('streaming'); },
  StopDesktopCast: async () => {
    calls.push(['cast-stop']);
    const refresh = Boolean(cast.target);
    setCast('stopped');
    if (refresh) {
      setCast('discovering');
      setTimeout(() => { if (cast.status === 'discovering') setCast('ready'); }, 300);
    }
  },
  ForgetCastTarget: async id => { calls.push(['cast-forget', id]); },
  GetVersion: async () => params.get('version') || 'UI preview',
  GetSettingsFolder: async () => 'Preview only - no files are changed',
  GetLogsFolder: async () => 'Preview only - no log files are created',
  SaveSettings: async next => {
    calls.push(['save', structuredClone(next)]);
    settings = { ...next, deviceName: next.deviceName.trim() };
    if (settings.requirePin && !settings.pinCode) settings.pinCode = '2468';
    if (!settings.requirePin) settings.pinCode = '';
    emit('settings-updated', structuredClone(settings));
    return structuredClone(settings);
  },
  RegeneratePinCode: async () => {
    settings = { ...settings, pinCode: settings.pinCode === '2468' ? '1357' : '2468' };
    emit('settings-updated', structuredClone(settings));
    return structuredClone(settings);
  },
  StartMirroring: async () => {
    calls.push(['start']);
    const current = ++command;
    setStatus('starting');
    setTimeout(() => { if (current === command) setStatus('advertising'); }, 300);
  },
  StopMirroring: async () => {
    calls.push(['stop']);
    command++;
    setStatus('stopped');
  },
  ShowMirroredScreen: async () => snapshot.status === 'mirroring',
  OpenSettingsFolder: async () => { calls.push(['open-folder']); },
  OpenLogsFolder: async () => { calls.push(['open-logs-folder']); },
  OpenExternalURL: async url => { calls.push(['open-url', url]); },
  Quit: async () => { calls.push(['quit']); },
} } };

window.runtime = {
  EventsOnMultiple(name, callback) {
    if (!listeners.has(name)) listeners.set(name, []);
    listeners.get(name).push(callback);
    return () => listeners.set(name, listeners.get(name).filter(item => item !== callback));
  },
  WindowHide: () => { calls.push(['hide']); },
  WindowSetDarkTheme: () => { calls.push(['native-theme', 'dark']); },
  WindowSetLightTheme: () => { calls.push(['native-theme', 'light']); },
  WindowSetSystemDefaultTheme: () => { calls.push(['native-theme', 'system']); },
};

const { state } = await import('../src/state.js');
state.route = ['panel', 'cast', 'settings'].includes(params.get('route')) ? params.get('route') : 'panel';
if (params.get('advanced') === '1') state.details.advanced = true;
if (params.get('about') === '1') state.details.about = true;
const { render } = await import('../src/main.js');
window.__mirrorMePreview = { state, setStatus, setCast, render, calls, emit };
if (params.get('slow') === '1') {
  const pending = setInterval(() => {
    if (state.loading) return;
    clearInterval(pending);
    state.statusSince = Date.now() - 13000;
  }, 20);
}
