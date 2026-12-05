import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { createServer } from 'vite';
import { settingsFixture, snapshotFixture, castSnapshotFixture } from './fixtures.mjs';

const vite = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)),
  configFile: false,
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, watch: null, hmr: false },
});
const {
  state, load, receiveEngineEvent, receiveSettingsUpdate, startMirroring, stopMirroring,
  dismissFirstRun, saveDraft, changeSetting, regeneratePin, navigate,
  startRename, finishRename, tickConnection, hasDraftChanges, setDraftField,
  openExternalURL, showMirroredScreen, receiveLogWarning, openLogsFolder,
  chooseCaptureFolder, resetCaptureFolder, CONNECTION_WAIT_MS,
} = await vite.ssrLoadModule('/src/state.js');
const { renderApp, refreshReceiverStatus, currentView } = await vite.ssrLoadModule('/src/render.js');
const { bindEvents, bindShortcuts } = await vite.ssrLoadModule('/src/events.js');
const { applyTheme } = await vite.ssrLoadModule('/src/theme.js');
const originalWindow = globalThis.window;
const originalDocument = globalThis.document;
const noop = () => {};
const settle = () => new Promise(resolve => setImmediate(resolve));
let saves;
let hides;

after(async () => {
  globalThis.window = originalWindow;
  globalThis.document = originalDocument;
  await vite.close();
});

beforeEach(() => {
  saves = [];
  hides = 0;
  Object.assign(state, {
    settings: { ...settingsFixture }, draft: { ...settingsFixture }, route: 'panel', renaming: false,
    status: { status: 'stopped' }, statusSince: 0, connectionSlow: false,
    logWarning: '', logsFolder: '', toasts: [], error: '', fieldError: '', busy: false, busyAction: '',
    saving: false, loading: false, details: {}, scrollPositions: {}, focusTarget: '',
    cast: castSnapshotFixture(), castSelected: '', castPin: '', castError: '', castAction: '',
  });
  globalThis.document = undefined;
  globalThis.window = {
    matchMedia: () => ({ matches: false }),
    go: { main: { App: {
      GetSettings: async () => ({ ...settingsFixture }),
      GetStatus: async () => ({ status: 'starting' }),
      GetCastStatus: async () => castSnapshotFixture(),
      GetVersion: async () => 'test',
      GetSettingsFolder: async () => 'settings',
      GetLogsFolder: async () => 'logs',
      SaveSettings: async next => { saves.push(next); return { ...next }; },
      StartMirroring: async () => {},
      StopMirroring: async () => {},
      OpenExternalURL: async () => {},
    } } },
    runtime: { WindowHide: () => { hides++; } },
  };
});

function renderHTML() {
  const app = { innerHTML: '', querySelector: () => null };
  renderApp(app);
  return app.innerHTML;
}

function buttonHTML(html, action) {
  return html.match(new RegExp(`<button\\b[^>]*data-action="${action}"[^>]*>[\\s\\S]*?<\\/button>`))?.[0];
}

function boundHandlers() {
  const handlers = {};
  bindEvents({ addEventListener: (name, callback) => { handlers[name] = callback; }, querySelector: () => null }, noop);
  return handlers;
}

function shortcuts() {
  let keydown;
  bindShortcuts({ addEventListener: (_, handler) => { keydown = handler; } }, noop);
  return key => {
    let prevented = false;
    keydown({ ...key, preventDefault: () => { prevented = true; } });
    return prevented;
  };
}

test('title bar and About use the unchanged website brand mark', async () => {
  const websiteMark = (await readFile(new URL('../../site/assets/mark.svg', import.meta.url), 'utf8')).trim();
  const appMark = (await readFile(new URL('../src/assets/mark.svg', import.meta.url), 'utf8')).trim();
  assert.equal(appMark, websiteMark, 'Regenerate app branding when the website mark changes');
  assert.ok(renderHTML().includes(`<div class="brand-mark" aria-hidden="true">${websiteMark}`));
  state.route = 'settings';
  assert.ok(renderHTML().includes(`<div class="about-mark" aria-hidden="true">${websiteMark}`));
});

