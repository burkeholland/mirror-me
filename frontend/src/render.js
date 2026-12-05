import { state } from './state.js';
import { escHtml, escAttr, statusMeta, formatElapsedSince, resolutionLabel, MAX_PC_NAME_BYTES } from './format.js';
import { icon } from './icons.js';
import brandMark from './assets/mark.svg?raw';

const RESOLUTIONS = ['auto', '1280x720', '1920x1080', '3840x2160'];
const FPS = [[0, 'Automatic'], [30, '30 fps'], [60, '60 fps'], [120, '120 fps']];
const IDLE = [[0, 'Never'], [15, '15 seconds'], [30, '30 seconds'], [60, '1 minute'], [300, '5 minutes']];
const THEMES = [['system', 'Follow Windows'], ['light', 'Light'], ['dark', 'Dark']];
const CAST_ACTIVE = ['connecting', 'pairing', 'streaming', 'stopping'];
let suspendedFocus = null;

function button(action, label, options = {}) {
  const kind = options.primary ? 'primary' : options.quiet ? 'ghost' : 'secondary';
  return `<button type="button" class="btn btn-${kind}${options.small ? ' btn-sm' : ''}${options.wide ? ' btn-wide' : ''}"
    id="${options.id || `action-${action}`}" data-action="${action}" ${options.disabled ? 'disabled' : ''}
    ${options.attrs || ''}>${options.icon ? icon(options.icon, options.spin ? 'spin' : '') : ''}<span>${label}</span></button>`;
}

function errorNotice() {
  // The panel and intro already explain receiver errors; don't say it twice.
  const repeated = state.status.status === 'error' && state.error === state.status.lastError;
  return state.error && !repeated ? `<div class="notice notice-error" data-app-error role="alert">${icon('alert')}
    <p>${escHtml(state.error)}</p></div>` : '';
}

function disclosure(key, title, content) {
  return `<details class="disclosure" data-disclosure="${key}" ${state.details[key] ? 'open' : ''}>
    <summary id="disclosure-${key}"><span>${title}</span>${icon('chevron')}</summary>
    <div class="disclosure-content">${content}</div></details>`;
}

export function renderApp(app) {
  const document = app.ownerDocument;
  const active = document?.activeElement;
  const activeId = app.contains?.(active) ? active.id : '';
  const selection = activeId && typeof active.selectionStart === 'number'
    ? [active.selectionStart, active.selectionEnd, active.selectionDirection] : null;
  const focus = state.focusTarget ? { id: state.focusTarget, selection: null }
    : activeId ? { id: activeId, selection } : suspendedFocus;
  suspendedFocus = null;
  const oldShell = app.querySelector('.shell');
  if (oldShell) state.scrollPositions[oldShell.dataset.pageKey] = oldShell.scrollTop;
  const view = currentView();

  app.innerHTML = `<div class="app-window" data-view="${view}">
    ${renderTitlebar(view)}
    ${['panel', 'cast', 'intro'].includes(view) ? renderModeToggle(view) : ''}
    <main class="shell" id="main-content" data-page-key="${view}">${renderPage(view)}</main>
    ${view === 'panel' || view === 'cast' ? renderPanelFooter() : ''}
  </div><div class="toast-stack" id="toast-stack" aria-live="polite" aria-relevant="additions"></div>`;

  const shell = app.querySelector('.shell');
  if (shell) shell.scrollTop = state.scrollPositions[view] || 0;
  refreshToasts(app);
  const target = document?.getElementById(focus?.id);
  if (target?.matches(':disabled')) {
    suspendedFocus = focus;
  } else if (target?.getClientRects().length) {
    target.focus({ preventScroll: true });
    if (target.id === focus?.id && focus.selection) target.setSelectionRange(...focus.selection);
  }
  state.focusTarget = '';
}

