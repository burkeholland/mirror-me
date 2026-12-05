import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { settingsFixture, castSnapshotFixture } from './fixtures.mjs';

const vite = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)),
  configFile: false, logLevel: 'error', optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, watch: null, hmr: false },
});
const {
  state, load, receiveCastEvent, navigate, selectCastTarget, startDesktopCast, stopDesktopCast,
  submitCastPIN, discoverCastTargets, forgetCastTarget, receiveEngineEvent,
} = await vite.ssrLoadModule('/src/state.js');
const { renderApp, currentView } = await vite.ssrLoadModule('/src/render.js');
const noop = () => {};
const originalWindow = globalThis.window;
const calls = [];
after(async () => { globalThis.window = originalWindow; await vite.close(); });

beforeEach(() => {
  calls.length = 0;
  Object.assign(state, {
    settings: { ...settingsFixture }, draft: { ...settingsFixture },
    route: 'cast', status: { status: 'advertising' }, details: {}, renaming: false,
    scrollPositions: {}, focusTarget: '', toasts: [], error: '',
    cast: castSnapshotFixture('ready'), castSelected: '', castPin: '', castError: '', castAction: '',
  });
  globalThis.window = { go: { main: { App: {
    GetCastStatus: async () => ({ ...state.cast }),
    GetSettings: async () => ({ ...settingsFixture }),
    GetStatus: async () => ({ status: 'advertising' }),
    GetVersion: async () => 'test',
    GetSettingsFolder: async () => '',
    GetLogsFolder: async () => '',
    DiscoverCastTargets: async () => { calls.push(['discover']); },
    StartDesktopCast: async id => { calls.push(['start', id]); },
    StopDesktopCast: async () => { calls.push(['stop']); },
    SubmitCastPIN: async pin => { calls.push(['pin', pin]); },
    ForgetCastTarget: async id => { calls.push(['forget', id]); },
  } } } };
});

function html() {
  const app = { innerHTML: '', querySelector: () => null };
  renderApp(app);
  return app.innerHTML;
}
function button(action) {
  return html().match(new RegExp(`<button\\b[^>]*data-action="${action}"[^>]*>[\\s\\S]*?<\\/button>`))?.[0];
}