test('About in Settings shows copyright and warranty information with version-specific source links', () => {
  state.route = 'settings';
  state.version = '0.2.8';
  const html = renderHTML();
  const about = html.slice(html.indexOf('data-disclosure="about"'));
  assert.match(about, /Copyright &copy; 2026 Burke Holland/);
  assert.match(about, /Provided as is, without warranty of any kind/);
  assert.match(about, /The combined app is distributed under GNU GPL version 3 or later; redistribution and modification are allowed under that license/);
  assert.match(about, /MirrorMe is not affiliated with or endorsed by Apple Inc\./);
  assert.match(about, /href="https:\/\/www\.gnu\.org\/licenses\/gpl-3\.0\.txt"[^>]+id="about-license"/);
  assert.match(about, /href="https:\/\/github\.com\/burkeholland\/mirror-me\/releases\/tag\/v0\.2\.8-preview\.1"[^>]+id="about-source"/);
  assert.match(about, /id="about-source"[^>]+data-action="open-link"/);
});

test('startup and connection can both be cancelled', () => {
  for (const status of ['starting', 'connecting']) {
    state.status = { status };
    const button = buttonHTML(renderHTML(), 'stop-mirroring');
    assert.ok(button, `missing Cancel for ${status}`);
    assert.match(button, />Cancel</);
    assert.doesNotMatch(button, /\bdisabled\b/);
  }
  state.status = { status: 'starting' };
  assert.match(renderHTML(), /Getting ready/);
});

test('Cancel stays enabled while a start command is pending', () => {
  state.status = { status: 'starting' };
  state.busy = true;
  state.busyAction = 'start';
  assert.doesNotMatch(buttonHTML(renderHTML(), 'stop-mirroring'), /\bdisabled\b/);
});

test('the panel gives one clear next step for each receiver state', () => {
  state.status = snapshotFixture('advertising');
  let html = renderHTML();
  assert.match(html, /On your iPhone, pick[\s\S]*Preview PC[\s\S]*Screen Mirroring/);
  assert.equal(html.match(/class="panel-actions"/), null);
  state.status = snapshotFixture('mirroring');
  html = renderHTML();
  assert.match(buttonHTML(html, 'show-mirrored-screen'), /Show screen/);
  assert.match(buttonHTML(html, 'stop-mirroring'), />Stop</);
  state.status = snapshotFixture('stopped');
  html = renderHTML();
  assert.match(buttonHTML(html, 'start-mirroring'), /Start receiving/);
  assert.ok(html.includes('id="nav-settings"'));
  assert.ok(buttonHTML(html, 'quit'));
});

test('an unnamed native phone is not shown as disconnected', () => {
  for (const status of ['connecting', 'mirroring', 'paused']) {
    state.status = { status, backend: 'native', deviceName: '' };
    assert.doesNotMatch(renderHTML(), /Not connected|Not receiving/);
  }
});