// The window is one small surface near the clock. Its view is the route, except
// that the first-run intro replaces the panel until the user dismisses it.
export function currentView() {
  if (!state.settings) return 'loading';
  if (state.route === 'cast' || state.route === 'settings') return state.route;
  return state.settings.firstRun && !['connecting', 'mirroring', 'paused'].includes(state.status.status) ? 'intro' : 'panel';
}

function renderTitlebar(view) {
  const back = view === 'settings';
  const title = back ? 'Settings' : 'MirrorMe';
  const meta = statusMeta(state.status.status);
  const casting = view === 'cast';
  const castLabel = !state.cast.available || state.castError || state.cast.lastError ? 'Problem'
    : ({ discovering: 'Searching', connecting: 'Connecting', pairing: 'Code needed', streaming: 'Sharing', stopping: 'Stopping', error: 'Problem' }[state.cast.status] || 'Ready');
  const castTone = castLabel === 'Problem' ? 'danger' : CAST_ACTIVE.includes(state.cast.status) ? 'info' : 'success';
  return `<header class="titlebar">
    ${back ? `<button class="caption-button caption-back" id="window-back" data-action="nav-panel" aria-label="Back" title="Back">${icon('arrow-left')}</button>`
      : `<div class="brand-mark" aria-hidden="true">${brandMark}</div>`}
    <span class="titlebar-title">${title}</span>
    ${view === 'panel' || casting ? `<span class="status-pill" role="status" ${casting ? 'data-cast-status' : 'data-receiver-status'} data-receiver-tone="${casting ? castTone : meta.tone}">
      <span class="status-dot" aria-hidden="true"></span><span ${casting ? '' : 'data-receiver-label'}>${casting ? castLabel : receiverLabel()}</span></span>` : ''}
    <button class="caption-button caption-close" id="window-hide" data-waction="hide" aria-label="Close" title="Close (MirrorMe keeps running by the clock)">${icon('close')}</button>
  </header>`;
}

function renderModeToggle(view) {
  return `<nav class="mode-toggle" aria-label="Screen sharing mode">
    <button type="button" id="nav-panel" data-action="nav-panel" aria-pressed="${view !== 'cast'}">Mirror iPhone</button>
    <button type="button" id="nav-cast" data-action="nav-cast" aria-pressed="${view === 'cast'}">Cast desktop</button>
  </nav>`;
}

function renderPage(view) {
  if (view === 'loading') return renderLoading();
  if (view === 'cast') return renderCast();
  if (view === 'settings') return renderSettings();
  if (view === 'intro') return renderIntro();
  return renderPanel();
}

function renderLoading() {
  return `<div class="page empty-screen">${icon(state.loading ? 'loader' : 'alert', state.loading ? 'spin' : '')}
    <h1>${state.loading ? 'Opening MirrorMe' : "MirrorMe couldn't open"}</h1>
    ${state.error ? `<p role="alert">${escHtml(state.error)}</p>` : ''}
    ${state.loading ? '' : button('reload', 'Try again', { primary: true })}</div>`;
}

function receiverLabel() {
  if (state.status.status === 'connecting' && state.connectionSlow) return 'Waiting for video';
  return statusMeta(state.status.status).label;
}

function pinLine() {
  if (!state.settings.requirePin || !state.settings.pinCode) return '';
  return `<p class="pin-line">Code <output class="pin-code" aria-label="Pairing code">${escHtml(state.settings.pinCode)}</output></p>`;
}

