/**
 * LUDOCO — Production UI Controller (Ecuoia Studio)
 */

import {
  BOARD_SIZE,
  COMIC_CALLOUTS,
  MAIN_TRACK,
  MAX_PROGRESS,
  POWER_TYPES,
  SAFE_TRACK_INDICES,
  STAR_ONLY_INDICES,
  TEAMS,
  getStackOffset,
  getTokenCoords,
  progressToTrackIndex,
  rotateBoardCoord,
  teamToVisualSlot,
} from './config.js';
import { TURN_TIMEOUT_MS } from './game-adapter.js';
import {
  ALL_EMOTES,
  EMOTE_CATEGORIES,
  PLAYER_INTERACTIONS,
  UI_ICONS,
  createCenterHomeSVG,
  createDiceFaceSVG,
  createPawnStickerSVG,
} from './icons.js';

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const escapeHtml = (s) =>
  String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PROFILE_STORAGE_KEY = 'ludoco_profile_v1';
const AVATAR_DATA_RE = /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/;
const isValidAvatar = (v) => typeof v === 'string' && v.length <= 22000 && AVATAR_DATA_RE.test(v);

// Exact pyramid / symmetrical layouts inside each 3x3 center triangle
// Separate tuned layouts for horizontal triangles (Top/Bottom) vs vertical triangles (Left/Right)
// because pawns are taller than they are wide!
const CENTER_PYRAMID_HORIZ = {
  1: { pts: [[0.50, 0.78]], scale: 0.72 },
  2: { pts: [[0.37, 0.80], [0.63, 0.80]], scale: 0.64 },
  3: { pts: [[0.39, 0.72], [0.61, 0.72], [0.50, 0.87]], scale: 0.58 },
  4: { pts: [[0.50, 0.67], [0.30, 0.85], [0.50, 0.87], [0.70, 0.85]], scale: 0.52 },
};

const CENTER_PYRAMID_VERT = {
  1: { pts: [[0.50, 0.80]], scale: 0.72 },
  2: { pts: [[0.37, 0.84], [0.63, 0.84]], scale: 0.58 },
  3: { pts: [[0.38, 0.75], [0.62, 0.75], [0.50, 0.88]], scale: 0.54 },
  4: { pts: [[0.50, 0.69], [0.31, 0.85], [0.50, 0.87], [0.69, 0.85]], scale: 0.50 },
};

const CENTER_WEDGE_PODIUM = {
  0: [0.50, 0.81], // Bottom Coral
  1: [0.19, 0.50], // Left Cobalt
  2: [0.50, 0.19], // Top Mint
  3: [0.81, 0.50], // Right Marigold
};

function getCenteredFinishFrac(teamId, slotIndex, totalArrived) {
  const count = Math.max(1, Math.min(4, totalArrived));
  const isVert = teamId === 1 || teamId === 3;
  const layout = (isVert ? CENTER_PYRAMID_VERT : CENTER_PYRAMID_HORIZ)[count];
  const [along, depth] = layout.pts[slotIndex % count];
  if (teamId === 0) return { fx: along, fy: depth, scale: layout.scale };           // Bottom triangle
  if (teamId === 1) return { fx: 1 - depth, fy: along, scale: layout.scale };       // Left triangle
  if (teamId === 2) return { fx: along, fy: 1 - depth, scale: layout.scale };       // Top triangle
  return { fx: depth, fy: along, scale: layout.scale };                             // Right triangle
}

export class UIController {
  constructor(localAdapter, fx, sfx, onlineAdapter = null) {
    this.localAdapter = localAdapter;
    this.onlineAdapter = onlineAdapter;
    this.adapter = localAdapter;
    this.fx = fx;
    this.sfx = sfx;

    this.lobbyConfig = {
      mode: 'bots',
      onlineRuleset: 'classic', // 'classic' | 'power'
      onlineFillBots: true,
      playerCount: 4,
      playerTeam: 0,
      playerName: 'Player 01',
      playerAvatar: null,
      roomCode: this._generateRoomCode(),
    };

    this._viewerTeam = 0;
    this.activeEmoteCategory = EMOTE_CATEGORIES[0].id;
    this.tokenEls = new Map();
    this.cellEls = new Map();
    this.yardPadEls = new Map();
    this.centerHomeEl = null;

    this._timerTween = null;
    this._uiTimers = new Set();
    this._emoteCloseTimer = null;
    this._chatCloseTimer = null;
    this._controlCloseTimer = null;
    this._interactCloseTimer = null;
    this._interactTargetTeam = null;
    this._interactTriggerEl = null;
    this._transitioning = false;
    this._rematchReady = new Set();
    this._lastDiceByTeam = { 0: null, 1: null, 2: null, 3: null };
    this._lastCellSizeKey = '';
    this._lastPowerTilesKey = '';
    this._boxCache = new Map();
    this._boxCacheSizeKey = '';

    this._cacheDom();
    this._loadSavedProfile();
    this._hydrateIcons();
    this._buildLobbyShowcases();
    this._renderAvatarPicker();
    this._buildHudCardsOnce();
    this._buildBoardGrid();
    this._buildTokens();
    this._buildEmoteDrawer();
    this._buildInteractDrawer();
    this._bindLobbyEvents();
    this._bindGameEvents();
    this._bindModalEvents();
    this._bindAdapterEvents(this.localAdapter);
    if (this.onlineAdapter) {
      this._bindAdapterEvents(this.onlineAdapter);
      this._bindOnlineRoomEvents();
    }
    this._bindResizeObserver();
    this._bindViewportHeightLock();
    this._bindVisibilityResume();
    this._bindKeyboard();
    this._renderRoomSlots();
    this._syncSoundButtons();
    this._syncFxButton();
  }

  _scheduleUi(fn, ms) {
    const id = setTimeout(() => {
      this._uiTimers.delete(id);
      fn();
    }, ms);
    this._uiTimers.add(id);
    return id;
  }

  _clearUiTimers() {
    this._uiTimers.forEach((id) => clearTimeout(id));
    this._uiTimers.clear();
  }

  _cacheDom() {
    this.el = {
      screenLobby: document.getElementById('screen-lobby'),
      screenGame: document.getElementById('screen-game'),
      modalExit: document.getElementById('modal-exit'),
      modalOnline: document.getElementById('modal-online'),
      modalRules: document.getElementById('modal-rules'),
      modalFirstPlace: document.getElementById('modal-first-place'),
      modalRematch: document.getElementById('modal-rematch'),
      screenVictory: document.getElementById('screen-victory'),
      toastStack: document.getElementById('toast-stack'),

      heroPawnsShowcase: document.getElementById('hero-pawns-showcase'),
      btnPickAvatar: document.getElementById('btn-pick-avatar'),
      avatarPickerPreview: document.getElementById('avatar-picker-preview'),
      btnClearAvatar: document.getElementById('btn-clear-avatar'),
      inputAvatarFile: document.getElementById('input-avatar-file'),
      inputPlayerName: document.getElementById('input-player-name'),
      modeSelector: document.getElementById('mode-selector'),
      countSelector: document.getElementById('count-selector'),
      teamPicker: document.getElementById('team-picker'),
      btnStartMatch: document.getElementById('btn-start-match'),
      btnLobbyFx: document.getElementById('btn-lobby-fx'),
      btnLobbyRules: document.getElementById('btn-lobby-rules'),
      btnLobbySound: document.getElementById('btn-lobby-sound'),

      roomCodeValue: document.getElementById('room-code-value'),
      btnCopyCode: document.getElementById('btn-copy-code'),
      btnRegenCode: document.getElementById('btn-regen-code'),
      onlineRulesetSelector: document.getElementById('online-ruleset-selector'),
      onlineBotsSelector: document.getElementById('online-bots-selector'),
      inputJoinCode: document.getElementById('input-join-code'),
      btnJoinRoom: document.getElementById('btn-join-room'),
      roomSlots: document.getElementById('room-slots'),
      btnStartOnlineSim: document.getElementById('btn-start-online-sim'),

      btnExitGame: document.getElementById('btn-exit-game'),
      btnConfirmExit: document.getElementById('btn-confirm-exit'),
      matchModePill: document.getElementById('match-mode-pill'),
      turnTickerText: document.getElementById('turn-ticker-text'),
      btnToggleFx: document.getElementById('btn-toggle-fx'),
      btnGameSound: document.getElementById('btn-game-sound'),

      stageViewport: document.getElementById('stage-viewport'),
      autoplayBanner: document.getElementById('autoplay-banner'),
      btnDisableAutoplay: document.getElementById('btn-disable-autoplay'),
      btnToggleChat: document.getElementById('btn-toggle-chat'),
      chatPopover: document.getElementById('chat-popover'),
      inputChatMsg: document.getElementById('input-chat-msg'),

      powerDock: document.getElementById('power-dock'),
      btnPowerDouble: document.getElementById('btn-power-double'),
      btnPowerShield: document.getElementById('btn-power-shield'),
      btnPowerControl: document.getElementById('btn-power-control'),
      powerCountDouble: document.getElementById('power-count-double'),
      powerCountShield: document.getElementById('power-count-shield'),
      powerCountControl: document.getElementById('power-count-control'),
      powerControlPopover: document.getElementById('power-control-popover'),
      powerControlGrid: document.getElementById('power-control-grid'),

      arenaShell: document.getElementById('arena-shell'),
      boardSurface: document.getElementById('board-surface'),
      boardGrid: document.getElementById('board-grid'),
      tokensLayer: document.getElementById('tokens-layer'),
      captureHintsLayer: document.getElementById('capture-hints-layer'),
      podiumLayer: document.getElementById('podium-layer'),
      targetPreview: document.getElementById('target-preview'),

      emotePopover: document.getElementById('emote-popover'),
      emoteTabs: document.getElementById('emote-tabs'),
      emoteGrid: document.getElementById('emote-grid'),

      interactPopover: document.getElementById('interact-popover'),
      interactTargetDot: document.getElementById('interact-target-dot'),
      interactTitle: document.getElementById('interact-title'),
      interactGrid: document.getElementById('interact-grid'),

      // 1st place winner modal
      firstPlaceTitle: document.getElementById('first-place-title'),
      firstPlaceSub: document.getElementById('first-place-sub'),
      btnSpectateMatch: document.getElementById('btn-spectate-match'),
      btnFirstPlaceExit: document.getElementById('btn-first-place-exit'),

      // Online rematch waiting modal
      rematchCodeValue: document.getElementById('rematch-code-value'),
      btnRematchCopy: document.getElementById('btn-rematch-copy'),
      rematchSlots: document.getElementById('rematch-slots'),
      rematchHint: document.getElementById('rematch-hint'),
      btnHostStartRematch: document.getElementById('btn-host-start-rematch'),
      btnRematchLeave: document.getElementById('btn-rematch-leave'),

      // Final Victory Podium
      victoryTitle: document.getElementById('victory-title'),
      victorySub: document.getElementById('victory-sub'),
      podiumRankingList: document.getElementById('podium-ranking-list'),
      victoryStats: document.getElementById('victory-stats'),
      btnRematch: document.getElementById('btn-rematch'),
      btnVictoryLobby: document.getElementById('btn-victory-lobby'),

      hudCards: [0, 1, 2, 3].map((id) => document.getElementById(`hud-player-${id}`)),
    };
  }

  _hydrateIcons() {
    document.querySelectorAll('[data-ico]').forEach((el) => {
      const key = el.dataset.ico;
      if (key === 'sound') {
        el.innerHTML = UI_ICONS.soundOn;
      } else if (UI_ICONS[key]) {
        el.innerHTML = UI_ICONS[key];
      }
    });
  }

  _buildLobbyShowcases() {
    this.el.heroPawnsShowcase.innerHTML = TEAMS.map(
      (t) => `
        <div class="showcase-pawn" title="${t.name}">
          ${createPawnStickerSVG({ color: t.color, shade: t.shade, highlight: t.highlight, idSuffix: `hero-${t.id}` })}
        </div>
      `
    ).join('');

    this.el.teamPicker.innerHTML = TEAMS.map(
      (t, idx) => `
        <button type="button" class="team-chip ${idx === 0 ? 'is-selected' : ''}" data-team="${t.id}" role="radio" aria-checked="${idx === 0}">
          <span class="team-chip-pawn">
            ${createPawnStickerSVG({ color: t.color, shade: t.shade, highlight: t.highlight, idSuffix: `pick-${t.id}` })}
          </span>
          <span class="team-chip-name">${t.name}</span>
        </button>
      `
    ).join('');
  }

  /* ========================================================================
     Categorized Bottom-Left Meme SVG Emote Popover
     ======================================================================== */

  _buildEmoteDrawer() {
    this.el.emoteTabs.innerHTML = EMOTE_CATEGORIES.map(
      (cat) => `
        <button type="button" class="emote-tab ${cat.id === this.activeEmoteCategory ? 'is-active' : ''}" data-cat="${cat.id}" role="tab" aria-selected="${cat.id === this.activeEmoteCategory}">
          ${cat.name}
        </button>
      `
    ).join('');

    this._renderEmoteCategory(this.activeEmoteCategory);
  }

  _renderEmoteCategory(catId) {
    this.activeEmoteCategory = catId;
    const cat = EMOTE_CATEGORIES.find((c) => c.id === catId) || EMOTE_CATEGORIES[0];

    this.el.emoteTabs.querySelectorAll('.emote-tab').forEach((tab) => {
      const active = tab.dataset.cat === cat.id;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
    });

    this.el.emoteGrid.innerHTML = cat.items
      .map(
        (item) => `
          <button type="button" class="emote-card-btn" data-emote-id="${item.id}" data-label="${item.label}">
            <span class="emote-card-art">${item.svg}</span>
            <span class="emote-card-text">${item.label}</span>
          </button>
        `
      )
      .join('');
  }

  _buildHudCardsOnce() {
    TEAMS.forEach((team) => {
      const card = this.el.hudCards[team.id];
      if (!card) return;
      card.innerHTML = `
        <div class="pcard-fx-slot" aria-hidden="true"></div>
        <div class="pcard-top">
          <div class="pcard-avatar">
            ${createPawnStickerSVG({ color: team.color, shade: team.shade, highlight: team.highlight, idSuffix: `hud-${team.id}` })}
          </div>
          <div class="pcard-meta">
            <div class="pcard-name">${team.name}</div>
            <div class="pcard-role">
              <span class="pcard-role-text">Jugador</span>
              <span class="pcard-shield-tag" title="Escudo activo" hidden>${UI_ICONS.shield}</span>
              <span class="pcard-turn-tag">Turno</span>
            </div>
          </div>
          <div class="pcard-actions">
            <button type="button" class="pcard-emote-btn" data-team="${team.id}" aria-label="Emotes" aria-expanded="false" aria-controls="emote-popover" title="Emotes" hidden>${UI_ICONS.smile}</button>
            <button type="button" class="pcard-dice-btn" data-team="${team.id}" disabled aria-label="Dado" title="Último dado">${createDiceFaceSVG(null)}</button>
          </div>
        </div>
        <div class="pcard-pips">
          <span class="pcard-pip"></span>
          <span class="pcard-pip"></span>
          <span class="pcard-pip"></span>
          <span class="pcard-pip"></span>
        </div>
        <div class="pcard-timer-track"><div class="pcard-timer-fill"></div></div>
      `;
    });
  }

