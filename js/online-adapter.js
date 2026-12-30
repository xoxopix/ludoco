/**
 * LUDOCO — Real Multiplayer Online Adapter (PHP + MySQL Polling, InfinityFree-Safe)
 * Implements the exact same event/method contract as LocalGameAdapter so UI & GSAP FX
 * run identically for local and online matches.
 */

import { MAIN_TRACK, MAX_PROGRESS, SAFE_TRACK_INDICES, progressToTrackIndex } from './config.js';

const API_URL = 'api/index.php';
const POLL_RIVAL_MS = 750;
const POLL_IDLE_MS = 1400;
const POLL_HIDDEN_MS = 3000;

export class OnlineGameAdapter {
  constructor() {
    this.listeners = new Map();
    this.state = null;
    this.roomCode = null;
    this.playerToken = null;
    this.myTeamId = 0;
    this.isHost = false;

    this._version = 0;
    this._lastSeq = 0;
    this._sessionSeq = 0;
    this._pollTimer = null;
    this._polling = false;
    this._pollPaused = false;
    this._pollAbort = null;
    this._inFlightAction = false;

    this._queue = [];
    this._draining = false;
    this._waitingAnim = null; // 'dice' | 'move' | null
    this._forfeitTimer = null;
    this._seenSeqs = new Set();
    this._seenSocialSeqs = new Set();

    this._onWakeSync = () => {
      if (!document.hidden && this.roomCode && !this._pollPaused) {
        // Abort any socket left hanging by mobile OS sleep/screen lock and immediately sync live state
        if (this._pollAbort) {
          this._pollAbort.abort();
          this._pollAbort = null;
          this._polling = false;
        }
        if (!this._polling) this._pollOnce();
      }
    };
    document.addEventListener('visibilitychange', this._onWakeSync);
    window.addEventListener('focus', this._onWakeSync);
  }