function renderPanel() {
  const snap = state.status;
  const device = escHtml(snap.deviceName || 'Your iPhone');
  const blocked = state.busy || state.saving;
  const cancel = button('stop-mirroring', 'Cancel', { disabled: state.busyAction === 'stop' });
  const slow = snap.status === 'connecting' && state.connectionSlow;
  let body;
  let actions = '';
  switch (snap.status) {
    case 'advertising':
      body = `<p class="kicker">On your iPhone, pick</p>
        <h1 id="page-title" class="pc-name" tabindex="-1" title="${escAttr(state.settings.deviceName)}">${escHtml(state.settings.deviceName)}</h1>
        <p class="hint">Control Center ${icon('chevron', 'crumb')} Screen Mirroring</p>${pinLine()}`;
      break;
    case 'starting':
      body = `<p class="kicker">${icon('loader', 'spin')}Getting ready</p>
        <h1 id="page-title" class="pc-name" tabindex="-1">${escHtml(state.settings.deviceName)}</h1>`;
      actions = cancel;
      break;
    case 'connecting':
      body = `<p class="kicker">${slow ? '' : icon('loader', 'spin')}Connecting</p>
        <h1 id="page-title" tabindex="-1">${device}</h1>
        <p class="hint">${slow ? "The screen hasn't arrived. On your iPhone, stop Screen Mirroring, then pick this PC again."
          : snap.videoReceived ? 'Opening the screen.' : 'Waiting for the screen.'}</p>`;
      actions = slow ? `${button('start-mirroring', 'Try again', { primary: true, disabled: blocked })}${cancel}` : cancel;
      break;
    case 'mirroring':
      body = `<h1 id="page-title" tabindex="-1">${device}</h1>
        <p class="hint">Connected for <span data-elapsed>${escHtml(formatElapsedSince(snap.connectedAt))}</span></p>`;
      actions = `${button('show-mirrored-screen', 'Show screen', { primary: true, icon: 'expand' })}
        ${button('stop-mirroring', 'Stop', { disabled: blocked })}`;
      break;
    case 'paused':
      body = `<h1 id="page-title" tabindex="-1">${device}</h1>
        <p class="hint">Paused. Unlock your iPhone to continue.</p>`;
      actions = button('stop-mirroring', 'Stop', { disabled: state.busyAction === 'stop' });
      break;
    case 'error':
      body = `<div class="callout" role="alert">${icon('alert')}<div>
          <h1 id="page-title" tabindex="-1">Your iPhone can't connect</h1>
          <p>${escHtml(snap.lastError || 'MirrorMe stopped receiving.')}</p>
          <p>Check that your iPhone and this PC are on the same Wi-Fi.</p></div></div>`;
      actions = button('start-mirroring', 'Try again', { primary: true, icon: 'refresh', disabled: blocked });
      break;
    default:
      body = `<h1 id="page-title" tabindex="-1">Not receiving</h1>
        <p class="hint">Your iPhone can't see this PC right now.</p>`;
      actions = button('start-mirroring', 'Start receiving', { primary: true, icon: 'play', disabled: blocked });
  }
  return `<div class="page panel-page">${errorNotice()}
    <section class="panel-body" data-status="${snap.status}">${body}</section>
    ${actions ? `<div class="panel-actions">${actions}</div>` : ''}
    <div id="cast-banner">${castBanner()}</div></div>`;
}

function renderPanelFooter() {
  return `<footer class="panel-footer">
    ${button('nav-settings', 'Settings', { quiet: true, small: true, icon: 'settings', id: 'nav-settings' })}
    ${button('quit', 'Quit', { quiet: true, small: true, icon: 'power' })}</footer>`;
}

function castBanner() {
  const cast = state.cast;
  if (!CAST_ACTIVE.includes(cast.status)) return '';
  const label = cast.status === 'streaming' ? 'Casting to' : cast.status === 'pairing' ? 'Code needed for' : cast.status === 'stopping' ? 'Stopping' : 'Connecting to';
  return `<div class="cast-banner" role="status">${icon('tv')}
    <button type="button" class="cast-banner-name" id="cast-banner-view" data-action="nav-cast">${label} ${escHtml(cast.target?.name || 'TV')}</button>
    ${button('cast-stop', 'Stop', { id: 'cast-banner-stop', small: true, disabled: state.castAction === 'stop' || cast.status === 'stopping' })}</div>`;
}