test('casting is a panel tab with the shared header and footer, even on first run', () => {
  state.settings.firstRun = true;
  assert.equal(currentView(), 'cast');
  assert.match(html(), /AirPlay targets/);
  assert.match(html(), /titlebar-title">MirrorMe/);
  assert.match(button('nav-panel'), /aria-pressed="false"[\s\S]*Mirror iPhone/);
  assert.match(button('nav-cast'), /aria-pressed="true"[\s\S]*Cast desktop/);
  assert.ok(button('nav-settings'));
  assert.ok(button('quit'));
  assert.doesNotMatch(html(), /caption-back/);
  assert.doesNotMatch(html(), /id="rename-form"|data-action="dismiss-first-run"/);
  assert.equal(state.status.status, 'advertising');
});

test('discovery and target selection do not capture; sharing is explicit', async () => {
  await discoverCastTargets(noop);
  assert.deepEqual(calls, [['discover']]);
  assert.match(button('cast-start'), /\bdisabled\b/);
  selectCastTarget(state.cast.targets[0].id, noop);
  assert.equal(calls.length, 1);
  assert.doesNotMatch(button('cast-start'), /\bdisabled\b/);
  assert.match(html(), /class="target is-selected"[^>]*data-target-id="AABBCCDDEEFF"[^>]*aria-pressed="true"/);
  assert.match(html(), /Your whole screen, notifications included, will show on the TV/);
  assert.match(button('cast-start'), /Share primary display/);
  assert.match(html(), /target-model">AppleTV11,1/);
  await startDesktopCast(noop);
  assert.deepEqual(calls.at(-1), ['start', 'AABBCCDDEEFF']);
});

test('discovery animates both loading indicators', () => {
  state.cast.status = 'discovering';
  state.cast.targets = [];
  assert.match(button('cast-discover'), /class="icon spin"[\s\S]*Searching/);
  assert.match(html(), /role="status"><svg class="icon spin"[\s\S]*?Looking for TVs/);
});

test('audio-only devices are not offered and cannot be selected', () => {
  selectCastTarget(state.cast.targets[1].id, noop);
  assert.equal(state.castSelected, '');
  assert.doesNotMatch(html(), /Kitchen speaker|112233445566/);
  assert.match(html(), /Living Room TV/);
});

test('PIN input is inline, validated, cleared, and never stored in settings', async () => {
  receiveCastEvent(castSnapshotFixture('pairing', 1), noop);
  assert.match(html(), /id="cast-pair-form"/);
  assert.match(html(), /id="cast-pin"/);
  state.castPin = '12x4';
  await submitCastPIN(noop);
  assert.equal(calls.length, 0);
  assert.match(state.castError, /four-digit/);
  state.castPin = '1234';
  await submitCastPIN(noop);
  assert.deepEqual(calls, [['pin', '1234']]);
  assert.equal(state.castPin, '');
  assert.equal(state.settings.pinCode, '');
});

test('old status snapshots cannot undo newer casting events', () => {
  receiveCastEvent(castSnapshotFixture('streaming', 10), noop);
  receiveCastEvent(castSnapshotFixture('connecting', 9), noop);
  assert.equal(state.cast.status, 'streaming');
});

test('Stop stays available during connect and PIN calls', async () => {
  receiveCastEvent(castSnapshotFixture('connecting', 1), noop);
  let finish;
  window.go.main.App.StartDesktopCast = () => new Promise(resolve => { finish = resolve; });
  const pending = startDesktopCast(noop);
  assert.doesNotMatch(button('cast-stop'), /\bdisabled\b/);
  await stopDesktopCast(noop);
  finish();
  await pending;
  assert.deepEqual(calls, [['stop']]);
  assert.equal(state.castAction, '');
});

test('streaming is announced across routes without rebuilding settings', () => {
  state.route = 'settings';
  state.draft.deviceName = 'Unsaved PC name';
  const renders = [];
  receiveCastEvent(castSnapshotFixture('streaming', 1), options => renders.push(options));
  assert.deepEqual(renders, [{ castOnly: true }]);
  assert.equal(state.draft.deviceName, 'Unsaved PC name');
  state.route = 'cast';
  assert.match(html(), /data-cast-status[\s\S]*Sharing/);
  assert.match(html(), /Sharing your screen to/);
  assert.match(html(), /AppleTV11,1 &middot; 30 fps &middot; No audio/);
  assert.match(button('cast-stop'), /Stop sharing/);
  state.route = 'panel';
  assert.match(html(), /Casting to Living Room TV/);
  assert.doesNotMatch(button('cast-stop'), /\bdisabled\b/);
});

test('receiver events leave casting state and PIN untouched', () => {
  receiveCastEvent(castSnapshotFixture('pairing', 1), noop);
  state.castPin = '123';
  const renders = [];
  receiveEngineEvent({ Snapshot: { status: 'mirroring' } }, options => renders.push(options));
  assert.equal(state.castPin, '123');
  assert.equal(state.cast.status, 'pairing');
  assert.deepEqual(renders, [{ statusOnly: true }]);
});

test('network names and sender errors are escaped', () => {
  state.cast.targets[0].name = '<img src=x onerror=alert(1)>';
  state.cast.lastError = '<script>bad()</script>';
  const result = html();
  assert.doesNotMatch(result, /<img|<script/);
  assert.match(result, /&lt;img/);
  assert.match(result, /&lt;script/);
});

test('Mac AirPlay access errors show actionable receiver settings', () => {
  state.cast.lastError = 'Burke’s MacBook Pro is not accepting AirPlay connections from this PC. On the Mac, open System Settings > General > AirDrop & Handoff > AirPlay Receiver. Set Allow AirPlay for to Anyone on the Same Network, turn off Require Password, then turn AirPlay Receiver off and back on.';
  const result = html();
  assert.match(result, /Anyone on the Same Network/);
  assert.match(result, /turn off Require Password/);
  assert.match(result, /turn AirPlay Receiver off and back on/);
  assert.doesNotMatch(result, /POST \/pair-pin-start|403 Forbidden/);
});

test('discovery failure does not masquerade as success and can be retried', async () => {
  window.go.main.App.DiscoverCastTargets = async () => { throw new Error('Multicast unavailable'); };
  await discoverCastTargets(noop);
  assert.match(state.castError, /Multicast unavailable/);
  assert.equal(state.castAction, '');
  assert.doesNotMatch(button('cast-discover'), /\bdisabled\b/);
});

test('navigation never starts or stops desktop capture', () => {
  state.cast = castSnapshotFixture('streaming');
  navigate('panel', noop);
  navigate('cast', noop);
  assert.deepEqual(calls, []);
  assert.equal(state.cast.status, 'streaming');
});

test('opening during a cast selects the Cast tab without starting capture', async () => {
  for (const status of ['connecting', 'pairing', 'streaming', 'stopping']) {
    state.route = 'panel';
    state.cast = castSnapshotFixture(status, state.cast.revision + 1);
    await load(noop);
    assert.equal(state.route, 'cast', status);
    assert.deepEqual(calls, []);
  }
});

test('Mirror iPhone remains selectable during sharing without stopping it', async () => {
  state.cast = castSnapshotFixture('streaming', 1);
  await navigate('panel', noop);
  assert.equal(currentView(), 'panel');
  assert.match(button('nav-panel'), /aria-pressed="true"/);
  assert.equal(state.cast.status, 'streaming');
  assert.deepEqual(calls, []);
});

test('forgetting pairing calls only the selected target identity', async () => {
  selectCastTarget('AABBCCDDEEFF', noop);
  await forgetCastTarget(noop);
  assert.deepEqual(calls, [['forget', 'AABBCCDDEEFF']]);
});

test('missing helper has an honest unavailable state and no enabled Start', () => {
  state.cast.available = false;
  state.cast.targets = [];
  assert.match(html(), /Casting isn't available in this build/);
  assert.equal(button('cast-start'), undefined);
  assert.equal(button('cast-discover'), undefined);
});

test('a stop failure stays visible with a retry action on other pages', async () => {
  state.route = 'settings';
  state.cast = castSnapshotFixture('streaming', 1);
  window.go.main.App.StopDesktopCast = async () => { throw new Error('Capture has not exited. Quit MirrorMe.'); };
  await stopDesktopCast(noop);
  state.route = 'panel';
  assert.match(button('cast-stop'), /id="cast-banner-stop"/);
  assert.doesNotMatch(button('cast-stop'), /\bdisabled\b/);
  state.route = 'cast';
  assert.match(html(), /role="alert"[\s\S]*Capture has not exited\. Quit MirrorMe/);
  assert.doesNotMatch(button('cast-stop'), /\bdisabled\b/);
});

test('disconnect refresh preserves the selected TV without a warning or automatic capture', async () => {
  selectCastTarget('AABBCCDDEEFF', noop);
  receiveCastEvent(castSnapshotFixture('streaming', 1), noop);
  window.go.main.App.StopDesktopCast = async () => {
    calls.push(['stop']);
    receiveCastEvent(castSnapshotFixture('stopped', 2), noop);
    receiveCastEvent({ ...castSnapshotFixture('discovering', 3), targets: [] }, noop);
  };
  await stopDesktopCast(noop);
  assert.equal(state.cast.status, 'discovering');
  assert.equal(state.castSelected, 'AABBCCDDEEFF');
  assert.match(button('cast-start'), /\bdisabled\b/);
  assert.doesNotMatch(html(), /notice-error/);
  receiveCastEvent(castSnapshotFixture('ready', 4), noop);
  assert.equal(state.castSelected, 'AABBCCDDEEFF');
  assert.doesNotMatch(button('cast-start'), /\bdisabled\b/);
  assert.deepEqual(calls, [['stop']], 'backend owns refresh, never starts capture');
});

test('refreshed results clear a missing selection and retain discovery errors', () => {
  selectCastTarget('AABBCCDDEEFF', noop);
  state.castError = 'Old warning';
  receiveCastEvent({ ...castSnapshotFixture('discovering', 1), targets: [] }, noop);
  assert.equal(state.castError, '');
  receiveCastEvent({ ...castSnapshotFixture('ready', 2), targets: [] }, noop);
  assert.equal(state.castSelected, '');
  assert.match(button('cast-start'), /\bdisabled\b/);
  receiveCastEvent({ ...castSnapshotFixture('error', 3), targets: [], lastError: 'Multicast unavailable' }, noop);
  assert.match(html(), /Multicast unavailable/);
});