  _toggleEmotePopover(forceOpen, triggerBtn = null) {
    const pop = this.el.emotePopover;
    const isCurrentlyOpen = !pop.hidden && pop.classList.contains('is-open');
    const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : !isCurrentlyOpen;

    clearTimeout(this._emoteCloseTimer);
    this._emoteCloseTimer = null;

    document.querySelectorAll('.pcard-emote-btn').forEach((btn) => {
      btn.setAttribute('aria-expanded', String(shouldOpen));
    });

    if (shouldOpen) {
      this._toggleChatPopover(false);
      this._toggleControlPopover(false);
      this._toggleInteractPopover(false);
      pop.hidden = false;
      this._positionEmotePopover(triggerBtn);
      void pop.offsetWidth;
      pop.classList.add('is-open');
    } else if (!pop.hidden) {
      pop.classList.remove('is-open');
      this._emoteCloseTimer = setTimeout(() => {
        if (!pop.classList.contains('is-open')) pop.hidden = true;
      }, 200);
    }
  }

  _toggleChatPopover(forceOpen) {
    const pop = this.el.chatPopover;
    if (!pop) return;
    const isCurrentlyOpen = !pop.hidden && pop.classList.contains('is-open');
    const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : !isCurrentlyOpen;

    clearTimeout(this._chatCloseTimer);
    this._chatCloseTimer = null;
    this.el.btnToggleChat?.setAttribute('aria-expanded', String(shouldOpen));

    if (shouldOpen) {
      this._toggleEmotePopover(false);
      this._toggleControlPopover(false);
      this._toggleInteractPopover(false);
      pop.hidden = false;
      this._positionChatPopover();
      void pop.offsetWidth;
      pop.classList.add('is-open');
      this.el.inputChatMsg?.focus({ preventScroll: true });
    } else if (!pop.hidden) {
      pop.classList.remove('is-open');
      this._chatCloseTimer = setTimeout(() => {
        if (!pop.classList.contains('is-open')) pop.hidden = true;
      }, 200);
    }
  }

  _positionChatPopover() {
    const pop = this.el.chatPopover;
    const pill = this.el.btnToggleChat;
    if (!pop || !pill) return;
    const r = pill.getBoundingClientRect();
    const top = Math.min(window.innerHeight - 76, r.bottom + 8);
    pop.style.left = '';
    pop.style.top = `${Math.round(top)}px`;
  }

  _toggleControlPopover(forceOpen) {
    const pop = this.el.powerControlPopover;
    if (!pop) return;
    const isCurrentlyOpen = !pop.hidden && pop.classList.contains('is-open');
    const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : !isCurrentlyOpen;

    clearTimeout(this._controlCloseTimer);
    this._controlCloseTimer = null;
    this.el.btnPowerControl?.setAttribute('aria-expanded', String(shouldOpen));

    if (shouldOpen) {
      this._toggleEmotePopover(false);
      this._toggleChatPopover(false);
      this._toggleInteractPopover(false);
      this._renderControlFaceGrid();
      pop.hidden = false;
      this._positionControlPopover();
      void pop.offsetWidth;
      pop.classList.add('is-open');
    } else if (!pop.hidden) {
      pop.classList.remove('is-open');
      this._controlCloseTimer = setTimeout(() => {
        if (!pop.classList.contains('is-open')) pop.hidden = true;
      }, 200);
    }
  }

  _positionControlPopover() {
    const pop = this.el.powerControlPopover;
    const btn = this.el.btnPowerControl;
    if (!pop || !btn) return;
    const r = btn.getBoundingClientRect();
    const popW = pop.offsetWidth || 236;
    const popH = pop.offsetHeight || 168;
    const margin = 12;
    const left = Math.max(margin, Math.min(window.innerWidth - popW - margin, r.left + r.width / 2 - popW / 2));
    const top = Math.max(margin, r.top - popH - 10);
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  _renderControlFaceGrid() {
    const state = this.adapter.getState();
    if (!state || !this.el.powerControlGrid) return;
    const isDouble = Boolean(state.armedDouble);
    const mult = isDouble ? 2 : 1;
    const player = state.players[state.currentTeam];

    const faces = [1, 2, 3, 4, 5, 6].map((face) => {
      const steps = face * mult;
      const valid = this.adapter.getValidTokens(state.currentTeam, steps, face, isDouble);
      const { attackerTokens } = this.adapter.getCaptureOpportunities(state.currentTeam, valid, steps);
      const canFinish = Boolean(
        player && valid.some((idx) => player.tokens[idx] >= 0 && player.tokens[idx] + steps === MAX_PROGRESS)
      );
      return { face, steps, canMove: valid.length > 0, canCap: attackerTokens.size > 0, canFinish };
    });

    this.el.powerControlGrid.innerHTML = faces
      .map(({ face, steps, canMove, canCap, canFinish }) => {
        const isDisabled = !canMove;
        const badgeCls = canFinish ? 'can-finish' : canCap ? 'can-capture' : '';
        const tip = !canMove
          ? 'Sin jugadas con este número'
          : canFinish
            ? `¡Anota ficha! (avanza ${steps})`
            : canCap
              ? `¡Captura rival! (avanza ${steps})`
              : `Avanza ${steps}`;
        return `
          <button type="button" class="power-control-face ${isDisabled ? 'is-dim' : ''} ${badgeCls}" data-face="${face}" ${isDisabled ? 'disabled' : ''} aria-label="Elegir dado ${face}${mult > 1 ? ` (avanza ${steps})` : ''}" title="${tip}">
            ${createDiceFaceSVG(face)}
          </button>
        `;
      })
      .join('');
  }

  _positionEmotePopover(triggerBtn) {
    const pop = this.el.emotePopover;
    const btn = triggerBtn || document.querySelector('.pcard-emote-btn:not([hidden])');
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const popW = Math.min(332, vw - 24);
    const popH = pop.offsetHeight || 190;
    const margin = 12;

    if (!btn) {
      pop.style.left = `${margin}px`;
      pop.style.top = `${Math.max(margin, vh - popH - 96)}px`;
      pop.style.transformOrigin = 'bottom left';
      pop.dataset.anchorV = 'bottom';
      return;
    }

    const r = btn.getBoundingClientRect();
    const cardRect = btn.closest('.player-card')?.getBoundingClientRect() || r;

    // Open above the card if card is in the lower half of screen, otherwise below it
    const openAbove = cardRect.top > vh * 0.45;
    let top = openAbove ? cardRect.top - popH - 10 : cardRect.bottom + 10;
    top = Math.max(margin, Math.min(vh - popH - margin, top));

    // Align horizontally to card left/right without overflowing viewport
    const alignRight = cardRect.left + cardRect.width / 2 > vw * 0.55;
    let left = alignRight ? cardRect.right - popW : cardRect.left;
    left = Math.max(margin, Math.min(vw - popW - margin, left));

    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
    pop.dataset.anchorV = openAbove ? 'bottom' : 'top';
    pop.style.transformOrigin = `${openAbove ? 'bottom' : 'top'} ${alignRight ? 'right' : 'left'}`;
  }

  _buildInteractDrawer() {
    if (!this.el.interactGrid) return;
    this.el.interactGrid.innerHTML = PLAYER_INTERACTIONS.map(
      (item) => `
        <button type="button" class="interact-item-btn" data-interact-id="${item.id}" title="${item.label}">
          <span class="interact-item-art">${item.svg}</span>
          <span class="interact-item-lbl">${item.label}</span>
        </button>
      `
    ).join('');
  }

  _toggleInteractPopover(forceOpen, targetTeam = null, triggerEl = null) {
    const pop = this.el.interactPopover;
    if (!pop) return;
    const isCurrentlyOpen = !pop.hidden && pop.classList.contains('is-open');
    const switchingTarget = isCurrentlyOpen && targetTeam !== null && targetTeam !== this._interactTargetTeam;
    const shouldOpen = switchingTarget ? true : (typeof forceOpen === 'boolean' ? forceOpen : !isCurrentlyOpen);

    clearTimeout(this._interactCloseTimer);
    this._interactCloseTimer = null;

    if (shouldOpen && targetTeam !== null) {
      const state = this.adapter.getState();
      const targetPlayer = state?.players[targetTeam];
      const team = TEAMS[targetTeam];
      if (!targetPlayer || !team) return;

      this._interactTargetTeam = targetTeam;
      this._interactTriggerEl = triggerEl;
      if (this.el.interactTargetDot) this.el.interactTargetDot.style.background = team.color;
      if (this.el.interactTitle) this.el.interactTitle.textContent = `Para ${targetPlayer.name}`;

      this._toggleEmotePopover(false);
      this._toggleChatPopover(false);
      this._toggleControlPopover(false);
      pop.hidden = false;
      this._positionInteractPopover(triggerEl);
      void pop.offsetWidth;
      pop.classList.add('is-open');
    } else if (!pop.hidden) {
      pop.classList.remove('is-open');
      this._interactTargetTeam = null;
      this._interactTriggerEl = null;
      this._interactCloseTimer = setTimeout(() => {
        if (!pop.classList.contains('is-open')) pop.hidden = true;
      }, 200);
    }
  }

  _positionInteractPopover(triggerEl) {
    const pop = this.el.interactPopover;
    const anchor = triggerEl || this._interactTriggerEl;
    if (!pop || !anchor) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const popW = Math.min(312, vw - 24);
    const popH = pop.offsetHeight || 176;
    const margin = 12;
    const cardRect = anchor.closest('.player-card')?.getBoundingClientRect() || anchor.getBoundingClientRect();

    const openAbove = cardRect.top > vh * 0.48;
    let top = openAbove ? cardRect.top - popH - 10 : cardRect.bottom + 10;
    top = Math.max(margin, Math.min(vh - popH - margin, top));

    const alignRight = cardRect.left + cardRect.width / 2 > vw * 0.55;
    let left = alignRight ? cardRect.right - popW : cardRect.left;
    left = Math.max(margin, Math.min(vw - popW - margin, left));

    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
    pop.dataset.anchorV = openAbove ? 'bottom' : 'top';
    pop.style.transformOrigin = `${openAbove ? 'bottom' : 'top'} ${alignRight ? 'right' : 'left'}`;
  }

  /* ========================================================================
     15x15 Rounded Ludo Board DOM Construction
     ======================================================================== */

  _buildBoardGrid(viewerTeam = 0) {
    const grid = this.el.boardGrid;
    grid.innerHTML = '';
    this.cellEls.clear();
    this.yardPadEls.clear();

    const trackMap = new Map();
    MAIN_TRACK.forEach(([c, r], idx) => trackMap.set(`${c},${r}`, idx));

    const startMap = new Map();
    TEAMS.forEach((t) => {
      const [c, r] = MAIN_TRACK[t.startIndex];
      startMap.set(`${c},${r}`, t.id);
    });

    const laneMap = new Map();
    TEAMS.forEach((t) => {
      t.homeLane.forEach(([c, r]) => laneMap.set(`${c},${r}`, t.id));
    });

    TEAMS.forEach((team) => {
      const slot = teamToVisualSlot(team.id, viewerTeam);
      const yard = document.createElement('div');
      yard.className = `yard yard--${team.id} yard-slot--${slot}`;
      yard.innerHTML = `
        <div class="yard-inner">
          <div class="yard-pad" data-team="${team.id}" data-pad="0"></div>
          <div class="yard-pad" data-team="${team.id}" data-pad="1"></div>
          <div class="yard-pad" data-team="${team.id}" data-pad="2"></div>
          <div class="yard-pad" data-team="${team.id}" data-pad="3"></div>
        </div>
      `;
      yard.querySelectorAll('.yard-pad').forEach((pad) => {
        this.yardPadEls.set(`${team.id}-${pad.dataset.pad}`, pad);
      });
      grid.appendChild(yard);
    });

    const center = document.createElement('div');
    center.className = 'center-home';
    center.innerHTML = createCenterHomeSVG(viewerTeam);
    this.centerHomeEl = center;
    grid.appendChild(center);

    for (let r = 0; r < BOARD_SIZE; r++) {
      for (let c = 0; c < BOARD_SIZE; c++) {
        const inTop = r < 6;
        const inBottom = r > 8;
        const inLeft = c < 6;
        const inRight = c > 8;
        const inCenter = r >= 6 && r <= 8 && c >= 6 && c <= 8;
        if ((inTop || inBottom) && (inLeft || inRight)) continue;
        if (inCenter) continue;

        const key = `${c},${r}`;
        const [vc, vr] = rotateBoardCoord(c, r, viewerTeam);
        const cell = document.createElement('div');
        cell.className = 'cell';
        cell.style.gridColumn = `${vc + 1}`;
        cell.style.gridRow = `${vr + 1}`;
        cell.dataset.col = String(c);
        cell.dataset.row = String(r);

        if (laneMap.has(key)) {
          cell.classList.add(`cell--lane-${laneMap.get(key)}`);
        } else if (trackMap.has(key)) {
          const idx = trackMap.get(key);
          cell.classList.add('cell--track');
          if (startMap.has(key)) {
            cell.classList.add(`cell--start-${startMap.get(key)}`);
            cell.innerHTML = `<span class="cell-star-svg">${UI_ICONS.star}</span>`;
          } else if (STAR_ONLY_INDICES.has(idx)) {
            cell.classList.add('cell--safe-neutral');
            cell.innerHTML = `<span class="cell-star-svg">${UI_ICONS.star}</span>`;
          }
        }

        grid.appendChild(cell);
        this.cellEls.set(key, cell);
      }
    }
  }

  _buildTokens() {
    this.el.tokensLayer.innerHTML = '';
    this.tokenEls.clear();

    TEAMS.forEach((team) => {
      for (let i = 0; i < 4; i++) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'token';
        btn.dataset.team = String(team.id);
        btn.dataset.token = String(i);
        btn.setAttribute('aria-label', `Ficha ${i + 1} equipo ${team.name}`);
        btn.innerHTML = `
          <span class="token-capture-tag" aria-hidden="true">¡COMER!</span>
          <span class="token-finish-tag" aria-hidden="true">¡META!</span>
          <span class="token-ring" aria-hidden="true"></span>
          <span class="token-shadow" aria-hidden="true"></span>
          <span class="token-pawn">
            ${createPawnStickerSVG({
              color: team.color,
              shade: team.shade,
              highlight: team.highlight,
              idSuffix: `t${team.id}-${i}`,
            })}
          </span>
        `;

        btn.addEventListener('click', () => {
          this._hideTargetPreview();
          if (this.adapter.moveToken(i)) {
            this._clearSelectableTokens();
            this._clearCaptureHints();
          }
        });

        btn.addEventListener('pointerenter', (e) => {
          if (e.pointerType !== 'touch') this._showTargetPreview(team.id, i);
        });
        btn.addEventListener('pointerleave', () => this._hideTargetPreview());

        this.el.tokensLayer.appendChild(btn);
        this.tokenEls.set(`${team.id}-${i}`, btn);
      }
    });
  }