export function refreshCastBanner(app) {
  const banner = app.querySelector('#cast-banner');
  if (banner) banner.innerHTML = castBanner();
}

function nameCard() {
  const name = state.draft?.deviceName ?? state.settings.deviceName;
  return state.renaming ? `<form class="name-card" id="rename-form">
      <label for="field-deviceName" class="kicker">Name this PC</label>
      <div class="name-edit"><input class="input" id="field-deviceName" value="${escAttr(name)}" maxlength="${MAX_PC_NAME_BYTES}"
        autocomplete="off" spellcheck="false" required aria-describedby="name-error" aria-invalid="${Boolean(state.fieldError)}">
        <button type="submit" class="btn btn-primary btn-sm" id="rename-save" ${state.saving ? 'disabled' : ''}>Save</button></div>
      <p class="field-error" id="name-error" ${state.fieldError ? '' : 'hidden'}>${escHtml(state.fieldError)}</p></form>`
    : `<div class="name-card"><div><p class="kicker">On your iPhone, choose</p>
      <strong class="pc-name" title="${escAttr(state.settings.deviceName)}">${escHtml(state.settings.deviceName)}</strong></div>
      ${button('rename', '<span class="sr-only">Rename this PC</span>', { quiet: true, small: true, icon: 'pencil', attrs: 'title="Rename this PC"' })}</div>`;
}

function renderIntro() {
  const status = state.status.status;
  const ready = status === 'advertising';
  return `<div class="page intro-page">${errorNotice()}
    <h1 id="page-title" tabindex="-1">MirrorMe lives in your taskbar</h1>
    <p class="lead">${ready ? "It's ready now. Click its icon by the clock any time." : 'Click its icon by the clock any time.'}</p>
    ${nameCard()}
    <ol class="steps">
      <li><span class="step-number" aria-hidden="true">1</span>Open Control Center on your iPhone</li>
      <li><span class="step-number" aria-hidden="true">2</span>Tap Screen Mirroring</li>
      <li><span class="step-number" aria-hidden="true">3</span>Choose ${escHtml(state.settings.deviceName)}</li>
    </ol>${pinLine()}
    ${status === 'starting' ? `<p class="hint">${icon('loader', 'spin')}Getting ready</p>` : ''}
    ${status === 'stopped' || status === 'error' ? `<div class="callout">${icon(status === 'error' ? 'alert' : 'info')}<div>
      <p>${status === 'error' ? escHtml(state.status.lastError || "MirrorMe couldn't start receiving.") : 'MirrorMe is not receiving yet.'}</p></div>
      ${button('start-mirroring', status === 'error' ? 'Try again' : 'Start receiving', { small: true, disabled: state.busy })}</div>` : ''}
    <div class="intro-footer">${button('dismiss-first-run', state.saving && !state.renaming ? 'Saving...' : 'Got it', { primary: true, wide: true, disabled: state.saving })}</div>
  </div>`;
}