  on(event, handler) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(handler);
    return () => this.listeners.get(event)?.delete(handler);
  }

  _emit(event, payload) {
    const set = this.listeners.get(event);
    if (!set) return;
    set.forEach((fn) => fn(payload));
  }

  getState() {
    return this.state;
  }

  getSessionSeq() {
    return this._sessionSeq;
  }

  async _api(action, body = null, query = {}, extraHeaders = {}, externalCtrl = null) {
    const qs = new URLSearchParams({ action, ...query }).toString();
    const ctrl = externalCtrl || (typeof AbortController !== 'undefined' ? new AbortController() : null);
    const timeoutId = ctrl ? setTimeout(() => ctrl.abort(), 8500) : null;
    const opts = body !== null
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...extraHeaders },
          body: JSON.stringify(body),
          credentials: 'same-origin',
          ...(ctrl ? { signal: ctrl.signal } : {}),
        }
      : {
          method: 'GET',
          headers: { ...extraHeaders },
          credentials: 'same-origin',
          ...(ctrl ? { signal: ctrl.signal } : {}),
        };

    try {
      const res = await fetch(`${API_URL}?${qs}`, opts);
      const data = await res.json().catch(() => ({ ok: false, error: 'Respuesta inválida del servidor' }));
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `Error HTTP ${res.status}`);
      }
      return data;
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }

  /* ========================================================================
     Room Lifecycle (Create / Update / Join / Start / Rematch / Leave)
     ======================================================================== */

  async createRoom({ playerName, playerAvatar = null, playerCount, playerTeam, powerMode, fillBots = true, code = null }) {
    const data = await this._api('create', { playerName, playerAvatar, playerCount, playerTeam, powerMode, fillBots, code });
    this._stopPolling();
    this._resetQueue();
    this._adoptSession(data);
    this._startPolling();
    return data;
  }

  async updateRoom({ powerMode, fillBots, playerCount, playerName, playerAvatar }) {
    if (!this.roomCode || !this.playerToken || !this.isHost) return null;
    const payload = { code: this.roomCode, token: this.playerToken };
    if (powerMode !== undefined) payload.powerMode = powerMode;
    if (fillBots !== undefined) payload.fillBots = fillBots;
    if (playerCount !== undefined) payload.playerCount = playerCount;
    if (playerName !== undefined) payload.playerName = playerName;
    if (playerAvatar !== undefined) payload.playerAvatar = playerAvatar;
    const data = await this._api('update_room', payload);
    this._version = data.version;
    this._lastSeq = Math.max(this._lastSeq, data.lastSeq || 0);
    this.state = this._normalizeState(data.state);
    this._emit('room:update', this.state);
    return data;
  }

  async joinRoom({ code, playerName, playerAvatar = null, playerTeam }) {
    const prevCode = this.roomCode;
    const prevToken = this.playerToken;
    const data = await this._api('join', { code, playerName, playerAvatar, playerTeam });
    if (prevCode && prevToken && prevCode !== data.code) {
      fetch(`${API_URL}?action=leave`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: prevCode, token: prevToken }),
        keepalive: true,
        credentials: 'same-origin',
      }).catch(() => {});
    }
    this._stopPolling();
    this._resetQueue();
    this._adoptSession(data);
    this._startPolling();
    return data;
  }

  async startOnlineMatch() {
    if (!this.roomCode || !this.playerToken || !this.isHost) return null;
    const data = await this._api('start', { code: this.roomCode, token: this.playerToken });
    this._version = data.version;
    if (data.events) this._enqueueEvents(data.events);
    return data;
  }

  async markRematchReady() {
    if (!this.roomCode || !this.playerToken) return null;
    const data = await this._api('rematch_ready', { code: this.roomCode, token: this.playerToken });
    this._version = data.version;
    if (data.events) this._enqueueEvents(data.events);
    return data;
  }

  async startOnlineRematch() {
    if (!this.roomCode || !this.playerToken || !this.isHost) return null;
    const data = await this._api('rematch_start', { code: this.roomCode, token: this.playerToken });
    this._version = data.version;
    if (data.events) this._enqueueEvents(data.events);
    return data;
  }

  leaveRoom() {
    if (this.roomCode && this.playerToken) {
      fetch(`${API_URL}?action=leave`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: this.roomCode, token: this.playerToken }),
        keepalive: true,
        credentials: 'same-origin',
      }).catch(() => {});
    }
    this.destroy();
  }

  destroy() {
    this._sessionSeq += 1;
    this._pollPaused = false;
    this._stopPolling();
    this._resetQueue();
    this.state = null;
    this.roomCode = null;
    this.playerToken = null;
    this.isHost = false;
    this._version = 0;
    this._lastSeq = 0;
    this._inFlightAction = false;
  }

  _adoptSession(data) {
    this._pollPaused = false;
    this.roomCode = data.code;
    this.playerToken = data.playerToken;
    this.myTeamId = data.teamId;
    this.isHost = Boolean(data.isHost);
    this._version = data.version || 1;
    this._lastSeq = data.lastSeq || 0;
    this.state = this._normalizeState(data.state);
  }

  _normalizeState(raw) {
    if (!raw) return null;
    if (typeof raw.hostTeam === 'number') {
      this.isHost = raw.hostTeam === this.myTeamId;
    }
    return {
      ...raw,
      mode: 'online',
      playerTeam: this.myTeamId,
      sessionSeq: this._sessionSeq,
      powerTiles: raw.powerTiles && typeof raw.powerTiles === 'object' ? raw.powerTiles : {},
    };
  }

  /* ========================================================================
     Smart Polling Loop (InfinityFree Entry-Process Safe)
     ======================================================================== */

  _nextPollDelay() {
    if (document.hidden) return POLL_HIDDEN_MS;
    const st = this.state;
    if (st && st.status === 'playing' && st.phase !== 'finished' && st.currentTeam !== this.myTeamId) {
      return POLL_RIVAL_MS;
    }
    return POLL_IDLE_MS;
  }

  pausePolling() {
    if (!this.roomCode || !this.isHost || this.state?.status !== 'waiting') return;
    this._pollPaused = true;
    this._stopPolling();
  }

  resumePolling() {
    if (!this._pollPaused) return;
    this._pollPaused = false;
    if (this.roomCode && !this._polling) {
      this._pollOnce();
    }
  }

  _startPolling() {
    this._pollPaused = false;
    this._stopPolling();
    this._scheduleNextPoll(this._nextPollDelay());
  }

  _stopPolling() {
    if (this._pollTimer) {
      clearTimeout(this._pollTimer);
      this._pollTimer = null;
    }
    if (this._pollAbort) {
      this._pollAbort.abort();
      this._pollAbort = null;
    }
    this._polling = false;
  }

  _scheduleNextPoll(delayMs) {
    if (!this.roomCode || this._pollPaused) return;
    if (this._pollTimer) clearTimeout(this._pollTimer);
    this._pollTimer = setTimeout(() => this._pollOnce(), delayMs);
  }

  async _pollOnce() {
    if (!this.roomCode || this._polling || this._pollPaused) return;
    if (this._pollTimer) {
      clearTimeout(this._pollTimer);
      this._pollTimer = null;
    }
    this._polling = true;
    const code = this.roomCode;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this._pollAbort = ctrl;
    try {
      const data = await this._api(
        'poll',
        null,
        {
          code,
          since: String(this._lastSeq),
          v: String(this._version),
        },
        this.playerToken ? { 'X-Player-Token': this.playerToken } : {},
        ctrl
      );
      if (this.roomCode !== code) return;
      this._version = data.version ?? this._version;
      if (!data.unchanged) {
        if (data.events && data.events.length >= 15 && data.state && (this.state?.status === 'playing' || data.state.status === 'playing')) {
          // Fast-sync after long tab sleep so the client jumps directly to live state instead of replaying minutes of stale hops
          const wasWaiting = this.state?.status === 'waiting';
          this._resetQueue();
          this._lastSeq = data.lastSeq ?? this._lastSeq;
          this.state = this._normalizeState(data.state);
          if (wasWaiting && this.state.status === 'playing') {
            this._sessionSeq += 1;
            this.state = this._normalizeState(data.state);
            this._emit('match:start', this.state);
          }
          if (this.state.status === 'finished') {
            this._emit('match:victory', {
              winnerTeam: this.state.winner,
              rankings: this.state.rankings || [],
              state: this.state,
            });
          } else {
            this._emit('turn:change', {
              teamId: this.state.currentTeam,
              isBonus: false,
              state: this.state,
            });
            this._emit('state:update', this.state);
          }
        } else if (data.events && data.events.length > 0) {
          this._enqueueEvents(data.events, true);
        } else if (data.state && (this.state?.status === 'waiting' || this.state?.status === 'finished')) {
          this.state = this._normalizeState(data.state);
          this._emit('room:update', this.state);
        }
      }
    } catch (_) {
      // Transient network hiccup — retry on next tick silently
    } finally {
      if (this._pollAbort === ctrl) {
        this._pollAbort = null;
        this._polling = false;
        if (this.roomCode === code) {
          this._scheduleNextPoll(this._nextPollDelay());
        }
      }
    }
  }

  /* ========================================================================
     Sequential Event Queue (Preserves Exact GSAP Dice -> Hop -> Turn Order)
     ======================================================================== */

  _resetQueue() {
    this._queue = [];
    this._draining = false;
    this._waitingAnim = null;
    this._seenSeqs.clear();
    this._seenSocialSeqs.clear();
    if (this._forfeitTimer) {
      clearTimeout(this._forfeitTimer);
      this._forfeitTimer = null;
    }
  }

  _dispatchSocialEvents(events) {
    for (const ev of events) {
      if (typeof ev.seq === 'number') {
        if (this._seenSocialSeqs.has(ev.seq)) continue;
        this._seenSocialSeqs.add(ev.seq);
      }
      this._emit(ev.type, ev.payload);
    }
  }

  _enqueueEvents(events, fromPoll = false) {
    // If a POST response jumps ahead of unseen server events (gap), fetch missing events in strict order
    // via poll instead of applying newer states out-of-order (prevents pawn jump-forward/jump-back glitches!)
    if (!fromPoll) {
      const firstGameplay = events.find(
        (ev) => ev.type !== 'interact:received' && ev.type !== 'emote:received' && ev.type !== 'chat:received' && typeof ev.seq === 'number'
      );
      if (firstGameplay && firstGameplay.seq > this._lastSeq + 1) {
        if (!this._polling) this._pollOnce();
        else this._scheduleNextPoll(60);
        return false;
      }
    }

    for (const ev of events) {
      const isSocial = ev.type === 'interact:received' || ev.type === 'emote:received' || ev.type === 'chat:received';
      if (typeof ev.seq === 'number') {
        if (ev.seq <= this._lastSeq || this._seenSeqs.has(ev.seq)) continue;
        this._lastSeq = ev.seq;
      }
      // Social FX never mutate board state — play immediately without waiting behind dice/hop animations
      if (isSocial) {
        if (typeof ev.seq === 'number' && this._seenSocialSeqs.has(ev.seq)) continue;
        if (typeof ev.seq === 'number') this._seenSocialSeqs.add(ev.seq);
        this._emit(ev.type, ev.payload);
        continue;
      }
      this._queue.push(ev);
    }
    if (!this._draining) this._drainQueue();
    return true;
  }

  _drainQueue() {
    if (this._waitingAnim || this._forfeitTimer) return;
    this._draining = true;

    while (this._queue.length > 0 && !this._waitingAnim && !this._forfeitTimer) {
      const ev = this._queue.shift();
      this._dispatchServerEvent(ev);
    }

    this._draining = false;
  }

  _dispatchServerEvent(ev) {
    const { type, payload } = ev;

    if (type === 'room:update') {
      this.state = this._normalizeState(payload);
      this._emit('room:update', this.state);
      if (this.state.status === 'playing') {
        this._emit('state:update', this.state);
      }
      return;
    }

    if (type === 'match:start') {
      this._sessionSeq += 1;
      this.state = this._normalizeState(payload);
      this._waitingAnim = 'start';
      this._emit('match:start', this.state);
      return;
    }

    if (type === 'turn:change') {
      this.state = this._normalizeState(payload.state);
      this._emit('turn:change', {
        teamId: payload.teamId,
        isBonus: Boolean(payload.isBonus),
        state: this.state,
      });
      return;
    }

    if (type === 'power:activated') {
      this.state = this._normalizeState(payload.state);
      this._emit('power:activated', {
        ...payload,
        state: this.state,
      });
      this._emit('state:update', this.state);
      return;
    }

    if (type === 'autoplay:change') {
      this.state = this._normalizeState(payload.state);
      if (payload.teamId === this.myTeamId) {
        this._emit('autoplay:change', { teamId: payload.teamId, active: Boolean(payload.active) });
      }
      this._emit('state:update', this.state);
      return;
    }

    if (type === 'dice:rolled') {
      const nextState = this._normalizeState(payload.state);
      nextState.phase = 'rolling';
      this.state = nextState;
      this._waitingAnim = 'dice';
      this._pendingDiceState = this._normalizeState(payload.state);
      this._emit('dice:rolled', {
        sessionSeq: this._sessionSeq,
        teamId: payload.teamId,
        value: payload.value,
        steps: payload.steps,
        isDouble: Boolean(payload.isDouble),
        isControlled: Boolean(payload.isControlled),
        validTokens: payload.validTokens || [],
        isTripleSix: Boolean(payload.isTripleSix),
        state: this.state,
      });
      return;
    }

    if (type === 'turn:forfeit') {
      this._emit('turn:forfeit', payload);
      const seq = this._sessionSeq;
      this._forfeitTimer = setTimeout(() => {
        this._forfeitTimer = null;
        if (seq !== this._sessionSeq) return;
        this._drainQueue();
      }, 640);
      return;
    }

    if (type === 'token:moved') {
      const nextState = this._normalizeState(payload.state);
      nextState.phase = 'animating';
      this.state = nextState;
      this._waitingAnim = 'move';
      this._emit('token:moved', {
        ...payload,
        sessionSeq: this._sessionSeq,
        state: this.state,
      });
      return;
    }

    if (type === 'player:ranked') {
      this.state = this._normalizeState(payload.state);
      this._emit('player:ranked', {
        teamId: payload.teamId,
        rank: payload.rank,
        state: this.state,
      });
      return;
    }

    if (type === 'player:left') {
      this.state = this._normalizeState(payload.state);
      this._emit('player:left', {
        teamId: payload.teamId,
        name: payload.name,
        state: this.state,
      });
      return;
    }

    if (type === 'match:victory') {
      this.state = this._normalizeState(payload.state);
      this._emit('match:victory', {
        winnerTeam: payload.winnerTeam,
        rankings: payload.rankings,
        reason: payload.reason || null,
        state: this.state,
      });
      return;
    }

    if (type === 'rematch:update') {
      this.state = this._normalizeState(payload.state);
      this._emit('rematch:update', {
        rematchReady: payload.rematchReady || [],
        state: this.state,
      });
      return;
    }

    if (type === 'emote:received') {
      this._emit('emote:received', payload);
      return;
    }

    if (type === 'chat:received') {
      this._emit('chat:received', payload);
      return;
    }

    if (type === 'interact:received') {
      this._emit('interact:received', payload);
    }
  }

  completeStartTransition(sessionSeq) {
    if (sessionSeq !== this._sessionSeq || this._waitingAnim !== 'start') return;
    this._waitingAnim = null;
    this._drainQueue();
  }

  completeDiceAnimation(sessionSeq) {
    if (sessionSeq !== this._sessionSeq || this._waitingAnim !== 'dice') return;
    this._waitingAnim = null;
    if (this._pendingDiceState) {
      this.state = this._pendingDiceState;
      this._pendingDiceState = null;
    }
    if (this._queue.length === 0 && this.state && this.state.phase === 'choosing_token') {
      this._emit('state:update', this.state);
    }
    this._drainQueue();
  }

  completeMoveAnimation({ sessionSeq }) {
    if (sessionSeq !== this._sessionSeq || this._waitingAnim !== 'move') return;
    this._waitingAnim = null;
    this._drainQueue();
  }

  /* ========================================================================
     In-Game Player Actions (Authenticated to PHP Server)
     ======================================================================== */

  async _sendAction(action, extra = {}) {
    if (!this.roomCode || !this.playerToken || this._inFlightAction) return false;
    this._inFlightAction = true;
    try {
      const data = await this._api(action, {
        code: this.roomCode,
        token: this.playerToken,
        ...extra,
      });
      const accepted = data.events ? this._enqueueEvents(data.events) : true;
      if (accepted) this._version = data.version ?? this._version;
      return true;
    } catch (_) {
      // Re-light UI controls cleanly if a transient network error rejected the action
      if (this.state) this._emit('state:update', this.state);
      return false;
    } finally {
      this._inFlightAction = false;
    }
  }

  rollDice() {
    if (!this.state || this.state.phase !== 'waiting_roll' || this.state.currentTeam !== this.myTeamId) return false;
    if (this._waitingAnim || this._inFlightAction) return false;
    this._sendAction('roll');
    return true;
  }

  moveToken(tokenIndex) {
    if (!this.state || this.state.phase !== 'choosing_token' || this.state.currentTeam !== this.myTeamId) return false;
    if (this._waitingAnim || this._inFlightAction) return false;
    if (!this.state.validTokens.includes(tokenIndex)) return false;
    this._sendAction('move', { tokenIndex });
    return true;
  }

  setAutoPlay(teamId, active) {
    if (!this.state || teamId !== this.myTeamId) return;
    this._sendAction('autoplay', { active: Boolean(active) });
  }

  toggleDoublePower(teamId) {
    if (!this.state || !this.state.powerMode || this.state.phase !== 'waiting_roll' || this._waitingAnim || this._inFlightAction) return false;
    if (teamId !== this.myTeamId || this.state.currentTeam !== this.myTeamId) return false;
    const p = this.state.players[this.myTeamId];
    if (!this.state.armedDouble && (!p || !p.tokens.some((t) => t >= 0 && t < MAX_PROGRESS))) return false;
    this._sendAction('power', { power: 'double' });
    return true;
  }

  activateShieldPower(teamId) {
    if (!this.state || !this.state.powerMode || this.state.phase !== 'waiting_roll' || this._waitingAnim || this._inFlightAction) return false;
    if (teamId !== this.myTeamId || this.state.currentTeam !== this.myTeamId) return false;
    this._sendAction('power', { power: 'shield' });
    return true;
  }

  useControlPower(face) {
    if (!this.state || !this.state.powerMode || this.state.phase !== 'waiting_roll' || this._waitingAnim || this._inFlightAction) return false;
    if (this.state.currentTeam !== this.myTeamId) return false;
    const picked = Number(face);
    const p = this.state.players[this.myTeamId];
    if (!p || (p.powers?.control || 0) <= 0 || !Number.isInteger(picked) || picked < 1 || picked > 6) return false;
    const isDouble = Boolean(this.state.armedDouble && (p.powers?.double || 0) > 0);
    const steps = isDouble ? picked * 2 : picked;
    if (this.getValidTokens(this.myTeamId, steps, picked, isDouble).length === 0) return false;
    this._sendAction('power', { power: 'control', face: picked });
    return true;
  }

  sendEmote(emoteId, label) {
    if (!this.roomCode || !this.playerToken) return;
    // Dispatch social FX immediately without advancing _lastSeq past unseen gameplay events
    this._api('emote', { code: this.roomCode, token: this.playerToken, emoteId, label })
      .then((d) => {
        if (d.events) this._dispatchSocialEvents(d.events);
      })
      .catch(() => {});
  }

  sendChat(rawText) {
    const text = String(rawText || '').trim().slice(0, 60);
    if (!text || !this.roomCode || !this.playerToken) return false;
    this._api('chat', { code: this.roomCode, token: this.playerToken, text })
      .then((d) => {
        if (d.events) this._dispatchSocialEvents(d.events);
      })
      .catch(() => {});
    return true;
  }

  sendInteraction(targetTeam, itemId) {
    if (!this.roomCode || !this.playerToken) return false;
    if (targetTeam === this.myTeamId) return false;
    this._api('interact', { code: this.roomCode, token: this.playerToken, targetTeam, itemId })
      .then((d) => {
        if (d.events) this._dispatchSocialEvents(d.events);
      })
      .catch(() => {});
    return true;
  }

  /* ========================================================================
     Shared Pure Board-Query Helpers (Mirrors LocalGameAdapter)
     ======================================================================== */

  getValidTokens(teamId, steps, face = steps, isDouble = false) {
    if (!this.state) return [];
    const player = this.state.players[teamId];
    if (!player || !player.enabled || this.state.rankings.includes(teamId)) return [];
    const valid = [];
    player.tokens.forEach((prog, idx) => {
      if (prog === -1 && face === 6 && !isDouble) {
        valid.push(idx);
      } else if (prog >= 0 && prog + steps <= MAX_PROGRESS) {
        valid.push(idx);
      }
    });
    return valid;
  }

  getCaptureOpportunities(teamId, validTokens, steps) {
    const attackerTokens = new Set();
    const targetCells = [];
    const seenTrack = new Set();
    if (!this.state || !steps) return { attackerTokens, targetCells };

    const player = this.state.players[teamId];
    validTokens.forEach((tokenIdx) => {
      const cur = player.tokens[tokenIdx];
      const next = cur === -1 ? 0 : cur + steps;
      const trackIdx = progressToTrackIndex(teamId, next);
      if (trackIdx === null || SAFE_TRACK_INDICES.has(trackIdx)) return;

      const hasVulnerableEnemy = this.state.players.some(
        (o) =>
          o.enabled &&
          o.teamId !== teamId &&
          !o.shieldActive &&
          o.tokens.some((p) => progressToTrackIndex(o.teamId, p) === trackIdx)
      );

      if (hasVulnerableEnemy) {
        attackerTokens.add(tokenIdx);
        if (!seenTrack.has(trackIdx)) {
          seenTrack.add(trackIdx);
          const [col, row] = MAIN_TRACK[trackIdx];
          targetCells.push({ col, row, trackIdx });
        }
      }
    });

    return { attackerTokens, targetCells };
  }
}