test('paused mirroring explains recovery without showing a live screen or a connection warning', () => {
  state.status = { status: 'paused', backend: 'native', videoReceived: false, connectedAt: null };
  state.connectionSlow = true;
  const html = renderHTML();
  assert.match(html, /Paused\. Unlock your iPhone to continue\./);
  assert.match(html, /data-receiver-label>Paused</);
  assert.match(buttonHTML(html, 'stop-mirroring'), />Stop</);
  assert.doesNotMatch(buttonHTML(html, 'stop-mirroring'), /\bdisabled\b/);
  assert.equal(buttonHTML(html, 'show-mirrored-screen'), undefined);
  assert.equal(buttonHTML(html, 'start-mirroring'), undefined);
  assert.doesNotMatch(html, /data-elapsed|screen hasn't arrived|Waiting for video/);
});

test('a paused receiver keeps Stop available while a start or settings save is pending', () => {
  state.status = snapshotFixture('paused');
  state.busy = true;
  state.busyAction = 'start';
  state.saving = true;
  assert.doesNotMatch(buttonHTML(renderHTML(), 'stop-mirroring'), /\bdisabled\b/);
  state.busyAction = 'stop';
  assert.match(buttonHTML(renderHTML(), 'stop-mirroring'), /\bdisabled\b/);
});

test('a stale Show screen action cannot reopen a paused video window', async () => {
  let shows = 0;
  window.go.main.App.ShowMirroredScreen = async () => { shows++; return true; };
  state.status = snapshotFixture('paused');
  await showMirroredScreen(noop);
  assert.equal(shows, 0);
  assert.equal(state.toasts.length, 0);
  state.status = snapshotFixture('mirroring');
  await showMirroredScreen(noop);
  assert.equal(shows, 1);
});

test('first run steps aside while an iPhone is connected or paused', () => {
  state.settings.firstRun = true;
  state.status = snapshotFixture('paused');
  assert.equal(currentView(), 'panel');
  const html = renderHTML();
  assert.match(html, /Unlock your iPhone to continue/);
  assert.equal(buttonHTML(html, 'dismiss-first-run'), undefined);
  state.status = snapshotFixture('advertising');
  assert.equal(currentView(), 'intro');
});

test('a live ready event wins over an older initial status request', async () => {
  let resolveSettings;
  window.go.main.App.GetSettings = () => new Promise(resolve => { resolveSettings = resolve; });
  const loading = load(noop);
  receiveEngineEvent({ Snapshot: { status: 'advertising' }, Activity: 'Ready' }, noop);
  resolveSettings({ ...settingsFixture });
  await loading;
  assert.equal(state.status.status, 'advertising');
});

test('a live startup error is not replaced by an older initial status request', async () => {
  let resolveSettings;
  window.go.main.App.GetSettings = () => new Promise(resolve => { resolveSettings = resolve; });
  const loading = load(noop);
  receiveEngineEvent({ Snapshot: { status: 'error', lastError: 'Receiver did not become ready.' } }, noop);
  resolveSettings({ ...settingsFixture });
  await loading;
  assert.equal(state.status.status, 'error');
  assert.match(renderHTML(), /Receiver did not become ready\./);
  assert.match(buttonHTML(renderHTML(), 'start-mirroring'), /Try again/);
});

test('newer settings events also win over initial loading', async () => {
  let resolveSettings;
  window.go.main.App.GetSettings = () => new Promise(resolve => { resolveSettings = resolve; });
  const loading = load(noop);
  receiveSettingsUpdate({ ...settingsFixture, deviceName: 'Newer PC' }, noop);
  resolveSettings({ ...settingsFixture });
  await loading;
  assert.equal(state.settings.deviceName, 'Newer PC');
});

test('initial-load errors provide recovery rather than an endless loading screen', async () => {
  state.settings = null;
  state.draft = null;
  window.go.main.App.GetSettings = async () => { throw new Error('Cannot read settings'); };
  await load(noop);
  assert.equal(state.loading, false);
  assert.match(renderHTML(), /Cannot read settings/);
  assert.ok(buttonHTML(renderHTML(), 'reload'));
});

test('Cancel invokes the stop binding and restores the controls', async () => {
  let stopped = 0;
  window.go.main.App.StopMirroring = async () => { stopped++; };
  await stopMirroring(noop);
  assert.equal(stopped, 1);
  assert.equal(state.busy, false);
});

test('a superseded start completion does not unlock a still-running cancellation', async () => {
  let failStart;
  let finishStop;
  window.go.main.App.StartMirroring = () => new Promise((_, reject) => { failStart = reject; });
  window.go.main.App.StopMirroring = () => new Promise(resolve => { finishStop = resolve; });
  const starting = startMirroring(noop);
  const stopping = stopMirroring(noop);
  failStart(new Error('Cancelled start'));
  await starting;
  assert.equal(state.busyAction, 'stop');
  assert.equal(state.busy, true);
  finishStop();
  await stopping;
  assert.equal(state.busy, false);
  assert.equal(state.error, '');
});

test('first run shows one intro with the PC name instead of the panel', () => {
  state.settings.firstRun = true;
  state.status = snapshotFixture('advertising');
  const html = renderHTML();
  assert.equal(currentView(), 'intro');
  assert.match(html, /MirrorMe lives in your taskbar/);
  assert.match(html, /class="pc-name"[^>]*>Preview PC</);
  assert.match(html, /Rename this PC/);
  assert.match(buttonHTML(html, 'dismiss-first-run'), /Got it/);
  assert.doesNotMatch(html, /id="nav-settings"|Download receiver|Bonjour|Allow discovery/);
});

test('a receiver error is shown once, not as both a banner and a callout', () => {
  for (const firstRun of [true, false]) {
    state.settings.firstRun = firstRun;
    state.status = { ...snapshotFixture('stopped'), status: 'error', lastError: 'Port 7000 is in use' };
    state.error = 'Port 7000 is in use';
    assert.equal(renderHTML().match(/Port 7000 is in use/g).length, 1);
  }
});

test('the intro rename saves the name, and Got it finishes setup and hides the window', async () => {
  state.settings.firstRun = true;
  state.draft.firstRun = true;
  state.status = snapshotFixture('advertising');
  startRename(noop);
  assert.equal(state.focusTarget, 'field-deviceName');
  assert.match(renderHTML(), /<form class="name-card" id="rename-form">[\s\S]*id="field-deviceName"/);
  setDraftField('deviceName', 'Living room PC', noop);
  await finishRename(noop);
  assert.equal(state.renaming, false);
  assert.equal(state.settings.deviceName, 'Living room PC');
  assert.equal(state.settings.firstRun, true);
  assert.equal(hides, 0);
  await dismissFirstRun(noop);
  assert.equal(saves.at(-1).firstRun, false);
  assert.equal(saves.at(-1).deviceName, 'Living room PC');
  assert.equal(hides, 1);
  assert.equal(currentView(), 'panel');
});

test('Got it saves a pending rename first and keeps the intro open when saving fails', async () => {
  state.settings.firstRun = true;
  state.draft.firstRun = true;
  startRename(noop);
  setDraftField('deviceName', ' ', noop);
  await dismissFirstRun(noop);
  assert.match(state.fieldError, /Give this PC a name/);
  assert.equal(saves.length, 0);
  assert.equal(hides, 0);

  setDraftField('deviceName', 'Desk PC', noop);
  window.go.main.App.SaveSettings = async next => {
    saves.push(next);
    if (next.firstRun === false) throw new Error('Save failed');
    return { ...next };
  };
  await dismissFirstRun(noop);
  assert.equal(state.settings.deviceName, 'Desk PC');
  assert.equal(state.settings.firstRun, true);
  assert.equal(state.error, 'Save failed');
  assert.equal(state.saving, false);
  assert.equal(hides, 0);
  assert.equal(currentView(), 'intro');
});

test('the first connection dismisses the intro without hiding the window', async () => {
  state.settings.firstRun = true;
  state.draft.firstRun = true;
  state.status = snapshotFixture('advertising');
  receiveEngineEvent({ Snapshot: snapshotFixture('mirroring') }, noop);
  await settle();
  assert.equal(saves.at(-1).firstRun, false);
  assert.equal(state.settings.firstRun, false);
  assert.equal(hides, 0);
  assert.equal(currentView(), 'panel');
});

test('discovery name limits are checked before saving', async () => {
  state.draft.deviceName = '\u754c'.repeat(17);
  assert.equal(await saveDraft(noop), false);
  assert.match(state.fieldError, /shorter PC name/);
  state.draft.deviceName = 'a'.repeat(51);
  assert.equal(await saveDraft(noop), false);
  assert.equal(saves.length, 0);
});

test('an empty PC name produces a field error instead of quietly replacing the name', async () => {
  state.route = 'settings';
  state.draft.deviceName = ' ';
  assert.equal(await saveDraft(noop), false);
  assert.equal(saves.length, 0);
  assert.match(state.fieldError, /Give this PC a name/);
  const html = renderHTML();
  assert.match(html, /id="field-deviceName"[^>]*aria-invalid="true"/);
  assert.match(html, /<p id="name-error" class="field-error" >Give this PC a name/);
});

test('settings save as soon as a control changes', async () => {
  state.route = 'settings';
  const { change } = boundHandlers();
  change({ target: { dataset: { field: 'audioEnabled' }, type: 'checkbox', checked: false } });
  await settle();
  assert.equal(saves.at(-1).audioEnabled, false);
  change({ target: { dataset: { field: 'maxFps' }, type: 'select-one', value: '60' } });
  await settle();
  assert.equal(saves.at(-1).maxFps, 60);
  assert.equal(state.settings.maxFps, 60);
  assert.equal(hasDraftChanges(), false);
});

test('the PC name saves when committed, not on every keystroke', async () => {
  state.route = 'settings';
  const { input, change } = boundHandlers();
  input({ target: { id: 'field-deviceName', value: 'Office PC' } });
  assert.equal(saves.length, 0);
  change({ target: { dataset: { field: 'deviceName' } } });
  await settle();
  assert.equal(state.settings.deviceName, 'Office PC');
});

test('leaving Settings saves a pending PC-name edit', async () => {
  state.route = 'settings';
  setDraftField('deviceName', 'Saved PC', noop);
  await navigate('panel', noop);
  assert.equal(state.route, 'panel');
  assert.equal(state.settings.deviceName, 'Saved PC');
});

test('a failed save keeps Settings open with the edit and the error', async () => {
  state.route = 'settings';
  setDraftField('deviceName', 'Unsaved PC', noop);
  window.go.main.App.SaveSettings = async () => { throw new Error('Disk unavailable'); };
  await navigate('panel', noop);
  assert.equal(state.route, 'settings');
  assert.equal(state.draft.deviceName, 'Unsaved PC');
  assert.equal(state.error, 'Disk unavailable');
  assert.match(renderHTML(), /data-app-error[\s\S]*Disk unavailable/);
});

test('waiting for video offers recovery after twelve seconds without claiming mirroring', () => {
  state.status = snapshotFixture('connecting');
  state.statusSince = 1000;
  let renders = 0;
  tickConnection(() => { renders++; }, 1000 + CONNECTION_WAIT_MS - 1);
  assert.equal(state.connectionSlow, false);
  tickConnection(() => { renders++; }, 1000 + CONNECTION_WAIT_MS);
  tickConnection(() => { renders++; }, 1000 + CONNECTION_WAIT_MS + 5000);
  assert.equal(renders, 1);
  const html = renderHTML();
  assert.match(html, /The screen hasn't arrived/);
  assert.match(html, /data-receiver-label>Waiting for video</);
  assert.match(buttonHTML(html, 'start-mirroring'), /Try again/);
  assert.ok(buttonHTML(html, 'stop-mirroring'));
  assert.doesNotMatch(html, /data-elapsed|class="icon spin"/);
});

test('a new connection resets the old wait warning', () => {
  state.status = snapshotFixture('connecting');
  state.statusSince = 1000;
  state.connectionSlow = true;
  receiveEngineEvent({ Snapshot: { ...snapshotFixture('connecting'), deviceName: 'Another preview phone' } }, noop);
  assert.equal(state.connectionSlow, false);
  assert.ok(state.statusSince > 1000);
});

test('pausing cancels the slow-connection warning and resuming starts a fresh display wait', () => {
  state.status = snapshotFixture('connecting');
  state.statusSince = 1000;
  state.connectionSlow = true;
  receiveEngineEvent({ Snapshot: snapshotFixture('paused') }, noop);
  assert.equal(state.connectionSlow, false);
  let renders = 0;
  tickConnection(() => { renders++; }, state.statusSince + CONNECTION_WAIT_MS * 10);
  assert.equal(state.connectionSlow, false);
  assert.equal(renders, 0);

  state.statusSince = 1000;
  receiveEngineEvent({ Snapshot: { ...snapshotFixture('connecting'), videoReceived: true } }, noop);
  assert.ok(state.statusSince > 1000);
  tickConnection(() => { renders++; }, state.statusSince + CONNECTION_WAIT_MS - 1);
  assert.equal(state.connectionSlow, false);
  tickConnection(() => { renders++; }, state.statusSince + CONNECTION_WAIT_MS);
  assert.equal(state.connectionSlow, true);
  assert.equal(renders, 1);
  receiveEngineEvent({ Snapshot: snapshotFixture('mirroring') }, noop);
  assert.equal(state.connectionSlow, false);
  assert.match(renderHTML(), /data-elapsed/);
});

test('a paused initial snapshot never starts a slow-connection warning', async () => {
  window.go.main.App.GetStatus = async () => snapshotFixture('paused');
  await load(noop);
  let renders = 0;
  tickConnection(() => { renders++; }, state.statusSince + CONNECTION_WAIT_MS * 10);
  assert.equal(renders, 0);
  assert.equal(state.connectionSlow, false);
  assert.match(renderHTML(), /Unlock your iPhone to continue/);
});

test('received video is distinct from a displayed screen', () => {
  state.status = snapshotFixture('connecting');
  assert.match(renderHTML(), /Waiting for the screen\./);
  state.status = { ...snapshotFixture('connecting'), videoReceived: true };
  const html = renderHTML();
  assert.match(html, /Opening the screen\./);
  assert.doesNotMatch(html, /data-elapsed/);
  assert.equal(buttonHTML(html, 'show-mirrored-screen'), undefined);
});

test('the first encoded video starts a fresh display wait', () => {
  state.status = snapshotFixture('connecting');
  state.statusSince = 1000;
  state.connectionSlow = true;
  receiveEngineEvent({ Snapshot: { ...state.status, videoReceived: true } }, noop);
  assert.equal(state.connectionSlow, false);
  assert.ok(state.statusSince > 1000);
});

test('the elapsed display is present only for a receiver-reported mirroring session', () => {
  state.status = snapshotFixture('connecting');
  assert.doesNotMatch(renderHTML(), /data-elapsed/);
  state.status = snapshotFixture('mirroring');
  assert.match(renderHTML(), /data-elapsed/);
  assert.ok(buttonHTML(renderHTML(), 'show-mirrored-screen'));
});

test('receiver events update status without rebuilding Settings', () => {
  state.route = 'settings';
  state.draft.deviceName = 'An unsaved name';
  let options;
  receiveEngineEvent({ Snapshot: snapshotFixture('connecting') }, value => { options = value; });
  assert.equal(options.statusOnly, true);
  assert.equal(state.draft.deviceName, 'An unsaved name');
});

test('pause updates status indicators without disturbing edited settings', () => {
  state.route = 'settings';
  state.draft.deviceName = 'An unsaved name';
  let options;
  receiveEngineEvent({ Snapshot: { status: 'paused', backend: 'native' } }, value => { options = value; });
  assert.equal(options.statusOnly, true);
  assert.equal(state.draft.deviceName, 'An unsaved name');
  const elements = {
    '[data-receiver-label]': {},
    '.titlebar [data-receiver-status]': { dataset: {} },
  };
  refreshReceiverStatus({ querySelector: selector => elements[selector] });
  assert.equal(elements['[data-receiver-label]'].textContent, 'Paused');
  assert.equal(elements['.titlebar [data-receiver-status]'].dataset.receiverTone, 'neutral');
});

test('background settings updates preserve only edited fields', () => {
  state.draft.deviceName = 'My draft';
  receiveSettingsUpdate({ ...settingsFixture, theme: 'dark' }, noop);
  assert.equal(state.draft.deviceName, 'My draft');
  assert.equal(state.draft.theme, 'dark');
});

test('generating a new pairing code does not discard unrelated edits', async () => {
  state.settings.requirePin = true;
  state.settings.pinCode = '1234';
  state.draft = { ...state.settings, deviceName: 'Unsaved name', audioEnabled: false };
  window.go.main.App.RegeneratePinCode = async () => {
    const saved = { ...state.settings, pinCode: '5678' };
    receiveSettingsUpdate(saved, noop);
    return saved;
  };
  await regeneratePin(noop);
  assert.equal(state.draft.deviceName, 'Unsaved name');
  assert.equal(state.draft.audioEnabled, false);
  assert.equal(state.draft.pinCode, '5678');
  assert.equal(state.settings.deviceName, settingsFixture.deviceName);
});

test('all supported settings remain reachable without obsolete controls', () => {
  state.route = 'settings';
  const html = renderHTML();
  const removed = ['firstRun', 'pinCode', 'hardwareDecode', 'startMinimized', 'alwaysOnTop'];
  for (const field of Object.keys(settingsFixture).filter(key => !removed.includes(key))) {
    assert.match(html, new RegExp(`data-field="${field}"`), `missing ${field}`);
  }
  for (const field of removed) assert.doesNotMatch(html, new RegExp(`data-field="${field}"`));
  const advanced = html.slice(html.indexOf('data-disclosure="advanced"'), html.indexOf('data-disclosure="about"'));
  assert.match(advanced, /data-field="h265"/);
});

test('capture folder settings show defaults and save chosen paths immediately', async () => {
  state.route = 'settings';
  let html = renderHTML();
  assert.match(html, /Pictures\\MirrorMe/);
  assert.match(html, /Videos\\MirrorMe/);
  assert.equal(buttonHTML(html, 'reset-capture-folder'), undefined);
  window.go.main.App.ChooseScreenshotsFolder = async () => 'C:\\Captures\\Screenshots';
  await chooseCaptureFolder('screenshotsFolder', noop);
  assert.equal(saves.at(-1).screenshotsFolder, 'C:\\Captures\\Screenshots');
  assert.equal(state.settings.screenshotsFolder, 'C:\\Captures\\Screenshots');
  assert.equal(hasDraftChanges(), false);
  html = renderHTML();
  assert.match(html, /C:\\Captures\\Screenshots/);
  assert.match(buttonHTML(html, 'reset-capture-folder'), /data-field="screenshotsFolder"/);
  await resetCaptureFolder('screenshotsFolder', noop);
  assert.equal(state.settings.screenshotsFolder, '');
});

test('advanced controls start collapsed and remember an opened disclosure', () => {
  state.route = 'settings';
  const details = () => renderHTML().match(/<details[^>]*data-disclosure="advanced"[^>]*>/)[0];
  assert.doesNotMatch(details(), /\bopen\b/);
  const { toggle } = boundHandlers();
  toggle({ target: { dataset: { disclosure: 'advanced' }, open: true } });
  assert.match(details(), /\bopen\b/);
});

test('the pairing-code row appears as soon as codes are turned on', async () => {
  state.route = 'settings';
  window.go.main.App.SaveSettings = async next => ({ ...next, pinCode: next.requirePin ? '4821' : '' });
  setDraftField('requirePin', true, noop);
  let html = renderHTML();
  assert.match(html, /class="setting-row pin-row"/);
  assert.match(buttonHTML(html, 'regenerate-pin'), /\bdisabled\b/);
  await saveDraft(noop);
  html = renderHTML();
  assert.match(html, /<output class="pin-code" aria-label="Current pairing code">4821</);
  assert.doesNotMatch(buttonHTML(html, 'regenerate-pin'), /\bdisabled\b/);
  state.route = 'panel';
  state.status = snapshotFixture('advertising');
  assert.match(renderHTML(), /aria-label="Pairing code">4821</);
});

test('text fields, switches, and icon buttons have accessible names', () => {
  state.route = 'settings';
  let html = renderHTML();
  assert.match(html, /<label class="setting-label" for="field-deviceName">PC name<\/label>/);
  assert.match(html, /role="switch" id="field-requirePin" data-field="requirePin"\s+aria-labelledby="label-requirePin"/);
  assert.match(html, /aria-labelledby="label-verboseLogging" aria-describedby="hint-verboseLogging"/);
  assert.match(html, /id="window-back"[^>]*aria-label="Back"/);
  state.route = 'panel';
  html = renderHTML();
  assert.match(html, /id="window-hide"[^>]*aria-label="Close"/);
});

test('light, dark, and system theme selection use the same design-system attribute', () => {
  globalThis.document = { documentElement: { dataset: {} } };
  applyTheme('dark');
  assert.equal(document.documentElement.dataset.mode, 'dark');
  applyTheme('light');
  assert.equal(document.documentElement.dataset.mode, 'light');
  window.matchMedia = () => ({ matches: true });
  applyTheme('system');
  assert.equal(document.documentElement.dataset.mode, 'dark');
});

test('event delegation is registered once, even after repeated renders', () => {
  const registrations = [];
  const app = { addEventListener: (name, callback) => registrations.push([name, callback]) };
  bindEvents(app, noop);
  bindEvents(app, noop);
  assert.equal(registrations.filter(([name]) => name === 'click').length, 1);
});

test('Ctrl+, opens Settings and Escape backs out one step at a time', () => {
  const press = shortcuts();
  assert.equal(press({ key: ',', ctrlKey: true }), true);
  assert.equal(state.route, 'settings');
  assert.equal(press({ key: 'Escape' }), true);
  assert.equal(state.route, 'panel');
  assert.equal(hides, 0);
  press({ key: 'Escape' });
  assert.equal(hides, 1);
});

test('Escape hides the Cast tab without stopping sharing or changing tabs', () => {
  state.route = 'cast';
  state.cast = castSnapshotFixture('streaming');
  shortcuts()({ key: 'Escape' });
  assert.equal(hides, 1);
  assert.equal(state.route, 'cast');
  assert.equal(state.cast.status, 'streaming');
});

test('Escape cancels a rename without saving it or hiding the window', () => {
  state.settings.firstRun = true;
  state.draft.firstRun = true;
  startRename(noop);
  setDraftField('deviceName', 'Abandoned name', noop);
  shortcuts()({ key: 'Escape' });
  assert.equal(state.renaming, false);
  assert.equal(state.draft.deviceName, settingsFixture.deviceName);
  assert.equal(saves.length, 0);
  assert.equal(hides, 0);
});

test('theme previews also restore the native window to the Windows preference', () => {
  globalThis.document = { documentElement: { dataset: {} } };
  const calls = [];
  window.runtime.WindowSetDarkTheme = () => { calls.push('dark'); };
  window.runtime.WindowSetSystemDefaultTheme = () => { calls.push('system'); };
  applyTheme('dark', true);
  applyTheme('system', true);
  assert.deepEqual(calls, ['dark', 'system']);
});

test('external-link failures are surfaced rather than swallowed', async () => {
  window.go.main.App.OpenExternalURL = async () => { throw new Error('Browser unavailable'); };
  await openExternalURL('https://wails.io', noop);
  assert.equal(state.error, 'Browser unavailable');
  state.route = 'settings';
  assert.match(renderHTML(), /data-app-error[\s\S]*Browser unavailable/);
});

test('names, errors, and logging warnings are rendered as text, not markup', () => {
  state.settings.deviceName = '<preview> & "name"';
  state.status = snapshotFixture('advertising');
  let html = renderHTML();
  assert.match(html, /&lt;preview&gt; &amp; &quot;name&quot;/);
  state.status = { status: 'mirroring', deviceName: '<phone>' };
  assert.match(renderHTML(), /&lt;phone&gt;/);
  state.status = { status: 'error', lastError: '<failure>' };
  assert.match(renderHTML(), /&lt;failure&gt;/);
  state.route = 'settings';
  state.logWarning = '<diagnostic>';
  html = renderHTML();
  assert.match(html, /&lt;diagnostic&gt;/);
  assert.doesNotMatch(html, /<preview>|<diagnostic>|<phone>|<failure>/);
});

test('opt-in detailed logging lives in Advanced and is off by default', () => {
  state.route = 'settings';
  const html = renderHTML();
  const advanced = html.slice(html.indexOf('data-disclosure="advanced"'), html.indexOf('data-disclosure="about"'));
  assert.doesNotMatch(advanced.match(/<input[^>]+id="field-verboseLogging"[^>]*>/)[0], /\bchecked\b/);
  assert.ok(buttonHTML(advanced, 'open-logs-folder'));
  assert.doesNotMatch(html, /copy-logs-path|Copy details/);
});

test('logging warnings preserve edited Settings and do not change mirroring state', async () => {
  state.route = 'settings';
  state.status = { status: 'mirroring' };
  state.draft.deviceName = 'Typing a name';
  let options;
  receiveLogWarning('Disk unavailable', value => { options = value; });
  assert.deepEqual(options, { statusOnly: true });
  assert.equal(state.draft.deviceName, 'Typing a name');
  assert.equal(state.status.status, 'mirroring');
  assert.match(renderHTML(), /data-log-warning role="alert" class="field-error" >Disk unavailable/);
  await changeSetting('verboseLogging', true, noop);
  assert.equal(state.settings.verboseLogging, true);
  window.go.main.App.OpenLogsFolder = async () => { throw new Error('Folder unavailable'); };
  await openLogsFolder(noop);
  assert.equal(state.error, 'Folder unavailable');
});