function renderCast() {
  const cast = state.cast;
  const scanning = cast.status === 'discovering' || state.castAction === 'discover';
  const blocked = scanning || Boolean(state.castAction);
  const targets = cast.targets.filter(target => target.canMirror);
  const selected = targets.find(target => target.id === state.castSelected);
  const error = state.castError || cast.lastError;
  const errorBlock = error ? `<div class="notice notice-error" role="alert">${icon('alert')}<p>${escHtml(error)}</p></div>` : '';
  if (!cast.available) return `<div class="page cast-page"><h1 id="page-title" tabindex="-1" class="sr-only">Cast this PC</h1>
    <p class="lead">Casting isn't available in this build.</p></div>`;
  if (CAST_ACTIVE.includes(cast.status)) {
    const name = escHtml(cast.target?.name || 'your TV');
    const pairing = cast.status === 'pairing';
    return `<div class="page cast-page">${errorBlock}<section class="cast-sharing">
      <p class="kicker">${cast.status === 'streaming' ? 'Sharing your screen to' : pairing ? 'Code needed for' : cast.status === 'stopping' ? 'Stopping sharing to' : 'Connecting to'}</p>
      <h1 id="page-title" tabindex="-1" class="cast-target-name">${name}</h1>
      <p class="hint">${cast.status === 'streaming' ? `${escHtml(cast.target?.model || 'AirPlay display')} &middot; 30 fps &middot; No audio`
        : pairing ? 'Enter the code shown on your TV.' : cast.status === 'stopping' ? 'Stopping.' : 'Allow it on your TV if asked.'}</p>
      ${pairing ? `<form id="cast-pair-form" class="pair-form"><label for="cast-pin" class="sr-only">Code shown on your TV</label>
        <input class="input" id="cast-pin" type="text" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" placeholder="0000"
          autocomplete="off" spellcheck="false" value="${escAttr(state.castPin)}" required ${state.castAction ? 'disabled' : ''}>
        <button class="btn btn-primary" type="submit" id="cast-pair-submit" ${state.castAction ? 'disabled' : ''}>Pair</button></form>` : ''}
      <div class="cast-stop">${button('cast-stop', cast.status === 'streaming' ? 'Stop sharing' : 'Cancel', { icon: 'square', disabled: state.castAction === 'stop' || cast.status === 'stopping' })}</div>
      </section>
    </div>`;
  }
  const list = scanning && !targets.length ? `<p class="hint" role="status">${icon('loader', 'spin')}Looking for TVs</p>`
    : targets.length ? `<div class="target-list" role="list">${targets.map((target, index) => `<button type="button" role="listitem"
        class="target${target.id === state.castSelected ? ' is-selected' : ''}" id="cast-target-${index}" data-action="cast-select"
        data-target-id="${escAttr(target.id)}" aria-pressed="${target.id === state.castSelected}" ${blocked ? 'disabled' : ''}>
        ${icon('tv')}<span class="target-name"><span>${escHtml(target.name)}</span><span class="target-model">${escHtml(target.model || 'AirPlay display')}</span></span>
        ${target.id === state.castSelected ? icon('check', 'target-check') : ''}</button>`).join('')}</div>`
    : `<p class="hint" role="status">No TVs found. Turn on your Apple TV and make sure it's on the same Wi-Fi.</p>`;
  return `<div class="page cast-page">${errorBlock}
    <div class="cast-heading"><h1 id="page-title" tabindex="-1">AirPlay targets</h1>
      ${button('cast-discover', scanning ? 'Searching' : 'Refresh', { quiet: true, small: true, icon: scanning ? 'loader' : 'refresh', spin: scanning, disabled: blocked })}</div>
    ${list}
    ${selected && error ? `<div class="cast-tools">${button('cast-forget', 'Forget pairing', { quiet: true, small: true, disabled: blocked })}</div>` : ''}
    <div class="page-end">${button('cast-start', 'Share primary display', { primary: true, wide: true, icon: 'monitor', disabled: !selected || blocked })}
      <p class="cast-privacy">${icon('shield')}<span>Your whole screen, notifications included, will show on the TV.</span></p></div>
  </div>`;
}

function toggleRow(field, label, checked, hint = '') {
  return `<label class="setting-row" for="field-${field}"><span class="setting-copy"><span class="setting-label" id="label-${field}">${label}</span>
    ${hint ? `<span class="setting-hint" id="hint-${field}">${hint}</span>` : ''}</span>
    <span class="switch"><input type="checkbox" role="switch" id="field-${field}" data-field="${field}"
      aria-labelledby="label-${field}" ${hint ? `aria-describedby="hint-${field}"` : ''} ${checked ? 'checked' : ''}><span class="switch-track" aria-hidden="true"></span></span></label>`;
}