  /* ========================================================================
     Lobby, Game & Modal Event Bindings
     ======================================================================== */

  _bindLobbyEvents() {
    this.el.modeSelector.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-mode]');
      if (!btn) return;
      this.sfx.uiClick();
      this.lobbyConfig.mode = btn.dataset.mode;
      this.el.modeSelector.querySelectorAll('[data-mode]').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-selected', active);
        b.setAttribute('aria-checked', String(active));
      });
      if (this.lobbyConfig.mode === 'online') {
        this._openOnlineModal();
      } else if (this.onlineAdapter && document.body.dataset.screen === 'lobby') {
        this.onlineAdapter.leaveRoom();
      }
    });

    this.el.countSelector.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-count]');
      if (!btn) return;
      this.sfx.uiClick();
      this.lobbyConfig.playerCount = Number(btn.dataset.count);
      this.el.countSelector.querySelectorAll('[data-count]').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-selected', active);
        b.setAttribute('aria-checked', String(active));
      });
      this._renderRoomSlots();
    });

    this.el.teamPicker.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-team]');
      if (!btn) return;
      this.sfx.stickerPop();
      this.lobbyConfig.playerTeam = Number(btn.dataset.team);
      this.el.teamPicker.querySelectorAll('[data-team]').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-selected', active);
        b.setAttribute('aria-checked', String(active));
      });
      this._setActiveThemeColor(this.lobbyConfig.playerTeam);
      this._renderAvatarPicker();
      this._renderRoomSlots();
    });

    this.el.btnPickAvatar?.addEventListener('click', () => {
      this.sfx.uiClick();
      this.el.inputAvatarFile?.click();
    });

    this.el.inputAvatarFile?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        const dataUrl = await this._compressAvatarFile(file);
        this.lobbyConfig.playerAvatar = dataUrl;
        this._saveProfile();
        this._renderAvatarPicker();
        this._renderRoomSlots();
        this.sfx.stickerPop();
        this.toast('Foto de perfil guardada');
      } catch (err) {
        this.toast(err.message || 'No se pudo cargar esa imagen');
      }
    });

    this.el.btnClearAvatar?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.sfx.uiClick();
      this.lobbyConfig.playerAvatar = null;
      this._saveProfile();
      this._renderAvatarPicker();
      this._renderRoomSlots();
      this.toast('Foto eliminada — usando tu ficha');
    });

    this.el.inputPlayerName.addEventListener('input', () => {
      this.lobbyConfig.playerName = this.el.inputPlayerName.value.trim() || 'Player 01';
      this._saveProfile();
      this._renderRoomSlots();
    });

    this.el.btnStartMatch.addEventListener('click', () => {
      this.sfx.uiClick();
      if (this.lobbyConfig.mode === 'online') {
        this._openOnlineModal();
        return;
      }
      this._launchMatch();
    });

    this.el.btnLobbyFx?.addEventListener('click', () => this._toggleFxLevel());

    this.el.btnLobbyRules.addEventListener('click', () => {
      this.sfx.uiClick();
      this._openModal(this.el.modalRules);
    });

    this.el.btnLobbySound.addEventListener('click', () => {
      this.sfx.toggle();
      this._syncSoundButtons();
    });
  }

  _bindGameEvents() {
    this.el.btnExitGame.addEventListener('click', () => {
      this.sfx.uiClick();
      this._toggleEmotePopover(false);
      this._openModal(this.el.modalExit);
    });

    this.el.btnConfirmExit.addEventListener('click', () => {
      this.sfx.uiClick();
      this._closeModal(this.el.modalExit);
      this._returnToLobby();
    });

    this.el.btnDisableAutoplay.addEventListener('click', () => {
      this.sfx.uiClick();
      const state = this.adapter.getState();
      if (!state) return;
      const targetTeam = state.mode === 'local' ? state.currentTeam : state.playerTeam;
      this.adapter.setAutoPlay(targetTeam, false);
      this.toast('Control manual recuperado');
    });

    // Delegated clicks for in-card Dice & Emote icon buttons
    this.el.arenaShell.addEventListener('click', (e) => {
      const diceBtn = e.target.closest('.pcard-dice-btn');
      if (diceBtn && !diceBtn.disabled) {
        const state = this.adapter.getState();
        if (!state) return;
        const teamId = Number(diceBtn.dataset.team);
        if (state.currentTeam !== teamId) return;
        if (state.phase === 'waiting_roll') {
          this.adapter.rollDice();
        }
        return;
      }

      const emoteBtn = e.target.closest('.pcard-emote-btn');
      if (emoteBtn) {
        e.stopPropagation();
        this.sfx.uiClick();
        this._toggleEmotePopover(undefined, emoteBtn);
        return;
      }

      const avatarBtn = e.target.closest('.pcard-avatar.is-interactable');
      if (avatarBtn) {
        e.stopPropagation();
        const card = avatarBtn.closest('.player-card');
        const targetTeam = card ? Number(card.dataset.team) : NaN;
        if (Number.isInteger(targetTeam)) {
          this.sfx.uiClick();
          this._toggleInteractPopover(undefined, targetTeam, avatarBtn);
        }
      }
    });

    this.el.btnToggleFx.addEventListener('click', () => this._toggleFxLevel());

    this.el.btnGameSound.addEventListener('click', () => {
      this.sfx.toggle();
      this._syncSoundButtons();
    });

    this.el.emoteTabs.addEventListener('click', (e) => {
      const tab = e.target.closest('[data-cat]');
      if (!tab) return;
      this.sfx.uiClick();
      this._renderEmoteCategory(tab.dataset.cat);
    });

    this.el.emoteGrid.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-emote-id]');
      if (!btn) return;
      this.sfx.stickerPop();
      this._toggleEmotePopover(false);
      this.adapter.sendEmote(btn.dataset.emoteId, btn.dataset.label);
    });

    this.el.interactGrid?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-interact-id]');
      if (!btn || this._interactTargetTeam === null) return;
      const targetTeam = this._interactTargetTeam;
      const itemId = btn.dataset.interactId;
      this.sfx.uiClick();
      this._toggleInteractPopover(false);
      this.adapter.sendInteraction?.(targetTeam, itemId);
    });

    // Online-only Chat pill & quick-message submit
    this.el.btnToggleChat.addEventListener('click', (e) => {
      e.stopPropagation();
      this.sfx.uiClick();
      this._toggleChatPopover();
    });

    this.el.chatPopover.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = this.el.inputChatMsg.value.trim();
      if (!text) return;
      this.el.inputChatMsg.blur();
      this._lastChatSubmitAt = Date.now();
      if (this.adapter.sendChat(text)) {
        this.sfx.stickerPop();
        this.el.inputChatMsg.value = '';
        this._toggleChatPopover(false);
      }
    });

    // Online Power Mode: Double, Shield & Control dock controls
    this.el.btnPowerDouble.addEventListener('click', () => {
      const state = this.adapter.getState();
      if (!state || this.el.btnPowerDouble.disabled) return;
      this.sfx.uiClick();
      this.adapter.toggleDoublePower(state.playerTeam);
      if (!this.el.powerControlPopover.hidden) this._renderControlFaceGrid();
    });

    this.el.btnPowerShield.addEventListener('click', () => {
      const state = this.adapter.getState();
      if (!state || this.el.btnPowerShield.disabled) return;
      this.adapter.activateShieldPower(state.playerTeam);
    });

    this.el.btnPowerControl.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.el.btnPowerControl.disabled) return;
      this.sfx.uiClick();
      this._toggleControlPopover();
    });

    this.el.powerControlGrid.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-face]');
      if (!btn || btn.disabled) return;
      const face = Number(btn.dataset.face);
      if (this.adapter.useControlPower(face)) {
        this._toggleControlPopover(false);
      }
    });

    document.addEventListener('click', (e) => {
      if (
        !this.el.emotePopover.hidden &&
        !this.el.emotePopover.contains(e.target) &&
        !e.target.closest('.pcard-emote-btn')
      ) {
        this._toggleEmotePopover(false);
      }
      if (
        !this.el.chatPopover.hidden &&
        !this.el.chatPopover.contains(e.target) &&
        !this.el.btnToggleChat.contains(e.target)
      ) {
        this._toggleChatPopover(false);
      }
      if (
        !this.el.powerControlPopover.hidden &&
        !this.el.powerControlPopover.contains(e.target) &&
        !this.el.btnPowerControl.contains(e.target) &&
        !this.el.btnPowerDouble.contains(e.target)
      ) {
        this._toggleControlPopover(false);
      }
      if (
        !this.el.interactPopover.hidden &&
        !this.el.interactPopover.contains(e.target) &&
        !e.target.closest('.pcard-avatar.is-interactable')
      ) {
        this._toggleInteractPopover(false);
      }
    });
  }

  _bindModalEvents() {
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.sfx.uiClick();
        const modal = document.getElementById(btn.dataset.closeModal);
        if (modal === this.el.modalRematch) {
          this._closeRematchToVictory();
        } else if (modal) {
          this._closeModal(modal);
        }
      });
    });

    [this.el.modalExit, this.el.modalOnline, this.el.modalRules, this.el.modalRematch].forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target !== backdrop) return;
        if (backdrop === this.el.modalRematch) this._closeRematchToVictory();
        else this._closeModal(backdrop);
      });
    });

    this.el.roomCodeValue.textContent = this.lobbyConfig.roomCode;

    this.el.btnCopyCode.addEventListener('click', async () => {
      this.sfx.uiClick();
      const code = this.el.roomCodeValue.textContent.trim() || this.lobbyConfig.roomCode;
      const ok = await this._copyText(code);
      this.toast(ok ? `Código ${code} copiado` : `No se pudo copiar · Código: ${code}`);
    });

    this.el.btnRegenCode.addEventListener('click', async () => {
      this.sfx.uiClick();
      this.lobbyConfig.roomCode = this._generateRoomCode();
      this.el.roomCodeValue.textContent = this.lobbyConfig.roomCode;
      if (this.onlineAdapter) {
        this.onlineAdapter.leaveRoom();
        await this._ensureOnlineRoom(true);
      }
    });

    this.el.onlineRulesetSelector.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-ruleset]');
      if (!btn) return;
      if (this.onlineAdapter?.roomCode && !this.onlineAdapter.isHost) return;
      this.sfx.uiClick();
      this.lobbyConfig.onlineRuleset = btn.dataset.ruleset;
      this._syncOnlineRulesetUI(this.lobbyConfig.onlineRuleset, true);
      if (this.onlineAdapter?.roomCode && this.onlineAdapter.isHost) {
        this.onlineAdapter.updateRoom({ powerMode: this.lobbyConfig.onlineRuleset === 'power' }).catch(() => {});
      }
    });

    this.el.onlineBotsSelector.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-bots]');
      if (!btn) return;
      if (this.onlineAdapter?.roomCode && !this.onlineAdapter.isHost) return;
      this.sfx.uiClick();
      this.lobbyConfig.onlineFillBots = btn.dataset.bots === '1';
      this._syncOnlineBotsUI(this.lobbyConfig.onlineFillBots, true);
      if (this.onlineAdapter?.roomCode && this.onlineAdapter.isHost) {
        this.onlineAdapter.updateRoom({ fillBots: this.lobbyConfig.onlineFillBots }).catch(() => {});
      }
    });

    this.el.inputJoinCode?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.el.btnJoinRoom?.click();
      }
    });

    this.el.btnJoinRoom.addEventListener('click', async () => {
      this.sfx.uiClick();
      const code = this.el.inputJoinCode.value.trim().toUpperCase();
      if (!/^LDC-[A-Z0-9]{4}$/.test(code)) {
        this.toast('Ingresa un código válido (ej: LDC-99AF)');
        return;
      }
      if (!this.onlineAdapter) return;
      this.lobbyConfig.playerName = this.el.inputPlayerName.value.trim() || 'Player 01';
      try {
        this.adapter = this.onlineAdapter;
        const data = await this.onlineAdapter.joinRoom({
          code,
          playerName: this.lobbyConfig.playerName,
          playerAvatar: this.lobbyConfig.playerAvatar,
          playerTeam: this.lobbyConfig.playerTeam,
        });
        this.lobbyConfig.roomCode = data.code;
        this.el.roomCodeValue.textContent = data.code;
        this._syncOnlineModalFromState(this.onlineAdapter.getState());
        this.toast(`Unido a la sala ${data.code}`);
      } catch (err) {
        this.toast(err.message || 'No se pudo unir a la sala');
      }
    });

    this.el.btnStartOnlineSim.addEventListener('click', async () => {
      if (this.el.btnStartOnlineSim.disabled) return;
      this.sfx.uiClick();
      if (!this.onlineAdapter) {
        this._closeModal(this.el.modalOnline);
        this._launchMatch('online');
        return;
      }
      try {
        this.adapter = this.onlineAdapter;
        if (!this.onlineAdapter.roomCode) {
          await this._ensureOnlineRoom(true);
        }
        if (!this.onlineAdapter.isHost) {
          this.toast('Esperando a que el anfitrión inicie');
          return;
        }
        this.el.btnStartOnlineSim.disabled = true;
        await this.onlineAdapter.startOnlineMatch();
      } catch (err) {
        this.el.btnStartOnlineSim.disabled = false;
        this.toast(err.message || 'No se pudo iniciar la sala');
      }
    });

    // 1st Place Winner Modal (Spectate or Leave)
    this.el.btnSpectateMatch.addEventListener('click', () => {
      this.sfx.uiClick();
      this._closeModal(this.el.modalFirstPlace);
      this.toast('Modo espectador: siguiendo la pelea por el 2.º lugar');
    });

    this.el.btnFirstPlaceExit.addEventListener('click', () => {
      this.sfx.uiClick();
      this._closeModal(this.el.modalFirstPlace);
      this._returnToLobby();
    });

    // Final Victory Modal Restart
    this.el.btnRematch.addEventListener('click', () => {
      this.sfx.uiClick();
      const state = this.adapter.getState();
      this._closeModal(this.el.screenVictory);
      if (state && state.mode === 'online') {
        this._openOnlineRematchRoom(state);
      } else {
        this._restartCurrentMatch();
      }
    });

    this.el.btnVictoryLobby.addEventListener('click', () => {
      this.sfx.uiClick();
      this._closeModal(this.el.screenVictory);
      this._returnToLobby();
    });

    // Online Rematch Waiting Room Controls
    this.el.btnRematchCopy.addEventListener('click', async () => {
      this.sfx.uiClick();
      const code = this.adapter.getState()?.roomCode || this.lobbyConfig.roomCode;
      const ok = await this._copyText(code);
      this.toast(ok ? `Código ${code} copiado para invitar` : `No se pudo copiar · Código: ${code}`);
    });

    this.el.btnHostStartRematch.addEventListener('click', async () => {
      if (this.el.btnHostStartRematch.disabled) return;
      this.sfx.uiClick();
      if (this.adapter === this.onlineAdapter && this.onlineAdapter?.roomCode) {
        try {
          this.el.btnHostStartRematch.disabled = true;
          await this.onlineAdapter.startOnlineRematch();
        } catch (err) {
          this.el.btnHostStartRematch.disabled = false;
          this.toast(err.message || 'No se pudo iniciar la revancha');
        }
        return;
      }
      this._closeModal(this.el.modalRematch);
      this._restartCurrentMatch();
    });

    this.el.btnRematchLeave.addEventListener('click', () => {
      this.sfx.uiClick();
      this._closeModal(this.el.modalRematch);
      this._returnToLobby();
    });
  }

  _bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this._toggleEmotePopover(false);
        this._toggleChatPopover(false);
        this._toggleControlPopover(false);
        this._toggleInteractPopover(false);
        this._closeModal(this.el.modalExit);
        this._closeModal(this.el.modalOnline);
        this._closeModal(this.el.modalRules);
        if (!this.el.modalRematch.hidden) this._closeRematchToVictory();
        return;
      }

      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

      if (document.body.dataset.screen !== 'game') return;
      if (document.querySelector('.modal-backdrop.is-open')) return;

      const focusedAvatar = e.target.closest?.('.pcard-avatar.is-interactable');
      if (focusedAvatar && (e.key === 'Enter' || e.code === 'Space')) {
        e.preventDefault();
        focusedAvatar.click();
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        const state = this.adapter.getState();
        if (!state || !this._isMyTurn(state)) return;
        if (state.phase === 'waiting_roll') {
          this.adapter.rollDice();
        } else if (state.phase === 'choosing_token' && state.validTokens.length === 1) {
          this.adapter.moveToken(state.validTokens[0]);
        }
      } else if (['1', '2', '3', '4'].includes(e.key)) {
        const state = this.adapter.getState();
        if (!state || state.phase !== 'choosing_token' || !this._isMyTurn(state)) return;
        this.adapter.moveToken(Number(e.key) - 1);
      }
    });
  }

  _bindVisibilityResume() {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      const state = this.adapter.getState();
      if (document.body.dataset.screen === 'game' && state) {
        this._renderHudCards(state);
        this._renderPowerDock(state);
        this._renderPowerTiles(state);
        this._updateSafeHighlights(state);
        this._layoutAllTokens(false);
        this._renderCaptureHints(state);
        this._syncTurnTimerBar(state.currentTeam);
        if (state.rankings.length > 0) {
          this._renderBoardPodium(state.rankings);
        }
      }
    });
  }

  _bindViewportHeightLock() {
    this._lastLockVw = window.innerWidth;
    this._lastLockVh = window.innerHeight;
    const sync = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const active = document.activeElement;
      const isTyping = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA');
      const chatOpen = this.el.chatPopover && !this.el.chatPopover.hidden;
      const sameWidth = Math.abs(vw - this._lastLockVw) < 12;

      // Ignore any downward height shrink while keyboard/chat is active so bg, stickers & board stay 100% frozen
      if (sameWidth && vh < this._lastLockVh && (isTyping || chatOpen)) {
        if (document.body.dataset.screen === 'game' && window.scrollY !== 0) window.scrollTo(0, 0);
        return;
      }
      this._lastLockVw = vw;
      this._lastLockVh = vh;
      document.documentElement.style.setProperty('--app-h', `${vh}px`);
    };
    const pinTop = () => {
      if (document.body.dataset.screen === 'game' && window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }
    };
    sync();
    window.addEventListener('resize', sync, { passive: true });
    window.addEventListener('orientationchange', () => setTimeout(sync, 200), { passive: true });
    window.visualViewport?.addEventListener('resize', pinTop, { passive: true });
    window.visualViewport?.addEventListener('scroll', pinTop, { passive: true });
  }

  _bindResizeObserver() {
    if (!window.ResizeObserver || !this.el.boardSurface) return;
    const ro = new ResizeObserver(() => {
      const state = this.adapter.getState();
      if (document.body.dataset.screen === 'game' && state) {
        if (state.phase !== 'animating') {
          this._layoutAllTokens(false);
        }
        this._renderCaptureHints(state);
        if (!this.el.emotePopover.hidden) {
          this._positionEmotePopover();
        }
        if (!this.el.chatPopover.hidden) {
          this._positionChatPopover();
        }
        if (!this.el.powerControlPopover.hidden) {
          this._positionControlPopover();
        }
        if (!this.el.interactPopover.hidden) {
          this._positionInteractPopover();
        }
        if (state.rankings.length > 0) {
          this._renderBoardPodium(state.rankings);
        }
      }
    });
    ro.observe(this.el.boardSurface);
  }

  _getHudCard(teamId) {
    const slot = teamToVisualSlot(teamId, this._viewerTeam);
    return this.el.hudCards[slot];
  }

  /**
   * Rotate board & 4 corner HUD cards so viewerTeam ALWAYS sits at Bottom-Left (slot 0),
   * regardless of color (Coral/Cobalto/Menta/Ámbar) or host/guest role!
   */
  _applyBoardPerspective(viewerTeam) {
    const nextViewer = ((viewerTeam % 4) + 4) % 4;
    if (nextViewer !== this._viewerTeam) {
      this._viewerTeam = nextViewer;
      this._buildBoardGrid(nextViewer);
      this._boxCache.clear();
      this._lastCellSizeKey = '';
      this._lastPowerTilesKey = '';
      this.tokenEls.forEach((el) => {
        delete el.dataset.posKey;
      });
    }

    for (let slot = 0; slot < 4; slot++) {
      const teamId = (nextViewer + slot) % 4;
      const team = TEAMS[teamId];
      const card = this.el.hudCards[slot];
      if (!card) continue;
      if (card.dataset.team !== String(teamId)) {
        card.dataset.team = String(teamId);
        const avatar = card.querySelector('.pcard-avatar');
        if (avatar) {
          delete avatar.dataset.avatarKey;
          avatar.classList.remove('has-photo');
          avatar.innerHTML = createPawnStickerSVG({
            color: team.color,
            shade: team.shade,
            highlight: team.highlight,
            idSuffix: `hud-${teamId}`,
          });
        }
        const emoteBtn = card.querySelector('.pcard-emote-btn');
        if (emoteBtn) emoteBtn.dataset.team = String(teamId);
        const diceBtn = card.querySelector('.pcard-dice-btn');
        if (diceBtn) diceBtn.dataset.team = String(teamId);
      }
    }
  }

  _isMyTurn(state) {
    if (!state) return false;
    const current = state.players[state.currentTeam];
    if (!current || current.isBot) return false;
    return state.mode === 'local' || state.currentTeam === state.playerTeam;
  }

  async _openOnlineModal() {
    this._openModal(this.el.modalOnline);
    await this._ensureOnlineRoom(false);
  }

  async _ensureOnlineRoom(forceNew = false) {
    if (!this.onlineAdapter) return;
    this.lobbyConfig.playerName = this.el.inputPlayerName.value.trim() || 'Player 01';
    this.adapter = this.onlineAdapter;

    const existingState = this.onlineAdapter.getState();
    const aloneHostSwitchedColor =
      this.onlineAdapter.isHost &&
      existingState &&
      existingState.hostTeam !== this.lobbyConfig.playerTeam &&
      existingState.players.filter((p) => p.joined).length <= 1;

    if (!forceNew && !aloneHostSwitchedColor && this.onlineAdapter.roomCode && existingState?.status === 'waiting') {
      this.onlineAdapter.resumePolling();
      if (this.onlineAdapter.isHost) {
        this.onlineAdapter.updateRoom({
          powerMode: this.lobbyConfig.onlineRuleset === 'power',
          fillBots: this.lobbyConfig.onlineFillBots,
          playerCount: this.lobbyConfig.playerCount,
          playerName: this.lobbyConfig.playerName,
          playerAvatar: this.lobbyConfig.playerAvatar,
        }).catch(() => {});
      }
      this._syncOnlineModalFromState(existingState);
      return;
    }
    if (aloneHostSwitchedColor) this.onlineAdapter.leaveRoom();

    try {
      const data = await this.onlineAdapter.createRoom({
        playerName: this.lobbyConfig.playerName,
        playerAvatar: this.lobbyConfig.playerAvatar,
        playerCount: this.lobbyConfig.playerCount,
        playerTeam: this.lobbyConfig.playerTeam,
        powerMode: this.lobbyConfig.onlineRuleset === 'power',
        fillBots: this.lobbyConfig.onlineFillBots,
        code: forceNew ? this.lobbyConfig.roomCode : null,
      });
      this.lobbyConfig.roomCode = data.code;
      this.el.roomCodeValue.textContent = data.code;
      this._syncOnlineModalFromState(this.onlineAdapter.getState());
    } catch (err) {
      this.toast(err.message || 'No se pudo conectar al servidor de salas');
    }
  }

  _syncOnlineRulesetUI(ruleset, canEdit) {
    this.el.onlineRulesetSelector.querySelectorAll('[data-ruleset]').forEach((b) => {
      const active = b.dataset.ruleset === ruleset;
      b.classList.toggle('is-selected', active);
      b.setAttribute('aria-checked', String(active));
      b.disabled = !canEdit;
    });
  }

  _syncOnlineBotsUI(fillBots, canEdit) {
    this.el.onlineBotsSelector?.querySelectorAll('[data-bots]').forEach((b) => {
      const active = (b.dataset.bots === '1') === Boolean(fillBots);
      b.classList.toggle('is-selected', active);
      b.setAttribute('aria-checked', String(active));
      b.disabled = !canEdit;
    });
  }

  _syncOnlineModalFromState(state) {
    if (!state) return;
    const isHost = Boolean(this.onlineAdapter?.isHost);
    const fillBots = state.fillBots !== undefined ? Boolean(state.fillBots) : true;
    this.lobbyConfig.roomCode = state.roomCode || this.lobbyConfig.roomCode;
    this.lobbyConfig.onlineRuleset = state.powerMode ? 'power' : 'classic';
    this.lobbyConfig.onlineFillBots = fillBots;
    this.el.roomCodeValue.textContent = this.lobbyConfig.roomCode;
    this._syncOnlineRulesetUI(this.lobbyConfig.onlineRuleset, isHost);
    this._syncOnlineBotsUI(fillBots, isHost);

    const joinedCount = state.activeTeams.filter((tid) => Boolean(state.players[tid]?.joined)).length;

    this.el.roomSlots.innerHTML = state.activeTeams
      .map((tid) => {
        const p = state.players[tid];
        const t = TEAMS[tid];
        const joined = Boolean(p?.joined);
        const roleTxt = p?.isHost
          ? 'Anfitrión · Listo'
          : joined
            ? 'Conectado · Listo'
            : fillBots
              ? 'Libre (Bot si inicias)'
              : 'Esperando amigo...';
        return this._renderRoomSlotHTML(tid, joined ? p.name : `Libre (${t.name})`, roleTxt, joined, joined ? p.avatar : null);
      })
      .join('');

    const canStart = isHost && (fillBots || joinedCount >= 2);
    const startLabel = this.el.btnStartOnlineSim.querySelector('span');
    this.el.btnStartOnlineSim.disabled = !canStart;
    if (startLabel) {
      startLabel.textContent = !isHost
        ? 'Esperando al anfitrión...'
        : !canStart
          ? `Esperando amigos (${joinedCount}/${state.activeTeams.length})...`
          : 'Entrar a la sala';
    }
  }

  _bindOnlineRoomEvents() {
    this.onlineAdapter.on('room:update', (state) => {
      if (this.adapter !== this.onlineAdapter) return;
      if (state.status === 'waiting' || !this.el.modalOnline.hidden) {
        this._syncOnlineModalFromState(state);
      }
      if (state.status === 'finished' && !this.el.modalRematch.hidden) {
        this._rematchReady = new Set(state.rematchReady || []);
        this._renderRematchSlots(state);
      }
    });

    this.onlineAdapter.on('rematch:update', ({ rematchReady, state }) => {
      if (this.adapter !== this.onlineAdapter) return;
      this._rematchReady = new Set(rematchReady);
      if (!this.el.modalRematch.hidden) {
        this._renderRematchSlots(state);
      }
    });
  }

  /* ========================================================================
     Adapter Event Subscriptions (Session-Seq Guarded Against Exit Races!)
     ======================================================================== */

  _bindAdapterEvents(adapter) {
    adapter.on('match:start', (state) => {
      if (this.adapter !== adapter) return;
      const enterArena = () => {
        this._clearUiTimers();
        this._lastCellSizeKey = '';
        this._lastDiceByTeam = { 0: null, 1: null, 2: null, 3: null };
        this.tokenEls.forEach((el) => { delete el.dataset.posKey; });
        const viewerTeam = state.mode === 'local' ? 0 : state.playerTeam;
        this._applyBoardPerspective(viewerTeam);
        this._toggleEmotePopover(false);
        this._toggleChatPopover(false);
        this._toggleControlPopover(false);
        this._toggleInteractPopover(false);
        this._closeModal(this.el.modalOnline);
        this._closeModal(this.el.modalRematch);
        this._closeModal(this.el.screenVictory);
        this.el.btnToggleChat.hidden = state.mode !== 'online';
        this.el.powerDock.hidden = !state.powerMode;
        this.el.stageViewport.dataset.powerMode = state.powerMode ? 'true' : 'false';
        this.el.podiumLayer.innerHTML = '';
        this._clearCaptureHints();
        this._setActiveThemeColor(state.currentTeam);
        this._renderHudCards(state);
        this._renderPowerDock(state);
        this._syncMatchPill(state);
        this._updateSafeHighlights(state);
        this._startTurnTimerBar(state.currentTeam);
        const opener = state.players[state.currentTeam];
        if (opener) this.el.turnTickerText.textContent = `Turno de ${opener.name}`;

        this._layoutAllTokens(false);
        this._renderPowerTiles(state);
        adapter.completeStartTransition?.(state.sessionSeq);
        requestAnimationFrame(() => {
          if (this.adapter.getState() === state) {
            this._boxCache.clear();
            this._layoutAllTokens(false);
            this._renderPowerTiles(state);
            this.fx.playArenaAssembly(() => {
              if (this.adapter.getState() === state) {
                this._boxCache.clear();
                this._layoutAllTokens(false);
              }
            });
          }
        });
      };

      if (document.body.dataset.screen !== 'game') {
        this._closeModal(this.el.modalOnline);
        this.fx.playShutterTransition(() => {
          document.body.dataset.screen = 'game';
          this.el.screenLobby.hidden = true;
          this.el.screenGame.hidden = false;
          enterArena();
        });
      } else {
        enterArena();
      }
    });

    adapter.on('autoplay:change', ({ active }) => {
      if (this.adapter !== adapter || !adapter.getState()) return;
      this.el.autoplayBanner.hidden = !active;
      if (!this.el.chatPopover.hidden) this._positionChatPopover();
      if (active) {
        this.toast('Tiempo agotado: modo automático activado');
      }
    });

    adapter.on('turn:change', ({ teamId, isBonus, state }) => {
      if (this.adapter !== adapter || !adapter.getState()) return;
      this.tokenEls.forEach((el) => { delete el.dataset.animating; });
      this._setActiveThemeColor(teamId);
      this._toggleControlPopover(false);
      this._renderHudCards(state);
      this._renderPowerDock(state);
      this._renderPowerTiles(state);
      this._updateSafeHighlights(state);
      if (state.rankings.length > 0 && this.el.podiumLayer.children.length < state.rankings.length) {
        this._renderBoardPodium(state.rankings);
      }
      this._layoutAllTokens(false);
      this._startTurnTimerBar(teamId);
      this._clearSelectableTokens();
      this._clearCaptureHints();

      const localTeam = state.mode === 'local' ? teamId : state.playerTeam;
      const localPlayer = state.players[localTeam];
      this.el.autoplayBanner.hidden = !(localPlayer && !localPlayer.isBot && localPlayer.autoPlay);

      const player = state.players[teamId];
      const team = TEAMS[teamId];
      const nextTicker = isBonus
        ? `Tiro extra · ${player.name}`
        : `Turno de ${player.name}`;
      this.fx.transitionTurnTicker(this.el.turnTickerText, nextTicker, team.color);

      if (state.turnNumber === 1 && !isBonus) {
        this.fx.kineticSlam('¡A JUGAR!', `${player.name} abre la partida`, team.color, team.ink);
      }
    });

    adapter.on('power:activated', ({ teamId, power, armed, face, state }) => {
      if (this.adapter !== adapter || !adapter.getState()) return;
      const player = state.players[teamId];
      this._renderPowerDock(state);
      this._renderHudCards(state);
      if (power === 'shield') {
        this._layoutAllTokens(false);
      }
      if (power === 'double' && !this.el.powerControlPopover.hidden) {
        this._renderControlFaceGrid();
      }

      if (power === 'shield') {
        this.sfx.powerUp();
        const yardEl = this.el.boardGrid.querySelector(`.yard--${teamId}`);
        if (yardEl) {
          const box = this._getLocalBox(yardEl);
          this.fx.spawnImpactSticker(box.x + box.w / 2, box.y + box.h / 2, '¡ESCUDO!', POWER_TYPES.shield.color, POWER_TYPES.shield.ink);
        }
        this.toast(`${player.name} activó Escudo (1 ronda)`);
      } else if (power === 'double' && teamId === state.playerTeam) {
        this.sfx.powerUp();
        this.toast(armed ? 'Doble ×2 armado para tu lanzamiento' : 'Doble ×2 desactivado');
      } else if (power === 'control') {
        this.sfx.powerUp();
        this.toast(`${player.name} usó Control → ${face}`);
      }
    });

    adapter.on('dice:rolled', async ({ sessionSeq, teamId, value, steps, isDouble, isTripleSix, validTokens = [], state }) => {
      if (this.adapter !== adapter) return;
      const team = TEAMS[teamId];
      const hasMoves = !isTripleSix && validTokens.length > 0;
      this._toggleControlPopover(false);
      this._renderHudCards(state);
      this._renderPowerDock(state);

      const ok = await this.fx.throwDiceOnBoard(value, team.color, isDouble, hasMoves);
      if (!ok || this.adapter !== adapter || sessionSeq !== adapter.getSessionSeq() || !adapter.getState()) return;

      this._lastDiceByTeam[teamId] = value;
      this._renderHudCards(state);

      if (isTripleSix) {
        this.fx.kineticSlam('¡3 SEIS!', 'Turno anulado', '#FF4D3D', '#FFFFFF');
      } else if (!hasMoves && (value === 6 || isDouble)) {
        this.fx.kineticSlam('SIN JUGADA', `${state.players[teamId].name} · Pierde turno`, '#353846', '#FBF9F5');
      } else if (isDouble) {
        this.fx.kineticSlam(`¡×2! (${steps})`, `${state.players[teamId].name} · Doble ${value}+${value}`, POWER_TYPES.double.color, POWER_TYPES.double.ink);
      } else if (value === 6) {
        this.fx.kineticSlam(pick(COMIC_CALLOUTS.six), `${state.players[teamId].name} · Tiro extra`, team.color, team.ink);
      }

      adapter.completeDiceAnimation(sessionSeq);
    });

    adapter.on('turn:forfeit', ({ teamId, reason, value }) => {
      if (this.adapter !== adapter) return;
      const player = adapter.getState()?.players[teamId];
      if (!player) return;
      if (reason === 'no_moves') {
        this.el.turnTickerText.textContent = `${player.name} sacó ${value} · sin jugadas`;
      } else {
        this.el.turnTickerText.textContent = `${player.name} · triple 6`;
      }
    });

    adapter.on('state:update', (state) => {
      if (this.adapter !== adapter || !adapter.getState()) return;
      this._renderHudCards(state);
      this._renderPowerDock(state);
      this._highlightSelectableTokens(state);
      this._renderCaptureHints(state);
    });

    adapter.on('token:moved', async (ev) => {
      if (this.adapter !== adapter) return;
      const {
        sessionSeq, teamId, tokenIndex, fromProgress, path,
        landedOnSafe, finishedToken, captured, shieldBlocked, pickedPower,
        newlyRanked, bonusTurn, endsMatch, state,
      } = ev;

      this._clearSelectableTokens();
      this._clearCaptureHints();
      this._hideTargetPreview();

      const team = TEAMS[teamId];
      const tokenEl = this.tokenEls.get(`${teamId}-${tokenIndex}`);

      // Guard against any prior resize/state drift: ensure pawn always begins hopping from its true origin square
      if (tokenEl && typeof fromProgress === 'number' && window.gsap) {
        const fromPos = this._getTokenAnchorPx(teamId, tokenIndex, fromProgress);
        const curX = Number(window.gsap.getProperty(tokenEl, 'x') || 0);
        const curY = Number(window.gsap.getProperty(tokenEl, 'y') || 0);
        if (Math.hypot(curX - fromPos.x, curY - fromPos.y) > (fromPos.cellW || 32) * 1.4) {
          this.fx.setTokenPosition(tokenEl, fromPos.x, fromPos.y, 1);
        }
      }

      const finishedTokens = state.players[teamId].tokens
        .map((p, idx) => (p === MAX_PROGRESS ? idx : -1))
        .filter((idx) => idx !== -1);
      const finishSlotIdx = Math.max(0, finishedTokens.indexOf(tokenIndex));

      const waypoints = path.map((prog) => {
        const pos = this._getTokenAnchorPx(teamId, tokenIndex, prog, finishSlotIdx, finishedTokens.length);
        const [col, row] = getTokenCoords(teamId, tokenIndex, prog);
        const [vCol, vRow] = rotateBoardCoord(col, row, this._viewerTeam);
        return {
          x: pos.x,
          y: pos.y,
          cx: pos.cx,
          cy: pos.cy,
          col: vCol,
          row: vRow,
          scale: pos.scale ?? 1,
        };
      });

      const ok = await this.fx.hopTokenPath(tokenEl, waypoints, team.color);
      if (!ok || this.adapter !== adapter || sessionSeq !== adapter.getSessionSeq() || !adapter.getState()) return;

      const finalPt = waypoints[waypoints.length - 1];

      if (captured.length > 0) {
        this.fx.kineticSlam(pick(COMIC_CALLOUTS.capture), `${state.players[teamId].name} captura ficha`, team.color, team.ink);
        for (const cap of captured) {
          const victimEl = this.tokenEls.get(`${cap.teamId}-${cap.tokenIndex}`);
          const dest = this._getTokenAnchorPx(cap.teamId, cap.tokenIndex, -1);
          const capOk = await this.fx.knockbackToken(victimEl, dest.x, dest.y, finalPt, team.color, team.ink);
          if (!capOk || this.adapter !== adapter || sessionSeq !== adapter.getSessionSeq() || !adapter.getState()) return;
        }
      } else if (finishedToken) {
        this.sfx.victory();
        this.fx.triggerSpeedlines(0.8);
        this.fx.dynamicBoardTilt(7, 7, 1.3);
        this.fx.reactStickers('victory', team.color);
        this.fx.spawnShards(finalPt.cx, finalPt.cy, team.color, 16);
        this.fx.spawnImpactSticker(finalPt.cx, finalPt.cy, pick(COMIC_CALLOUTS.finish), team.color, team.ink);
        this.fx.kineticSlam('¡CORONA!', `${state.players[teamId].name} mete ficha`, team.color, team.ink);
      } else if (landedOnSafe) {
        this.sfx.safe();
        this.fx.spawnImpactSticker(finalPt.cx, finalPt.cy, pick(COMIC_CALLOUTS.safe), '#14D98E', '#041C13');
      } else if (shieldBlocked) {
        this.sfx.safe();
        this.fx.spawnImpactSticker(finalPt.cx, finalPt.cy, pick(COMIC_CALLOUTS.shieldBlock), POWER_TYPES.shield.color, POWER_TYPES.shield.ink);
      }

      if (pickedPower) {
        const pDef = POWER_TYPES[pickedPower];
        this.sfx.powerUp();
        this.fx.spawnShards(finalPt.cx, finalPt.cy, pDef.color, 10);
        const callout = pickedPower === 'extra' ? '+1 TIRO!' : `+1 ${pDef.label.toUpperCase()}`;
        this.fx.spawnImpactSticker(finalPt.cx, finalPt.cy - 10, callout, pDef.color, pDef.ink);
        this._renderPowerTiles(state);
        this._renderPowerDock(state, teamId === state.playerTeam ? pickedPower : null);
      }

      if (this.adapter !== adapter || sessionSeq !== adapter.getSessionSeq() || !adapter.getState()) return;

      this._updateSafeHighlights(state);
      if (tokenEl) delete tokenEl.dataset.posKey;
      captured.forEach((cap) => {
        const vEl = this.tokenEls.get(`${cap.teamId}-${cap.tokenIndex}`);
        if (vEl) delete vEl.dataset.posKey;
      });
      this._layoutAllTokens(true);

      // Give the pawn touchdown 1 clean beat before turn:change triggers full-page theme CSS recalc
      const finishMove = () => {
        if (this.adapter !== adapter || sessionSeq !== adapter.getSessionSeq() || !adapter.getState()) return;
        this._renderHudCards(state);
        this._renderPowerDock(state);
        adapter.completeMoveAnimation({ sessionSeq, teamId, newlyRanked, bonusTurn, endsMatch });
      };
      if (document.hidden) {
        finishMove();
      } else {
        this._scheduleUi(finishMove, 95);
      }
    });

    adapter.on('player:ranked', ({ teamId, rank, state }) => {
      if (this.adapter !== adapter || !adapter.getState()) return;
      const player = state.players[teamId];
      const team = TEAMS[teamId];

      this._renderBoardPodium(state.rankings);
      this.fx.kineticSlam('¡1.º LUGAR!', `${player.name} toma la corona`, team.color, team.ink);

      const isWinnerLocalHuman =
        !player.isBot && (state.mode === 'local' || teamId === state.playerTeam);

      if (rank === 1 && isWinnerLocalHuman) {
        this.el.firstPlaceTitle.textContent = `¡${player.name} gana el 1.º!`;
        this.el.firstPlaceSub.textContent = 'La mesa continúa hasta definir el 2.º lugar.';
        this._scheduleUi(() => {
          if (this.adapter === adapter && adapter.getState()) this._openModal(this.el.modalFirstPlace);
        }, 700);
      } else if (rank === 1) {
        this.toast(`${player.name} ganó el 1.º lugar — sigue la pelea por el 2.º`);
      }
    });

    adapter.on('emote:received', ({ teamId, emoteId }) => {
      if (this.adapter !== adapter || !adapter.getState()) return;
      const emote = ALL_EMOTES.find((e) => e.id === emoteId) || ALL_EMOTES[0];

      const yardEl = this.el.boardGrid.querySelector(`.yard--${teamId}`);
      let cx, cy;
      if (yardEl) {
        const box = this._getLocalBox(yardEl);
        cx = box.x + box.w / 2;
        cy = box.y + box.h / 2;
      } else {
        const padPos = this._getTokenAnchorPx(teamId, 0, -1);
        cx = padPos.cx + 22;
        cy = padPos.cy;
      }
      this.fx.spawnYardMemeEmote(cx, cy, emote, teamId);
    });

    adapter.on('chat:received', ({ teamId, text }) => {
      if (this.adapter !== adapter || !adapter.getState()) return;
      const showBubble = () => {
        if (this.adapter !== adapter || !adapter.getState()) return;
        const yardEl = this.el.boardGrid.querySelector(`.yard--${teamId}`);
        let cx, cy;
        if (yardEl) {
          const box = this._getLocalBox(yardEl);
          cx = box.x + box.w / 2;
          cy = box.y + box.h / 2;
        } else {
          const padPos = this._getTokenAnchorPx(teamId, 0, -1);
          cx = padPos.cx + 22;
          cy = padPos.cy;
        }
        this.fx.spawnYardChatBubble(cx, cy, text, teamId);
      };

      // On touch devices, let the soft keyboard finish sliding down (~190ms) so the bubble pops at 60fps
      const state = adapter.getState();
      const isTouch = window.matchMedia?.('(pointer: coarse)').matches;
      const elapsed = Date.now() - (this._lastChatSubmitAt || 0);
      if (isTouch && teamId === state.playerTeam && elapsed < 220) {
        this._scheduleUi(showBubble, Math.max(40, 220 - elapsed));
      } else {
        showBubble();
      }
    });

    adapter.on('interact:received', ({ fromTeam, targetTeam, itemId }) => {
      if (this.adapter !== adapter || !adapter.getState()) return;
      const item = PLAYER_INTERACTIONS.find((i) => i.id === itemId);
      if (!item) return;

      const avatarCenter = (tid) => {
        const card = this._getHudCard(tid);
        const av = card?.querySelector('.pcard-avatar') || card;
        if (av) {
          const r = av.getBoundingClientRect();
          if (r.width > 0) return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
        }
        return { cx: window.innerWidth / 2, cy: window.innerHeight / 2 };
      };

      this.fx.playPlayerInteraction(
        avatarCenter(fromTeam),
        avatarCenter(targetTeam),
        item,
        this._getHudCard(targetTeam)
      );
    });

    adapter.on('player:left', ({ teamId, name, state }) => {
      if (this.adapter !== adapter || !adapter.getState()) return;
      if (this._interactTargetTeam === teamId) this._toggleInteractPopover(false);
      this._renderHudCards(state);
      this._layoutAllTokens(false);
      this._updateSafeHighlights(state);
      if (teamId !== state.playerTeam) {
        this.toast(`${name} abandonó la partida`);
      }
    });

    adapter.on('match:victory', ({ winnerTeam, rankings, reason, state }) => {
      if (this.adapter !== adapter || !adapter.getState()) return;
      this._closeModal(this.el.modalFirstPlace);
      const winner = state.players[winnerTeam];
      const team = TEAMS[winnerTeam];

      this.sfx.victory();
      this.fx.triggerSpeedlines(1);
      this.fx.screenShake('heavy');
      this.fx.rgbFlash(0.85);
      this.fx.reactStickers('victory', team.color);
      const slamTitle = reason === 'forfeit' ? '¡ABANDONO!' : '¡FIN DE PARTIDA!';
      const slamSub = reason === 'forfeit' ? `${winner.name} gana por retiro` : `${winner.name} rey del tablero`;
      this.fx.kineticSlam(slamTitle, slamSub, team.color, team.ink);

      this._renderBoardPodium(rankings);

      this.el.victoryTitle.textContent = `${winner.name} gana`;
      this.el.victorySub.textContent = reason === 'forfeit'
        ? 'Victoria por abandono'
        : `Podio definitivo · ${state.playerCount} jugadores`;

      this.el.podiumRankingList.innerHTML = rankings
        .map((tid, idx) => {
          const p = state.players[tid];
          const t = TEAMS[tid];
          const finCount = p.tokens.filter((x) => x === MAX_PROGRESS).length;
          const metaLabel = p.left ? 'Abandonó' : `${finCount}/4 en meta`;
          return `
            <div class="podium-row ${idx === 0 ? 'podium-row--first' : ''}">
              <div class="podium-row-left">
                <span class="podium-row-rank">${idx + 1}.º</span>
                <span class="podium-row-dot" style="background:${t.color}"></span>
                <span class="podium-row-name">${escapeHtml(p.name)}</span>
              </div>
              <span class="podium-row-meta">${metaLabel}</span>
            </div>
          `;
        })
        .join('');

      this.el.victoryStats.innerHTML = `
        <div class="victory-stat">
          <span class="victory-stat-num" data-count-to="${winner.captures}">0</span>
          <span class="victory-stat-lbl">Capturas</span>
        </div>
        <div class="victory-stat">
          <span class="victory-stat-num" data-count-to="${winner.sixes}">0</span>
          <span class="victory-stat-lbl">Seis</span>
        </div>
        <div class="victory-stat">
          <span class="victory-stat-num" data-count-to="${state.turnNumber}">0</span>
          <span class="victory-stat-lbl">Turnos</span>
        </div>
      `;

      this._scheduleUi(() => {
        if (this.adapter !== adapter || !adapter.getState()) return;
        this._openModal(this.el.screenVictory);
        this.fx.animateCounters(this.el.victoryStats);
      }, 900);
    });
  }

  /* ========================================================================
     Online Rematch Waiting Room (Real Server-Synced Ready State)
     ======================================================================== */

  _closeRematchToVictory() {
    this._closeModal(this.el.modalRematch);
    const st = this.adapter.getState();
    if (st && st.status === 'finished' && document.body.dataset.screen === 'game') {
      this._openModal(this.el.screenVictory);
    }
  }

  _openOnlineRematchRoom(state) {
    this._rematchReady = new Set([...(state.rematchReady || []), state.playerTeam]);
    this.el.rematchCodeValue.textContent = state.roomCode || this.lobbyConfig.roomCode;
    this._renderRematchSlots(state);
    this._openModal(this.el.modalRematch);

    if (this.adapter === this.onlineAdapter && this.onlineAdapter?.roomCode) {
      this.onlineAdapter.markRematchReady().catch(() => {});
    }
  }

  _renderRematchSlots(state) {
    const isOnlineReal = this.adapter === this.onlineAdapter && Boolean(this.onlineAdapter?.roomCode);
    const isHost = isOnlineReal ? this.onlineAdapter.isHost : true;
    const hostTid = state.hostTeam ?? state.playerTeam;
    const humanJoined = state.players.filter((p) => p.joined && !p.left).length;
    const othersReady = [...this._rematchReady].filter((tid) => tid !== hostTid && !state.players[tid]?.left).length;
    const needsMoreHumans = state.fillBots === false && humanJoined < 2;
    const canHostStart = isHost && !needsMoreHumans && (humanJoined <= 1 || othersReady >= 1);

    this.el.rematchSlots.innerHTML = state.activeTeams
      .map((tid) => {
        const p = state.players[tid];
        const ready = !p.left && (this._rematchReady.has(tid) || p.isBot);
        const isRowHost = tid === hostTid;
        const roleTxt = p.left
          ? 'Abandonó'
          : isRowHost
            ? 'Anfitrión · Listo'
            : p.isBot
              ? 'Bot IA · Listo'
              : ready
                ? 'Listo para reiniciar'
                : 'Esperando reinicio...';
        return this._renderRoomSlotHTML(tid, p.name, roleTxt, ready, p.avatar);
      })
      .join('');

    this.el.btnHostStartRematch.disabled = !canHostStart;
    this.el.rematchHint.textContent = !isHost
      ? 'Esperando a que el anfitrión inicie la revancha.'
      : needsMoreHumans
        ? 'No quedan suficientes jugadores en la sala para reiniciar sin bots.'
        : canHostStart
          ? 'Listo para iniciar la nueva partida o invitar más con el código.'
          : 'El anfitrión podrá iniciar en cuanto al menos 1 jugador más confirme reinicio.';
  }

  /* ========================================================================
     DOM-Exact Coordinate Engine + Y-Sorted Depth + Dynamic Centered Finish
     ======================================================================== */

  _getLocalBox(el) {
    // Always prefer exact sub-pixel getBoundingClientRect() relative to tokensLayer
    // and cache per board size so 3D tilts / assembly animations NEVER fall back to rounded offsetLeft!
    const boardStyle = this.fx.boardWrap ? this.fx.boardWrap.style.transform : '';
    const isUntransformed = !boardStyle || boardStyle === 'none';
    const layer = this.el.tokensLayer;

    if (layer && layer.clientWidth > 0) {
      const sizeKey = `${layer.clientWidth}x${layer.clientHeight}`;
      if (sizeKey !== this._boxCacheSizeKey) {
        this._boxCacheSizeKey = sizeKey;
        this._boxCache.clear();
      }
      if (isUntransformed) {
        const layerRect = layer.getBoundingClientRect();
        const rect = el.getBoundingClientRect();
        if (layerRect.width > 0 && rect.width > 0) {
          const box = {
            x: rect.left - layerRect.left,
            y: rect.top - layerRect.top,
            w: rect.width,
            h: rect.height,
          };
          this._boxCache.set(el, box);
          return box;
        }
      } else if (this._boxCache.has(el)) {
        return this._boxCache.get(el);
      }
    }

    let x = 0;
    let y = 0;
    let cur = el;
    while (cur && cur !== this.el.boardSurface) {
      x += cur.offsetLeft;
      y += cur.offsetTop;
      const parent = cur.offsetParent;
      if (parent && parent !== this.el.boardSurface) {
        x += parent.clientLeft;
        y += parent.clientTop;
      }
      cur = parent;
    }
    return { x, y, w: el.offsetWidth, h: el.offsetHeight };
  }

  _getSampleCellSize() {
    const sample = this.cellEls.get('6,13');
    if (sample) {
      const box = this._getLocalBox(sample);
      if (box.w > 0) return { w: box.w, h: box.h };
    }
    const fallback = (this.el.boardSurface.clientWidth || 450) / BOARD_SIZE;
    return { w: fallback, h: fallback };
  }

  _getCenterPx() {
    if (!this.centerHomeEl || !this.centerHomeEl.offsetWidth) {
      const s = (this.el.boardSurface.clientWidth || 450) / 2;
      return { cx: s, cy: s };
    }
    const box = this._getLocalBox(this.centerHomeEl);
    return { cx: box.x + box.w / 2, cy: box.y + box.h / 2 };
  }

  _getTokenAnchorPx(teamId, tokenIndex, progress, finishSlotIdx = 0, totalFinished = 1) {
    const { w: cellW, h: cellH } = this._getSampleCellSize();

    // 1. Inside Yard: lock onto exact .yard-pad center
    if (progress < 0) {
      const pad = this.yardPadEls.get(`${teamId}-${tokenIndex}`);
      if (pad && pad.offsetWidth > 0) {
        const box = this._getLocalBox(pad);
        const cx = box.x + box.w / 2;
        const cy = box.y + box.h / 2;
        return { x: cx - cellW / 2, y: cy - cellH / 2, cx, cy, cellW, cellH, scale: 1 };
      }
    }

    // 2. Finished in Center: dynamically centered inside team's rotated visual wedge
    if (progress === MAX_PROGRESS && this.centerHomeEl && this.centerHomeEl.offsetWidth > 0) {
      const box = this._getLocalBox(this.centerHomeEl);
      const visualSlot = teamToVisualSlot(teamId, this._viewerTeam);
      const { fx, fy, scale } = getCenteredFinishFrac(visualSlot, finishSlotIdx, totalFinished);
      const cx = box.x + fx * box.w;
      const cy = box.y + fy * box.h;
      return { x: cx - cellW / 2, y: cy - cellH / 2, cx, cy, cellW, cellH, scale };
    }

    // 3. Track or Home Lane: lock onto exact .cell DOM element
    const [col, row] = getTokenCoords(teamId, tokenIndex, progress);
    const cellEl = this.cellEls.get(`${col},${row}`);
    if (cellEl && cellEl.offsetWidth > 0) {
      const box = this._getLocalBox(cellEl);
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;
      return { x: cx - cellW / 2, y: cy - cellH / 2, cx, cy, cellW, cellH, scale: 1 };
    }

    return {
      x: col * cellW,
      y: row * cellH,
      cx: (col + 0.5) * cellW,
      cy: (row + 0.5) * cellH,
      cellW,
      cellH,
      scale: 1,
    };
  }

  _layoutAllTokens(animate = false) {
    const state = this.adapter.getState();
    if (!state || !this.el.boardSurface || this.el.boardSurface.clientWidth === 0) return;

    const { w: cellW, h: cellH } = this._getSampleCellSize();
    const sizeKey = `${cellW.toFixed(2)}x${cellH.toFixed(2)}`;
    const sizeChanged = sizeKey !== this._lastCellSizeKey;
    if (sizeChanged) {
      this._lastCellSizeKey = sizeKey;
      this.tokenEls.forEach((el) => { delete el.dataset.posKey; });
    }

    const cellGroups = new Map();

    // Batch yard checkmarks & token visibility; only write width/height when board actually resized
    state.players.forEach((p) => {
      const isRankedOnPodium =
        state.rankings.includes(p.teamId) &&
        Boolean(this.el.podiumLayer?.querySelector(`.podium-pawn[data-team="${p.teamId}"]`));
      const finishedIndices = p.tokens
        .map((prog, idx) => (prog === MAX_PROGRESS ? idx : -1))
        .filter((idx) => idx !== -1);

      p.tokens.forEach((prog, idx) => {
        const pad = this.yardPadEls.get(`${p.teamId}-${idx}`);
        if (pad) {
          const isDone = p.enabled && prog === MAX_PROGRESS;
          const wasDone = pad.classList.contains('is-finished');
          if (isDone !== wasDone) {
            pad.classList.toggle('is-finished', isDone);
            if (isDone) {
              pad.innerHTML = `<span class="yard-pad-check">${UI_ICONS.check}</span>`;
              if (window.gsap && !this.fx.prefersReduced) {
                window.gsap.fromTo(
                  pad.firstElementChild,
                  { scale: 0.35, opacity: 0 },
                  { scale: 1, opacity: 1, duration: 0.32, ease: 'back.out(2.2)' }
                );
              }
            } else {
              pad.innerHTML = '';
            }
          }
        }

        const el = this.tokenEls.get(`${p.teamId}-${idx}`);
        if (!el || el.dataset.animating === '1') return;

        if (sizeChanged) {
          el.style.width = `${cellW}px`;
          el.style.height = `${cellH}px`;
        }
        el.classList.toggle('is-finished', prog === MAX_PROGRESS);
        el.classList.toggle('is-shielded', Boolean(p.shieldActive && prog >= 0 && prog <= 50));

        const hideForPodium = isRankedOnPodium && prog === MAX_PROGRESS;
        const nextDisplay = p.enabled && !hideForPodium ? 'flex' : 'none';
        if (el.style.display !== nextDisplay) el.style.display = nextDisplay;
        if (!p.enabled || hideForPodium) return;

        const [col, row] = getTokenCoords(p.teamId, idx, prog);
        const key = prog >= 0 && prog < MAX_PROGRESS ? `${col},${row}` : `solo-${p.teamId}-${idx}`;
        if (!cellGroups.has(key)) cellGroups.set(key, []);
        cellGroups.get(key).push({
          el,
          teamId: p.teamId,
          idx,
          prog,
          finishSlotIdx: finishedIndices.indexOf(idx),
          totalFinished: finishedIndices.length,
        });
      });
    });

    cellGroups.forEach((items) => {
      const stacked = items.length > 1;
      items.forEach((item, i) => {
        const anchor = this._getTokenAnchorPx(
          item.teamId,
          item.idx,
          item.prog,
          Math.max(0, item.finishSlotIdx),
          Math.max(1, item.totalFinished)
        );
        let dx = 0;
        let dy = 0;
        let scale = anchor.scale ?? 1;

        if (stacked) {
          const stack = getStackOffset(i, items.length);
          dx = stack.dx * anchor.cellW;
          dy = stack.dy * anchor.cellH;
          scale = stack.scale;
        }

        const targetX = anchor.x + dx;
        const targetY = anchor.y + dy;

        item.el.classList.toggle('is-stacked', stacked);

        // Y-Sorted Painter's Depth: lower rows always paint cleanly in front of upper rows!
        const depthBase = 2 + Math.round((anchor.cy + dy) / 6);
        item.el.style.zIndex = item.el.classList.contains('is-selectable')
          ? String(50 + depthBase)
          : String(depthBase);

        const posKey = `${targetX.toFixed(2)},${targetY.toFixed(2)},${scale.toFixed(3)}`;
        if (item.el.dataset.posKey === posKey) return;
        item.el.dataset.posKey = posKey;

        if (animate && window.gsap && !this.fx.prefersReduced) {
          window.gsap.to(item.el, {
            x: targetX,
            y: targetY,
            scale,
            duration: 0.2,
            ease: 'power2.out',
          });
        } else {
          this.fx.setTokenPosition(item.el, targetX, targetY, scale);
        }
      });
    });
  }

  _renderBoardPodium(rankings) {
    this.el.podiumLayer.innerHTML = '';
    if (!this.centerHomeEl || !this.centerHomeEl.offsetWidth || !rankings || rankings.length === 0) return;

    const box = this._getLocalBox(this.centerHomeEl);

    const state = this.adapter.getState();
    rankings.forEach((teamId, idx) => {
      if (state?.players?.[teamId]?.left) return;
      const rank = idx + 1;
      const team = TEAMS[teamId];
      const visualSlot = teamToVisualSlot(teamId, this._viewerTeam);
      const [fx, fy] = rank === 1 ? [0.5, 0.5] : CENTER_WEDGE_PODIUM[visualSlot];

      const marker = document.createElement('div');
      marker.className = `podium-pawn ${rank === 1 ? 'podium-pawn--winner' : 'podium-pawn--place'}`;
      marker.dataset.team = String(teamId);
      marker.style.left = `${box.x + fx * box.w}px`;
      marker.style.top = `${box.y + fy * box.h}px`;

      // 1st place: champion pawn cleanly inside the center circle with NO "1" pill; 2nd-4th show rank pill
      marker.innerHTML = `
        ${createPawnStickerSVG({ color: team.color, shade: team.shade, highlight: team.highlight, idSuffix: `pod-${teamId}` })}
        ${rank === 1 ? '' : `<span class="podium-rank-pill">${rank}</span>`}
      `;
      this.el.podiumLayer.appendChild(marker);

      if (window.gsap && !this.fx.prefersReduced) {
        if (rank === 1) {
          window.gsap.fromTo(
            marker,
            { scale: 0.15, rotation: -140, opacity: 0 },
            { scale: 1, rotation: 0, opacity: 1, duration: 0.56, ease: 'back.out(2.1)' }
          );
        } else {
          window.gsap.fromTo(
            marker,
            { scale: 0.3, opacity: 0 },
            { scale: 1, opacity: 1, duration: 0.36, delay: idx * 0.06, ease: 'back.out(2.2)' }
          );
        }
      }
    });

    this._layoutAllTokens(false);
  }

  /* ========================================================================
     Capture Red Indicators & Safe-Zone Occupancy Highlights
     ======================================================================== */

  _renderCaptureHints(state) {
    this._clearCaptureHints();
    if (!state || state.phase !== 'choosing_token' || !this._isMyTurn(state)) return;

    const { attackerTokens, targetCells } = this.adapter.getCaptureOpportunities(
      state.currentTeam,
      state.validTokens,
      state.diceValue
    );

    attackerTokens.forEach((idx) => {
      const el = this.tokenEls.get(`${state.currentTeam}-${idx}`);
      if (el) el.classList.add('can-capture');
    });

    targetCells.forEach(({ col, row }) => {
      const cellEl = this.cellEls.get(`${col},${row}`);
      if (!cellEl) return;
      const box = this._getLocalBox(cellEl);
      const marker = document.createElement('div');
      marker.className = 'capture-target-marker';
      marker.style.left = `${box.x}px`;
      marker.style.top = `${box.y}px`;
      marker.style.width = `${box.w}px`;
      marker.style.height = `${box.h}px`;
      marker.innerHTML = UI_ICONS.target;
      this.el.captureHintsLayer.appendChild(marker);
    });

    // Exact finish highlight in home lane / center wedge (just like capture highlight!)
    const curPlayer = state.players[state.currentTeam];
    const finishTokens = curPlayer
      ? state.validTokens.filter(
          (idx) => curPlayer.tokens[idx] >= 0 && curPlayer.tokens[idx] + state.diceValue === MAX_PROGRESS
        )
      : [];

    if (finishTokens.length > 0) {
      finishTokens.forEach((idx) => {
        const el = this.tokenEls.get(`${state.currentTeam}-${idx}`);
        if (el) el.classList.add('can-finish');
      });

      if (this.centerHomeEl && this.centerHomeEl.offsetWidth > 0) {
        const box = this._getLocalBox(this.centerHomeEl);
        const visualSlot = teamToVisualSlot(state.currentTeam, this._viewerTeam);
        const [fx, fy] = CENTER_WEDGE_PODIUM[visualSlot];
        const sz = Math.max(24, Math.round(box.w * 0.34));
        const marker = document.createElement('div');
        marker.className = 'finish-target-marker';
        marker.style.left = `${box.x + fx * box.w - sz / 2}px`;
        marker.style.top = `${box.y + fy * box.h - sz / 2}px`;
        marker.style.width = `${sz}px`;
        marker.style.height = `${sz}px`;
        marker.innerHTML = UI_ICONS.star;
        this.el.captureHintsLayer.appendChild(marker);
      }
    }
  }

  _clearCaptureHints() {
    this.el.captureHintsLayer.innerHTML = '';
    this.tokenEls.forEach((el) => el.classList.remove('can-capture', 'can-finish'));
  }

  _updateSafeHighlights(state) {
    this.cellEls.forEach((cell) => cell.classList.remove('is-safe-occupied'));
    if (!state) return;

    state.players.forEach((p) => {
      if (!p.enabled) return;
      p.tokens.forEach((prog) => {
        const trackIdx = progressToTrackIndex(p.teamId, prog);
        if (trackIdx !== null && SAFE_TRACK_INDICES.has(trackIdx)) {
          const [col, row] = MAIN_TRACK[trackIdx];
          const cellEl = this.cellEls.get(`${col},${row}`);
          if (cellEl) cellEl.classList.add('is-safe-occupied');
        }
      });
    });
  }

  _renderPowerTiles(state) {
    const nextKey = state && state.powerMode && state.powerTiles
      ? JSON.stringify(state.powerTiles)
      : '';
    if (nextKey === this._lastPowerTilesKey) return;
    this._lastPowerTilesKey = nextKey;

    // Render power icons directly inside each .cell (native CSS centering, zero sub-pixel drift)
    this.cellEls.forEach((cell) => {
      if (cell.dataset.power) {
        cell.classList.remove('cell--power', `cell--power-${cell.dataset.power}`);
        delete cell.dataset.power;
        const ico = cell.querySelector('.cell-power-svg');
        if (ico) ico.remove();
      }
    });

    if (!state || !state.powerMode) return;

    const iconMap = {
      extra: UI_ICONS.powerExtra,
      double: UI_ICONS.powerDouble,
      shield: UI_ICONS.powerShield,
      control: UI_ICONS.powerControl,
    };

    Object.entries(state.powerTiles).forEach(([trackKey, powerType]) => {
      const idx = Number(trackKey);
      const coord = MAIN_TRACK[idx];
      if (!coord) return;
      const cellEl = this.cellEls.get(`${coord[0]},${coord[1]}`);
      if (!cellEl) return;

      cellEl.dataset.power = powerType;
      cellEl.classList.add('cell--power', `cell--power-${powerType}`);
      const span = document.createElement('span');
      span.className = 'cell-power-svg';
      span.innerHTML = iconMap[powerType] || '';
      cellEl.appendChild(span);
    });
  }

  _renderPowerDock(state, pulsePower = null) {
    if (!this.el.powerDock) return;
    if (!state || !state.powerMode) {
      this.el.powerDock.hidden = true;
      return;
    }

    this.el.powerDock.hidden = false;
    const player = state.players[state.playerTeam];
    const isMyTurn = state.currentTeam === state.playerTeam;
    const canUse = Boolean(player && !player.isBot && isMyTurn && state.phase === 'waiting_roll');

    if (!canUse) this._toggleControlPopover(false);

    const hasOnBoard = Boolean(player && player.tokens.some((p) => p >= 0 && p < MAX_PROGRESS));
    const slots = [
      {
        key: 'double',
        btn: this.el.btnPowerDouble,
        badge: this.el.powerCountDouble,
        count: player?.powers.double || 0,
        armed: Boolean(isMyTurn && state.armedDouble),
        disabled: !(canUse && (player?.powers.double || 0) > 0 && (hasOnBoard || state.armedDouble)),
      },
      {
        key: 'shield',
        btn: this.el.btnPowerShield,
        badge: this.el.powerCountShield,
        count: player?.powers.shield || 0,
        armed: Boolean(player?.shieldActive),
        disabled: !(canUse && (player?.powers.shield || 0) > 0 && !player?.shieldActive),
      },
      {
        key: 'control',
        btn: this.el.btnPowerControl,
        badge: this.el.powerCountControl,
        count: player?.powers.control || 0,
        armed: !this.el.powerControlPopover.hidden && this.el.powerControlPopover.classList.contains('is-open'),
        disabled: !(canUse && (player?.powers.control || 0) > 0),
      },
    ];

    slots.forEach(({ key, btn, badge, count, armed, disabled }) => {
      if (!btn || !badge) return;
      btn.disabled = disabled;
      btn.classList.toggle('has-stock', count > 0);
      btn.classList.toggle('is-armed', armed);
      if (key !== 'control') btn.setAttribute('aria-pressed', String(armed));
      badge.textContent = String(count);
      badge.hidden = count <= 0;

      if (pulsePower === key && window.gsap && !this.fx.prefersReduced) {
        window.gsap.fromTo(
          btn,
          { scale: 1.28 },
          { scale: 1, duration: 0.42, ease: 'back.out(2.2)', clearProps: 'transform' }
        );
      }
    });
  }

  /* ========================================================================
     Screen Transitions, Clean Teardown & HUD Helpers
     ======================================================================== */

  async _launchMatch(overrideMode) {
    if (this._transitioning) return;
    this._transitioning = true;
    const mode = overrideMode || this.lobbyConfig.mode;
    const powerMode = mode === 'online' && this.lobbyConfig.onlineRuleset === 'power';
    this.lobbyConfig.playerName = this.el.inputPlayerName.value.trim() || 'Player 01';
    if (mode !== 'online' && this.onlineAdapter?.roomCode) {
      this.onlineAdapter.leaveRoom();
    }
    this.adapter = this.localAdapter;

    this._clearUiTimers();
    this.fx.cancelAll();

    await this.fx.playShutterTransition(() => {
      document.body.dataset.screen = 'game';
      this.el.screenLobby.hidden = true;
      this.el.screenGame.hidden = false;

      this.localAdapter.startMatch({
        mode,
        playerCount: this.lobbyConfig.playerCount,
        playerTeam: this.lobbyConfig.playerTeam,
        playerName: this.lobbyConfig.playerName,
        playerAvatar: this.lobbyConfig.playerAvatar,
        roomCode: mode === 'online' ? this.lobbyConfig.roomCode : null,
        powerMode,
      });
    });

    this._transitioning = false;
  }

  _restartCurrentMatch() {
    const prev = this.adapter.getState();
    const mode = prev ? prev.mode : this.lobbyConfig.mode;
    const powerMode = prev ? prev.powerMode : (mode === 'online' && this.lobbyConfig.onlineRuleset === 'power');
    this._clearUiTimers();
    this.fx.cancelAll();
    this.adapter = this.localAdapter;
    this.localAdapter.startMatch({
      mode,
      playerCount: this.lobbyConfig.playerCount,
      playerTeam: this.lobbyConfig.playerTeam,
      playerName: this.lobbyConfig.playerName,
      playerAvatar: this.lobbyConfig.playerAvatar,
      roomCode: mode === 'online' ? this.lobbyConfig.roomCode : null,
      powerMode,
    });
  }

  async _returnToLobby() {
    if (this._transitioning) return;
    this._transitioning = true;

    // Immediately stop all match timers, leave online room cleanly, cancel in-flight GSAP FX & SFX
    this._clearUiTimers();
    this.localAdapter.destroy();
    if (this.onlineAdapter) this.onlineAdapter.leaveRoom();
    this.adapter = this.localAdapter;
    this.fx.cancelAll();
    this.sfx.stopAll();
    if (this._timerTween) {
      this._timerTween.kill();
      this._timerTween = null;
    }

    this.el.autoplayBanner.hidden = true;
    this.el.btnToggleChat.hidden = true;
    this.el.powerDock.hidden = true;
    this.el.stageViewport.dataset.powerMode = 'false';
    this._renderPowerTiles(null);
    this._boxCache.clear();
    this._toggleEmotePopover(false);
    this._toggleChatPopover(false);
    this._toggleControlPopover(false);
    this._toggleInteractPopover(false);
    this._closeModal(this.el.modalExit);
    this._closeModal(this.el.modalFirstPlace);
    this._closeModal(this.el.modalRematch);
    this._closeModal(this.el.screenVictory);

    await this.fx.playShutterTransition(() => {
      document.body.dataset.screen = 'lobby';
      this.el.screenGame.hidden = true;
      this.el.screenLobby.hidden = false;
    });

    this._transitioning = false;
  }

  _syncMatchPill(state) {
    if (state.mode === 'online' && state.roomCode) {
      this.el.matchModePill.textContent = `Sala ${state.roomCode}`;
    } else if (state.mode === 'local') {
      this.el.matchModePill.textContent = `Local · ${state.playerCount}P`;
    } else {
      this.el.matchModePill.textContent = `Vs Bots · ${state.playerCount}P`;
    }
  }

  /**
   * Update HUD cards IN PLACE (never nuking innerHTML!) so:
   * - Clicking Emotes/Dice works 100% reliably even mid-roll or mid-hop
   * - Card emote comic stickers in .pcard-fx-slot stay visible for their full 2.2s
   * - The active turn timer bar runs smoothly without resetting
   */
  _renderHudCards(state) {
    state.players.forEach((p) => {
      const card = this._getHudCard(p.teamId);
      if (!card) return;
      const rankIdx = state.rankings.indexOf(p.teamId);
      const isActive = p.enabled && state.currentTeam === p.teamId && rankIdx === -1;

      card.classList.toggle('is-active', isActive);
      card.classList.toggle('is-disabled', !p.enabled);
      card.classList.toggle('is-shielded', Boolean(p.shieldActive));

      const shieldTag = card.querySelector('.pcard-shield-tag');
      if (shieldTag) shieldTag.hidden = !p.shieldActive;

      const avatarEl = card.querySelector('.pcard-avatar');
      if (avatarEl) {
        const canInteract = state.mode === 'online' && p.enabled && p.teamId !== state.playerTeam;
        avatarEl.classList.toggle('is-interactable', canInteract);
        if (canInteract) {
          avatarEl.setAttribute('role', 'button');
          avatarEl.setAttribute('tabindex', '0');
          avatarEl.title = `Interactuar con ${p.name}`;
        } else {
          avatarEl.removeAttribute('role');
          avatarEl.removeAttribute('tabindex');
          avatarEl.removeAttribute('title');
        }
        const safeAvatar = (p.enabled || p.left) && isValidAvatar(p.avatar) ? p.avatar : null;
        const avatarKey = safeAvatar ? `img:${p.teamId}:${safeAvatar.length}:${safeAvatar.slice(-12)}` : `pawn:${p.teamId}`;
        if (avatarEl.dataset.avatarKey !== avatarKey) {
          avatarEl.dataset.avatarKey = avatarKey;
          avatarEl.classList.toggle('has-photo', Boolean(safeAvatar));
          if (safeAvatar) {
            const img = document.createElement('img');
            img.className = 'pcard-avatar-img';
            img.alt = '';
            img.src = safeAvatar;
            avatarEl.replaceChildren(img);
          } else {
            const team = TEAMS[p.teamId];
            avatarEl.innerHTML = createPawnStickerSVG({
              color: team.color,
              shade: team.shade,
              highlight: team.highlight,
              idSuffix: `hud-${p.teamId}`,
            });
          }
        }
      }

      const nameEl = card.querySelector('.pcard-name');
      if (nameEl) nameEl.textContent = p.enabled || p.left ? p.name : 'Vacío';

      const roleLabel = p.left
        ? 'Abandonó'
        : !p.enabled
          ? 'Sin jugador'
          : rankIdx !== -1
            ? `${rankIdx + 1}.º Lugar`
            : p.isBot
              ? 'Bot IA'
              : p.autoPlay
                ? 'Auto'
                : 'Jugador';
      const roleEl = card.querySelector('.pcard-role-text');
      if (roleEl) roleEl.textContent = roleLabel;

      const pips = card.querySelectorAll('.pcard-pip');
      p.tokens.forEach((prog, idx) => {
        const pip = pips[idx];
        if (!pip) return;
        pip.classList.toggle('is-done', prog === MAX_PROGRESS);
        pip.classList.toggle('is-out', prog >= 0 && prog < MAX_PROGRESS);
      });

      const actionsEl = card.querySelector('.pcard-actions');
      if (actionsEl) actionsEl.hidden = !p.enabled;

      const showEmoteBtn =
        p.enabled &&
        !p.isBot &&
        (state.mode === 'local' ? isActive : p.teamId === state.playerTeam);

      const emoteBtn = card.querySelector('.pcard-emote-btn');
      if (emoteBtn) emoteBtn.hidden = !showEmoteBtn;

      const canRollHere =
        p.enabled &&
        !p.isBot &&
        isActive &&
        state.phase === 'waiting_roll' &&
        (state.mode === 'local' || p.teamId === state.playerTeam);

      const shownDice = canRollHere ? null : this._lastDiceByTeam[p.teamId];
      const isSixShown = !canRollHere && shownDice === 6;

      const diceBtn = card.querySelector('.pcard-dice-btn');
      if (diceBtn) {
        diceBtn.disabled = !canRollHere;
        diceBtn.classList.toggle('is-ready', canRollHere);
        diceBtn.classList.toggle('is-six', isSixShown);
        diceBtn.setAttribute('aria-label', canRollHere ? 'Lanzar dado' : 'Dado');
        diceBtn.title = canRollHere ? 'Lanzar dado [Espacio]' : 'Último dado';
        const faceKey = String(shownDice ?? 'ready');
        if (diceBtn.dataset.faceKey !== faceKey) {
          diceBtn.dataset.faceKey = faceKey;
          diceBtn.innerHTML = createDiceFaceSVG(shownDice);
        }
      }
    });
  }

  _startTurnTimerBar(teamId) {
    this._turnStartAt = Date.now();
    this._syncTurnTimerBar(teamId);
  }

  _syncTurnTimerBar(teamId) {
    if (this._timerTween) this._timerTween.kill();
    const card = this._getHudCard(teamId);
    const fill = card?.querySelector('.pcard-timer-fill');
    if (!fill || !window.gsap || this.fx.prefersReduced) return;

    const elapsed = Math.max(0, Date.now() - (this._turnStartAt || Date.now()));
    const remainingMs = Math.max(0, TURN_TIMEOUT_MS - elapsed);
    const startFrac = remainingMs / TURN_TIMEOUT_MS;

    this._timerTween = window.gsap.fromTo(
      fill,
      { scaleX: startFrac },
      { scaleX: 0, duration: remainingMs / 1000, ease: 'none' }
    );
  }

  _highlightSelectableTokens(state) {
    this._clearSelectableTokens();
    if (state.phase !== 'choosing_token' || !this._isMyTurn(state)) return;

    state.validTokens.forEach((idx) => {
      const el = this.tokenEls.get(`${state.currentTeam}-${idx}`);
      if (el) {
        el.classList.add('is-selectable');
        el.style.zIndex = '70';
      }
    });
  }

  _clearSelectableTokens() {
    this.tokenEls.forEach((el) => el.classList.remove('is-selectable'));
  }

  _showTargetPreview(teamId, tokenIndex) {
    const state = this.adapter.getState();
    if (!state || state.phase !== 'choosing_token' || state.currentTeam !== teamId) return;
    if (!state.validTokens.includes(tokenIndex)) return;

    const cur = state.players[teamId].tokens[tokenIndex];
    const next = cur === -1 ? 0 : cur + state.diceValue;
    if (next === MAX_PROGRESS) return;

    const [col, row] = getTokenCoords(teamId, tokenIndex, next);
    const cellEl = this.cellEls.get(`${col},${row}`);
    if (!cellEl) return;

    const box = this._getLocalBox(cellEl);
    this.el.targetPreview.style.width = `${box.w}px`;
    this.el.targetPreview.style.height = `${box.h}px`;
    this.el.targetPreview.style.transform = `translate3d(${box.x}px, ${box.y}px, 0)`;
    this.el.targetPreview.classList.add('is-visible');
  }

  _hideTargetPreview() {
    this.el.targetPreview.classList.remove('is-visible');
  }

  _renderRoomSlotHTML(tid, name, stateText, isFilled, avatar) {
    const t = TEAMS[tid];
    const safeAvatar = isValidAvatar(avatar) ? avatar : null;
    const badge = safeAvatar
      ? `<img class="room-slot-avatar" src="${safeAvatar}" alt="" style="border-color:${t.color}">`
      : `<span class="room-slot-dot" style="background:${t.color}"></span>`;
    return `
      <div class="room-slot ${isFilled ? 'is-filled' : ''}" data-team="${tid}">
        ${badge}
        <div class="room-slot-meta">
          <span class="room-slot-name">${escapeHtml(name)}</span>
          <span class="room-slot-state">${escapeHtml(stateText)}</span>
        </div>
      </div>
    `;
  }

  _loadSavedProfile() {
    try {
      const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved && typeof saved.name === 'string' && saved.name.trim()) {
        this.lobbyConfig.playerName = saved.name.trim().slice(0, 12);
        if (this.el.inputPlayerName) this.el.inputPlayerName.value = this.lobbyConfig.playerName;
      }
      if (saved && isValidAvatar(saved.avatar)) {
        this.lobbyConfig.playerAvatar = saved.avatar;
      }
    } catch (_) {
      // Ignore storage errors (private browsing / quota)
    }
  }

  _saveProfile() {
    try {
      localStorage.setItem(
        PROFILE_STORAGE_KEY,
        JSON.stringify({
          name: this.lobbyConfig.playerName,
          avatar: this.lobbyConfig.playerAvatar,
        })
      );
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  _renderAvatarPicker() {
    const preview = this.el.avatarPickerPreview;
    const clearBtn = this.el.btnClearAvatar;
    if (!preview) return;
    const safeAvatar = isValidAvatar(this.lobbyConfig.playerAvatar) ? this.lobbyConfig.playerAvatar : null;
    this.el.btnPickAvatar?.classList.toggle('has-photo', Boolean(safeAvatar));
    if (clearBtn) clearBtn.hidden = !safeAvatar;

    if (safeAvatar) {
      const img = document.createElement('img');
      img.className = 'avatar-picker-img';
      img.alt = 'Tu foto de perfil';
      img.src = safeAvatar;
      preview.replaceChildren(img);
    } else {
      const team = TEAMS[this.lobbyConfig.playerTeam] || TEAMS[0];
      preview.innerHTML = createPawnStickerSVG({
        color: team.color,
        shade: team.shade,
        highlight: team.highlight,
        idSuffix: 'avatar-picker',
      });
    }
  }

  async _compressAvatarFile(file) {
    if (!file.type || !file.type.startsWith('image/')) {
      throw new Error('Selecciona un archivo de imagen válido');
    }
    if (file.size > 10 * 1024 * 1024) {
      throw new Error('La imagen supera el máximo de 10 MB');
    }

    const bitmap = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('No se pudo leer la imagen'));
      reader.onload = () => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Imagen dañada o no soportada'));
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });

    const size = 96;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const srcW = bitmap.naturalWidth || bitmap.width;
    const srcH = bitmap.naturalHeight || bitmap.height;
    const crop = Math.min(srcW, srcH);
    const sx = (srcW - crop) / 2;
    const sy = (srcH - crop) / 2;
    ctx.drawImage(bitmap, sx, sy, crop, crop, 0, 0, size, size);

    let out = canvas.toDataURL('image/webp', 0.78);
    if (!out.startsWith('data:image/webp') || out.length > 18000) {
      out = canvas.toDataURL('image/jpeg', 0.78);
    }
    if (out.length > 20000) {
      out = canvas.toDataURL('image/jpeg', 0.58);
    }
    if (!isValidAvatar(out)) {
      throw new Error('No se pudo comprimir la foto');
    }
    return out;
  }

  _renderRoomSlots() {
    const { playerCount, playerTeam, playerName, playerAvatar } = this.lobbyConfig;
    let activeTeams;
    if (playerCount === 2) {
      activeTeams = [playerTeam, (playerTeam + 2) % 4];
    } else if (playerCount === 3) {
      activeTeams = [playerTeam, (playerTeam + 1) % 4, (playerTeam + 2) % 4];
    } else {
      activeTeams = [0, 1, 2, 3];
    }

    this.el.roomSlots.innerHTML = activeTeams
      .map((tid) => {
        const t = TEAMS[tid];
        const isMe = tid === playerTeam;
        return this._renderRoomSlotHTML(
          tid,
          isMe ? playerName : `Libre (${t.name})`,
          isMe ? 'Anfitrión · Listo' : 'Esperando jugador...',
          isMe,
          isMe ? playerAvatar : null
        );
      })
      .join('');
  }

  _setActiveThemeColor(teamId) {
    const team = TEAMS[teamId] || TEAMS[0];
    document.documentElement.style.setProperty('--active-team', team.color);
    document.documentElement.style.setProperty('--active-team-ink', team.ink);
  }

  _syncSoundButtons() {
    const on = this.sfx.enabled;
    const iconSvg = on ? UI_ICONS.soundOn : UI_ICONS.soundOff;
    document.querySelectorAll('[data-ico="sound"]').forEach((el) => {
      el.innerHTML = iconSvg;
    });
    const lbl = this.el.btnLobbySound?.querySelector('.pill-label');
    if (lbl) lbl.textContent = on ? 'Sonido' : 'Silencio';
    this.el.btnGameSound?.classList.toggle('is-muted', !on);
  }

  _toggleFxLevel() {
    this.sfx.uiClick();
    const next = this.fx.fxLevel === 'full' ? 'soft' : 'full';
    this.fx.setFxLevel(next);
    this._syncFxButton();
    this.toast(next === 'full' ? 'FX Full activado' : 'FX Suave activado (rendimiento)');
  }

  _syncFxButton() {
    const isSoft = this.fx.fxLevel === 'soft';
    const text = isSoft ? 'FX Suave' : 'FX Full';
    [this.el.btnLobbyFx, this.el.btnToggleFx].forEach((btn) => {
      if (!btn) return;
      btn.classList.toggle('is-alt', isSoft);
      const lbl = btn.querySelector('.pill-label');
      if (lbl) lbl.textContent = text;
    });
  }

  _syncModalScrollLock() {
    const anyOpen = Boolean(document.querySelector('.modal-backdrop.is-open'));
    document.documentElement.classList.toggle('has-modal-open', anyOpen);
    document.body.classList.toggle('has-modal-open', anyOpen);
  }

  _openModal(modalEl) {
    this._toggleEmotePopover(false);
    this._toggleChatPopover(false);
    this._toggleControlPopover(false);
    this._toggleInteractPopover(false);
    modalEl.hidden = false;
    void modalEl.offsetWidth;
    modalEl.classList.add('is-open');
    this._syncModalScrollLock();
  }

  _closeModal(modalEl) {
    if (!modalEl || modalEl.hidden) return;
    modalEl.classList.remove('is-open');
    this._syncModalScrollLock();
    if (modalEl === this.el.modalOnline) {
      this.onlineAdapter?.pausePolling();
    }
    setTimeout(() => {
      if (!modalEl.classList.contains('is-open')) modalEl.hidden = true;
    }, 220);
  }

  async _copyText(text) {
    if (navigator.clipboard?.writeText && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (_) {
        // Fall through to execCommand fallback for mobile/WebView restrictions
      }
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:0;left:-9999px;font-size:16px;opacity:0;';
      document.body.appendChild(ta);
      ta.focus({ preventScroll: true });
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy');
      ta.remove();
      return Boolean(ok);
    } catch (_) {
      return false;
    }
  }

  toast(message) {
    const item = document.createElement('div');
    item.className = 'toast-item';
    item.textContent = message;
    this.el.toastStack.appendChild(item);

    requestAnimationFrame(() => item.classList.add('is-visible'));
    setTimeout(() => {
      item.classList.remove('is-visible');
      setTimeout(() => item.remove(), 200);
    }, 2200);
  }

  _generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let suffix = '';
    for (let i = 0; i < 4; i++) {
      suffix += chars[Math.floor(Math.random() * chars.length)];
    }
    return `LDC-${suffix}`;
  }
}