function selectRow(field, label, options, value) {
  return `<div class="setting-row"><label class="setting-label" for="field-${field}">${label}</label>
    <select class="input select" id="field-${field}" data-field="${field}">
      ${options.map(([key, text]) => `<option value="${escAttr(key)}" ${String(value) === String(key) ? 'selected' : ''}>${escHtml(text)}</option>`).join('')}
    </select></div>`;
}

function folderRow(field, label, value, defaultLabel) {
  return `<div class="setting-row folder-row"><span class="setting-copy"><span class="setting-label">${label}</span>
    <span class="setting-hint settings-path">${escHtml(value || defaultLabel)}</span></span>
    <span class="button-row">${button('choose-capture-folder', 'Change', { small: true, attrs: `data-field="${field}"`, id: `choose-${field}` })}
      ${value ? button('reset-capture-folder', 'Reset', { quiet: true, small: true, attrs: `data-field="${field}"`, id: `reset-${field}` }) : ''}</span></div>`;
}

function renderSettings() {
  const settings = state.draft;
  const hasPin = state.settings.requirePin && state.settings.pinCode;
  return `<div class="page settings-page">
    <h1 id="page-title" tabindex="-1" class="sr-only">Settings</h1>${errorNotice()}
    <div class="settings-list">
      <div class="setting-row name-row"><label class="setting-label" for="field-deviceName">PC name</label>
        <input class="input" type="text" id="field-deviceName" data-field="deviceName" value="${escAttr(settings.deviceName)}"
          maxlength="${MAX_PC_NAME_BYTES}" spellcheck="false" autocomplete="off" aria-describedby="name-error" aria-invalid="${Boolean(state.fieldError)}">
        <p id="name-error" class="field-error" ${state.fieldError ? '' : 'hidden'}>${escHtml(state.fieldError)}</p></div>
      ${toggleRow('audioEnabled', 'Play iPhone sound', settings.audioEnabled)}
      ${toggleRow('launchAtStartup', 'Start with Windows', settings.launchAtStartup)}
      ${toggleRow('requirePin', 'Ask for a code', settings.requirePin)}
      ${settings.requirePin ? `<div class="setting-row pin-row"><span class="setting-copy"><span class="setting-label">Code</span>
        <span class="setting-hint">Enter it on your iPhone when asked.</span></span>
        ${hasPin ? `<output class="pin-code" aria-label="Current pairing code">${escHtml(state.settings.pinCode)}</output>` : ''}
        ${button('regenerate-pin', '<span class="sr-only">New code</span>', { quiet: true, small: true, icon: 'refresh', disabled: state.saving || !hasPin, attrs: 'title="New code"' })}</div>` : ''}
    </div>
    ${disclosure('advanced', 'Advanced', `<div class="settings-list">
      ${selectRow('resolution', 'Quality', RESOLUTIONS.map(value => [value, resolutionLabel(value)]), settings.resolution)}
      ${selectRow('maxFps', 'Frame rate', FPS, settings.maxFps)}
      ${toggleRow('h265', 'Allow HEVC video', settings.h265)}
      ${toggleRow('autoStartMirroring', 'Receive when MirrorMe opens', settings.autoStartMirroring)}
      ${toggleRow('preferNewestConnection', 'Let another iPhone take over', settings.preferNewestConnection)}
      ${selectRow('idleTimeoutSeconds', 'Disconnect when idle', IDLE, settings.idleTimeoutSeconds)}
      ${selectRow('theme', 'Theme', THEMES, settings.theme)}
      ${folderRow('screenshotsFolder', 'Screenshots', settings.screenshotsFolder, 'Pictures\\MirrorMe')}
      ${folderRow('videosFolder', 'Recordings', settings.videosFolder, 'Videos\\MirrorMe')}
      ${toggleRow('verboseLogging', 'Detailed logs', settings.verboseLogging, 'For troubleshooting. No screen content is saved.')}
      <p data-log-warning role="alert" class="field-error" ${state.logWarning ? '' : 'hidden'}>${escHtml(state.logWarning)}</p>
      <div class="setting-row">${button('open-logs-folder', 'Open logs folder', { quiet: true, small: true })}</div>
    </div>`)}
    ${disclosure('about', 'About', renderAbout())}
  </div>`;
}

function renderAbout() {
  const credits = [
    ['AirPlay protocol', 'https://github.com/leapbtw/libuxplay'], ['FFmpeg', 'https://ffmpeg.org'],
    ['OpenSSL', 'https://openssl.org'], ['libplist', 'https://github.com/libimobiledevice/libplist'],
    ['Wails', 'https://wails.io'], ['Postrboard', 'https://github.com/burkeholland/postrboard-design'], ['Lucide', 'https://lucide.dev'],
  ];
  const version = /^\d+\.\d+\.\d+$/.test(state.version || '') ? state.version : null;
  const sourceUrl = version
    ? `https://github.com/burkeholland/mirror-me/releases/tag/v${version}-preview.1`
    : 'https://github.com/burkeholland/mirror-me';
  const link = (id, url, label) => `<a href="${url}" id="${id}" data-action="open-link" data-url="${url}">${label}${icon('arrow-up-right')}</a>`;
  return `<div class="about"><div class="about-head"><div class="about-mark" aria-hidden="true">${brandMark}</div>
      <div><strong>MirrorMe</strong><span class="setting-hint">Version ${escHtml(state.version || 'Development')}</span></div></div>
    <p>Copyright &copy; 2026 Burke Holland. Provided as is, without warranty of any kind. The combined app is distributed under GNU GPL version 3 or later; redistribution and modification are allowed under that license.</p>
    <p>MirrorMe is not affiliated with or endorsed by Apple Inc.</p>
    <div class="credit-links">${link('about-license', 'https://www.gnu.org/licenses/gpl-3.0.txt', 'GPLv3 license')}
      ${link('about-source', sourceUrl, `Source for ${escHtml(version || 'this version')}`)}</div>
    <p class="setting-hint">Built with</p>
    <div class="credit-links">${credits.map(([label, url]) => link(`credit-${label.toLowerCase().replaceAll(' ', '-')}`, url, label)).join('')}</div></div>`;
}

export function refreshToasts(app) {
  const stack = app.querySelector('#toast-stack');
  if (stack) stack.innerHTML = state.toasts.map(toast => `<div class="toast" data-tone="${toast.tone}">
    ${icon(toast.tone === 'success' ? 'check' : toast.tone === 'danger' ? 'alert' : 'info')}
    <span>${escHtml(toast.message)}</span><button type="button" class="toast-close" data-action="dismiss-toast"
      id="toast-close-${toast.id}" data-toast-id="${toast.id}" aria-label="Dismiss notification">${icon('close')}</button></div>`).join('');
}

export function refreshFieldError(app) {
  const error = app.querySelector('#name-error');
  if (error) { error.textContent = state.fieldError; error.hidden = !state.fieldError; }
  app.querySelector('#field-deviceName')?.setAttribute('aria-invalid', String(Boolean(state.fieldError)));
  if (!state.error) app.querySelector('[data-app-error]')?.remove();
}

export function refreshReceiverStatus(app) {
  const label = app.querySelector('[data-receiver-label]');
  if (label) label.textContent = receiverLabel();
  const pill = app.querySelector('.titlebar [data-receiver-status]');
  if (pill) pill.dataset.receiverTone = statusMeta(state.status.status).tone;
  const warning = app.querySelector('[data-log-warning]');
  if (warning) {
    warning.textContent = state.logWarning;
    warning.hidden = !state.logWarning;
  }
}

export function refreshElapsed(app) {
  const elapsed = app.querySelector('[data-elapsed]');
  if (elapsed) elapsed.textContent = formatElapsedSince(state.status.connectedAt);
}
