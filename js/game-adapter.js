/**
 * LUDOCO — Decoupled Game State Adapter (Local + Bot Demo, Backend-Ready)
 *
 * Match Finish Rules:
 * - 2P: Match ends when 1st place finishes all 4 pawns.
 * - 3P / 4P: When 1st place finishes all 4 pawns, emits 'player:ranked' (rank 1)
 *   and match CONTINUES skipping finished players until 2nd place finishes all 4.
 *   Once 2nd place finishes, match ends and 3rd/4th are ranked by finished pawn count
 *   (tie-breaker: total board progress).
 */

import {
  MAIN_TRACK,
  MAX_PROGRESS,
  POWER_POOL,
  SAFE_TRACK_INDICES,
  TEAMS,
  progressToTrackIndex,
} from './config.js';

function shuffle(arr) {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export const TURN_TIMEOUT_MS = 15000;

export class LocalGameAdapter {
  constructor() {
    this.listeners = new Map();
    this.timers = new Set();
    this._turnTimeoutId = null;
    this.state = null;
    this._busy = false;
    this._sessionSeq = 0;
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

  _schedule(fn, ms) {
    const seq = this._sessionSeq;
    const id = setTimeout(() => {
      this.timers.delete(id);
      if (seq !== this._sessionSeq || !this.state) return;
      fn();
    }, ms);
    this.timers.add(id);
    return id;
  }

  _clearTurnTimeout() {
    if (this._turnTimeoutId) {
      clearTimeout(this._turnTimeoutId);
      this._turnTimeoutId = null;
    }
  }

  /**
   * Completely tear down current match: clears state, timers, and invalidates in-flight callbacks.
   */
  destroy() {
    this._sessionSeq += 1;
    this._clearTurnTimeout();
    this.timers.forEach((id) => clearTimeout(id));
    this.timers.clear();
    this._busy = false;
    this.state = null;
  }

  getState() {
    return this.state;
  }

  getSessionSeq() {
    return this._sessionSeq;
  }

  startMatch({
    mode = 'bots',
    playerCount = 4,
    playerTeam = 0,
    playerName = 'Player 01',
    playerAvatar = null,
    roomCode = null,
    powerMode = false,
  }) {
    this.destroy();

    let activeTeams;
    if (playerCount === 2) {
      activeTeams = [playerTeam, (playerTeam + 2) % 4];
    } else if (playerCount === 3) {
      activeTeams = [playerTeam, (playerTeam + 1) % 4, (playerTeam + 2) % 4];
    } else {
      activeTeams = [0, 1, 2, 3];
    }

    const players = TEAMS.map((team) => {
      const enabled = activeTeams.includes(team.id);
      const isHuman = enabled && (mode === 'local' || team.id === playerTeam);
      const name =
        team.id === playerTeam
          ? (playerName || 'Player 01').trim()
          : mode === 'local'
            ? `P${team.id + 1} ${team.name}`
            : team.botName;

      return {
        teamId: team.id,
        name,
        avatar: team.id === playerTeam ? playerAvatar : null,
        enabled,
        isBot: enabled && !isHuman,
        autoPlay: false,
        tokens: [-1, -1, -1, -1],
        powers: { double: 0, shield: 0, control: 0 },
        shieldActive: false,
        captures: 0,
        sixes: 0,
        drySixTurns: 0,
        noMoveStreak: 0,
        wasCaptured: false,
      };
    });

    const isPowerMode = Boolean(powerMode && mode === 'online');

    this.state = {
      sessionSeq: this._sessionSeq,
      mode,
      powerMode: isPowerMode,
      powerTiles: isPowerMode ? this._generatePowerTiles() : {},
      armedDouble: false,
      playerCount,
      playerTeam,
      roomCode,
      activeTeams,
      players,
      rankings: [],
      currentTeam: playerTeam,
      phase: 'waiting_roll',
      diceFace: null,
      diceValue: null,
      isDoubleRoll: false,
      isTripleSix: false,
      validTokens: [],
      sixStreak: 0,
      turnNumber: 1,
      winner: null,
      _diceBags: {},
    };

    this._emit('match:start', this.state);
    this._emit('autoplay:change', { teamId: playerTeam, active: false });
    this._emit('turn:change', { teamId: this.state.currentTeam, state: this.state });
    this._scheduleTurnController();
  }

  /**
   * Equitable & random power placement: every 13-cell quadrant gets the exact same
   * 4 powers (+1, double, shield, control) placed on random non-safe cells.
   */
  _generatePowerTiles() {
    const tiles = {};
    for (let q = 0; q < 4; q++) {
      const start = q * 13;
      const candidates = [];
      for (let i = start; i < start + 13; i++) {
        if (!SAFE_TRACK_INDICES.has(i)) candidates.push(i);
      }
      const shuffled = shuffle(candidates);
      const chosen = [];
      // Prefer spaced-out cells first so powers never clump awkwardly
      for (const idx of shuffled) {
        if (chosen.length >= POWER_POOL.length) break;
        if (chosen.every((c) => Math.abs(c - idx) > 1)) chosen.push(idx);
      }
      for (const idx of shuffled) {
        if (chosen.length >= POWER_POOL.length) break;
        if (!chosen.includes(idx)) chosen.push(idx);
      }
      const types = shuffle(POWER_POOL);
      chosen.forEach((trackIdx, i) => {
        tiles[trackIdx] = types[i];
      });
    }
    return tiles;
  }

  _respawnPowerInQuadrant(quadrant, powerType, excludeTrackIdx) {
    if (!this.state || !this.state.powerMode) return null;
    const occupied = new Set();
    this.state.players.forEach((p) => {
      if (!p.enabled) return;
      p.tokens.forEach((prog) => {
        const ti = progressToTrackIndex(p.teamId, prog);
        if (ti !== null) occupied.add(ti);
      });
    });

    const start = quadrant * 13;
    const candidates = [];
    for (let i = start; i < start + 13; i++) {
      if (i === excludeTrackIdx) continue;
      if (SAFE_TRACK_INDICES.has(i)) continue;
      if (this.state.powerTiles[i]) continue;
      if (occupied.has(i)) continue;
      candidates.push(i);
    }
    if (candidates.length === 0) return null;
    const nextIdx = candidates[Math.floor(Math.random() * candidates.length)];
    this.state.powerTiles[nextIdx] = powerType;
    return nextIdx;
  }

  toggleDoublePower(teamId = null, isAutomated = false) {
    if (!this.state || !this.state.powerMode || this.state.phase !== 'waiting_roll' || this._busy) return false;
    const tid = teamId ?? this.state.currentTeam;
    if (tid !== this.state.currentTeam) return false;
    const player = this.state.players[tid];
    if (!player || player.powers.double <= 0) return false;
    const arming = !this.state.armedDouble;
    if (arming && !player.tokens.some((p) => p >= 0 && p < MAX_PROGRESS)) return false;
    if (!isAutomated && player.autoPlay) this.setAutoPlay(tid, false);

    this.state.armedDouble = arming;
    this._emit('power:activated', {
      teamId: tid,
      power: 'double',
      armed: this.state.armedDouble,
      state: this.state,
    });
    this._emit('state:update', this.state);
    return this.state.armedDouble;
  }

  activateShieldPower(teamId = null, isAutomated = false) {
    if (!this.state || !this.state.powerMode || this.state.phase !== 'waiting_roll' || this._busy) return false;
    const tid = teamId ?? this.state.currentTeam;
    if (tid !== this.state.currentTeam) return false;
    const player = this.state.players[tid];
    if (!player || player.powers.shield <= 0 || player.shieldActive) return false;
    if (!isAutomated && player.autoPlay) this.setAutoPlay(tid, false);

    player.powers.shield -= 1;
    player.shieldActive = true;
    this._emit('power:activated', {
      teamId: tid,
      power: 'shield',
      armed: true,
      state: this.state,
    });
    this._emit('state:update', this.state);
    return true;
  }

  useControlPower(face, isAutomated = false) {
    if (!this.state || !this.state.powerMode || this.state.phase !== 'waiting_roll' || this._busy) return false;
    const tid = this.state.currentTeam;
    const player = this.state.players[tid];
    const picked = Number(face);
    if (!player || player.powers.control <= 0 || !Number.isInteger(picked) || picked < 1 || picked > 6) {
      return false;
    }
    const isDouble = Boolean(this.state.armedDouble && player.powers.double > 0);
    const steps = isDouble ? picked * 2 : picked;
    if (this.getValidTokens(tid, steps, picked, isDouble).length === 0) {
      return false;
    }
    if (!isAutomated && player.autoPlay) this.setAutoPlay(tid, false);

    player.powers.control -= 1;
    this._emit('power:activated', {
      teamId: tid,
      power: 'control',
      face: picked,
      state: this.state,
    });
    return this.rollDice(isAutomated, picked);
  }

  setAutoPlay(teamId, active) {
    if (!this.state) return;
    const player = this.state.players[teamId];
    if (!player || player.isBot) return;
    if (player.autoPlay === active) return;

    player.autoPlay = active;
    const isVisibleToLocal = this.state.mode === 'local' || teamId === this.state.playerTeam;
    if (isVisibleToLocal) {
      this._emit('autoplay:change', { teamId, active });
    }
    this._emit('state:update', this.state);

    if (active && this.state.currentTeam === teamId) {
      this._triggerAutomatedAction();
    } else if (!active && this.state.currentTeam === teamId) {
      this._armHumanTimeout();
    }
  }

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

  /**
   * Symmetric balanced shuffle-bag + anti-frustration die — identical for all players (humans & bots).
   * Each player draws from a hidden 12-face bag (2x [1..6]) that refills at <=3 faces left so nobody can
   * card-count, preventing lopsided 1–3 droughts while keeping quick-start, home-lane & anti-6-spam rules.
   */
  _rollFairFace(teamId, isDouble = false) {
    const player = this.state?.players?.[teamId];
    if (!player) return Math.floor(Math.random() * 6) + 1;

    if (!this.state._diceBags) this.state._diceBags = {};
    let bag = this.state._diceBags[teamId];
    if (!Array.isArray(bag) || bag.length <= 3) {
      bag = [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6];
    }

    const weights = [0, 0, 0, 0, 0, 0, 0]; // 1-indexed
    for (const bf of bag) {
      if (bf >= 1 && bf <= 6) weights[bf] += 75;
    }

    let inBase = 0;
    let onBoard = 0;
    let onTrack = 0;
    let inHomeLane = 0;

    for (const prog of player.tokens) {
      if (prog === -1) {
        inBase += 1;
      } else if (prog < MAX_PROGRESS) {
        onBoard += 1;
        if (prog <= 50) onTrack += 1;
        else inHomeLane += 1;
      }
    }

    const sixStreak = this.state.sixStreak || 0;
    const drySix = player.drySixTurns || 0;
    const noMoves = player.noMoveStreak || 0;
    const mult = isDouble ? 2 : 1;

    let chosen = null;

    // 1. Damp consecutive 6 chains so nobody spams 6s back-to-back
    if (sixStreak >= 1) {
      weights[6] = Math.round(weights[6] * (sixStreak >= 2 ? 0.45 : 0.55));
    } else if (inBase > 0) {
      // 2. Quick start (0 out) with hard 4th-turn pity cap, & recovery ONLY after being captured
      if (onBoard === 0) {
        if (drySix >= 3) {
          chosen = 6;
        } else {
          weights[6] += 95 + drySix * 55;
        }
      } else if (onBoard === 1 && player.wasCaptured) {
        weights[6] += 48 + Math.min(drySix, 4) * 28;
      } else if (drySix >= 5) {
        weights[6] += Math.min((drySix - 4) * 20, 60);
      }
    }

    if (chosen === null) {
      // 3. Home-lane exact finish nudge (only when no active pawns remain on the main track)
      if (onTrack === 0 && inHomeLane > 0) {
        for (let f = 1; f <= 5; f += 1) {
          const steps = f * mult;
          if (player.tokens.some((prog) => prog >= 51 && prog < MAX_PROGRESS && prog + steps === MAX_PROGRESS)) {
            weights[f] += 48 + Math.min(noMoves, 3) * 24;
          }
        }
      }

      // 4. Anti-repeated-forfeit nudge: favor playable faces after consecutive no-move turns
      if (noMoves >= 1) {
        const bump = Math.min(noMoves, 3) * 25;
        for (let f = 1; f <= 6; f += 1) {
          if (f === 6 && sixStreak >= 1) continue;
          if (this.getValidTokens(teamId, f * mult, f, isDouble).length > 0) {
            weights[f] += bump;
          }
        }
      }

      let total = 0;
      for (let f = 1; f <= 6; f += 1) total += weights[f];
      if (total <= 0) {
        chosen = Math.floor(Math.random() * 6) + 1;
      } else {
        let pick = Math.random() * total;
        chosen = 6;
        for (let f = 1; f <= 6; f += 1) {
          pick -= weights[f];
          if (pick < 0) {
            chosen = f;
            break;
          }
        }
      }
    }

    // Consume one copy of the drawn face from this player's bag & refill when <=3 remain
    const pos = bag.indexOf(chosen);
    if (pos !== -1) bag.splice(pos, 1);
    if (bag.length <= 3) {
      bag = [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6];
    }
    this.state._diceBags[teamId] = bag;

    return chosen;
  }

  rollDice(isAutomated = false, forcedFace = null) {
    if (!this.state || this.state.phase !== 'waiting_roll' || this._busy) return false;
    this._clearTurnTimeout();

    const teamId = this.state.currentTeam;
    const player = this.state.players[teamId];
    if (!isAutomated && player.autoPlay) {
      this.setAutoPlay(teamId, false);
    }

    this._busy = true;
    this.state.phase = 'rolling';

    const isDouble = Boolean(this.state.powerMode && this.state.armedDouble && player.powers.double > 0);
    if (isDouble) {
      player.powers.double -= 1;
      this.state.armedDouble = false;
    }

    const face = forcedFace !== null ? forcedFace : this._rollFairFace(teamId, isDouble);

    const steps = isDouble ? face * 2 : face;
    this.state.diceFace = face;
    this.state.diceValue = steps;
    this.state.isDoubleRoll = isDouble;

    if (face === 6) {
      player.sixes += 1;
      this.state.sixStreak = forcedFace === null ? this.state.sixStreak + 1 : 0;
    } else {
      this.state.sixStreak = 0;
    }

    const isTripleSix = forcedFace === null && this.state.sixStreak >= 3;
    this.state.isTripleSix = isTripleSix;
    const validTokens = isTripleSix ? [] : this.getValidTokens(teamId, steps, face, isDouble);
    this.state.validTokens = validTokens;

    if (forcedFace === null) {
      const hasInBase = player.tokens.includes(-1);
      player.drySixTurns = face === 6 || !hasInBase ? 0 : (player.drySixTurns || 0) + 1;
      player.noMoveStreak = validTokens.length === 0 && !isTripleSix ? (player.noMoveStreak || 0) + 1 : 0;
    }

    this._emit('dice:rolled', {
      sessionSeq: this._sessionSeq,
      teamId,
      value: face,
      steps,
      isDouble,
      isControlled: forcedFace !== null,
      validTokens,
      isTripleSix,
      state: this.state,
    });

    return true;
  }

  completeDiceAnimation(sessionSeq) {
    if (!this.state || sessionSeq !== this._sessionSeq || this.state.phase !== 'rolling') return;
    this._busy = false;

    const { currentTeam, diceValue, validTokens, isTripleSix } = this.state;

    if (isTripleSix) {
      this.state.sixStreak = 0;
      this.state.isTripleSix = false;
      this._emit('turn:forfeit', { teamId: currentTeam, reason: 'triple_six' });
      this._schedule(() => this._advanceTurn(), 860);
      return;
    }

    if (validTokens.length === 0) {
      this._emit('turn:forfeit', { teamId: currentTeam, reason: 'no_moves', value: diceValue });
      this._schedule(() => this._advanceTurn(), 720);
      return;
    }

    this.state.phase = 'choosing_token';
    this._emit('state:update', this.state);

    const player = this.state.players[currentTeam];

    if (player.isBot || player.autoPlay) {
      const pick = this._chooseBotToken(currentTeam, validTokens, diceValue);
      this._schedule(() => this.moveToken(pick, true), 380);
    } else if (validTokens.length === 1) {
      this._schedule(() => this.moveToken(validTokens[0], true), 340);
    } else {
      this._armHumanTimeout();
    }
  }

  moveToken(tokenIndex, isAutomated = false) {
    if (!this.state || this.state.phase !== 'choosing_token' || this._busy) return false;
    if (!this.state.validTokens.includes(tokenIndex)) return false;
    this._clearTurnTimeout();

    const teamId = this.state.currentTeam;
    const player = this.state.players[teamId];
    if (!isAutomated && player.autoPlay) {
      this.setAutoPlay(teamId, false);
    }

    this._busy = true;
    this.state.phase = 'animating';

    const dice = this.state.diceValue;
    const diceFace = this.state.diceFace ?? dice;
    const fromProgress = player.tokens[tokenIndex];
    const toProgress = fromProgress === -1 ? 0 : fromProgress + dice;

    const path = [];
    if (fromProgress === -1) {
      path.push(0);
    } else {
      for (let p = fromProgress + 1; p <= toProgress; p++) {
        path.push(p);
      }
    }

    player.tokens[tokenIndex] = toProgress;
    if (fromProgress === -1) {
      const outNow = player.tokens.filter((p) => p >= 0 && p < MAX_PROGRESS).length;
      if (outNow >= 2 || !player.tokens.includes(-1)) {
        player.wasCaptured = false;
      }
    }

    const trackIdx = progressToTrackIndex(teamId, toProgress);
    const landedOnSafe = trackIdx !== null && SAFE_TRACK_INDICES.has(trackIdx);
    const finishedToken = toProgress === MAX_PROGRESS;
    const captured = [];
    let shieldBlocked = false;

    if (trackIdx !== null && !landedOnSafe) {
      this.state.players.forEach((other) => {
        if (!other.enabled || other.teamId === teamId) return;
        other.tokens.forEach((otherProg, otherTokenIdx) => {
          const otherTrackIdx = progressToTrackIndex(other.teamId, otherProg);
          if (otherTrackIdx === trackIdx) {
            if (other.shieldActive) {
              shieldBlocked = true;
            } else {
              other.tokens[otherTokenIdx] = -1;
              other.wasCaptured = true;
              player.captures += 1;
              captured.push({
                teamId: other.teamId,
                tokenIndex: otherTokenIdx,
                fromProgress: otherProg,
              });
            }
          }
        });
      });
    }

    // Power Tile Pickup (Online Power Mode)
    let pickedPower = null;
    let extraRollFromPower = false;
    if (this.state.powerMode && trackIdx !== null && this.state.powerTiles[trackIdx]) {
      pickedPower = this.state.powerTiles[trackIdx];
      delete this.state.powerTiles[trackIdx];
      this._respawnPowerInQuadrant(Math.floor(trackIdx / 13), pickedPower, trackIdx);
      if (pickedPower === 'extra') {
        extraRollFromPower = true;
      } else {
        player.powers[pickedPower] += 1;
      }
    }

    const finishedAllFour = player.tokens.every((p) => p === MAX_PROGRESS);
    let newlyRanked = null;
    if (finishedAllFour && !this.state.rankings.includes(teamId)) {
      this.state.rankings.push(teamId);
      newlyRanked = this.state.rankings.length; // 1 = 1st place, 2 = 2nd place
    }

    // 2P ends on 1st place; 3P/4P continues after 1st place and ends once 2nd place finishes!
    const targetRankingsToEnd = this.state.playerCount <= 2 ? 1 : 2;
    const endsMatch = finishedAllFour && this.state.rankings.length >= targetRankingsToEnd;
    const bonusTurn =
      !finishedAllFour && (diceFace === 6 || captured.length > 0 || finishedToken || extraRollFromPower);

    this.state.validTokens = [];

    this._emit('token:moved', {
      sessionSeq: this._sessionSeq,
      teamId,
      tokenIndex,
      fromProgress,
      toProgress,
      path,
      landedOnSafe,
      finishedToken,
      captured,
      shieldBlocked,
      pickedPower,
      newlyRanked,
      bonusTurn,
      endsMatch,
      state: this.state,
    });

    return true;
  }

  completeMoveAnimation({ sessionSeq, teamId, newlyRanked, bonusTurn, endsMatch }) {
    if (!this.state || sessionSeq !== this._sessionSeq || this.state.phase !== 'animating') return;
    this._busy = false;

    if (endsMatch) {
      this._clearTurnTimeout();
      this.state.phase = 'finished';
      this.state.rankings = this._computeFinalRankings();
      this.state.winner = this.state.rankings[0];
      this._emit('match:victory', {
        winnerTeam: this.state.winner,
        rankings: this.state.rankings,
        state: this.state,
      });
      return;
    }

    // In 3P/4P, when 1st place finishes all 4, notify UI (crown + winner-only modal) and keep playing!
    if (newlyRanked === 1) {
      this._emit('player:ranked', {
        teamId,
        rank: 1,
        state: this.state,
      });
      this._advanceTurn();
      return;
    }

    if (bonusTurn) {
      this.state.phase = 'waiting_roll';
      this.state.diceFace = null;
      this.state.diceValue = null;
      this.state.isDoubleRoll = false;
      this.state.armedDouble = false;
      this._emit('turn:change', {
        teamId: this.state.currentTeam,
        isBonus: true,
        state: this.state,
      });
      this._scheduleTurnController();
    } else {
      this._advanceTurn();
    }
  }

  sendEmote(emoteId, label) {
    if (!this.state) return;
    const teamId = this.state.mode === 'local' ? this.state.currentTeam : this.state.playerTeam;
    this._emit('emote:received', { teamId, emoteId, label });
  }

  sendChat(rawText) {
    if (!this.state || this.state.mode !== 'online') return false;
    const text = String(rawText || '').trim().slice(0, 60);
    if (!text) return false;
    this._emit('chat:received', { teamId: this.state.playerTeam, text });
    return true;
  }

  sendInteraction(targetTeam, itemId) {
    if (!this.state || this.state.mode !== 'online' || targetTeam === this.state.playerTeam) return false;
    this._emit('interact:received', { fromTeam: this.state.playerTeam, targetTeam, itemId });
    return true;
  }

  /**
   * 3rd and 4th places are decided strictly by how many pawns reached finish (tie-breaker: total progress).
   */
  _computeFinalRankings() {
    const ordered = [...this.state.rankings];
    const remaining = this.state.activeTeams
      .filter((tid) => !ordered.includes(tid))
      .sort((a, b) => {
        const pa = this.state.players[a];
        const pb = this.state.players[b];
        const finA = pa.tokens.filter((p) => p === MAX_PROGRESS).length;
        const finB = pb.tokens.filter((p) => p === MAX_PROGRESS).length;
        if (finB !== finA) return finB - finA;
        const progA = pa.tokens.reduce((s, p) => s + Math.max(0, p + 1), 0);
        const progB = pb.tokens.reduce((s, p) => s + Math.max(0, p + 1), 0);
        return progB - progA;
      });
    return [...ordered, ...remaining];
  }

  _advanceTurn() {
    if (!this.state || this.state.phase === 'finished') return;
    const activeUnfinished = this.state.activeTeams.filter((tid) => !this.state.rankings.includes(tid));
    if (activeUnfinished.length === 0) return;

    const fullList = this.state.activeTeams;
    let idx = fullList.indexOf(this.state.currentTeam);
    for (let step = 1; step <= fullList.length; step++) {
      const candidate = fullList[(idx + step) % fullList.length];
      if (!this.state.rankings.includes(candidate)) {
        this.state.currentTeam = candidate;
        break;
      }
    }

    this.state.phase = 'waiting_roll';
    this.state.diceFace = null;
    this.state.diceValue = null;
    this.state.isDoubleRoll = false;
    this.state.armedDouble = false;
    this.state.validTokens = [];
    this.state.sixStreak = 0;
    this.state.turnNumber += 1;

    // Shield lasts a full round until the shielded player's own next turn begins
    const nextPlayer = this.state.players[this.state.currentTeam];
    if (nextPlayer && nextPlayer.shieldActive) {
      nextPlayer.shieldActive = false;
    }

    this._emit('turn:change', {
      teamId: this.state.currentTeam,
      isBonus: false,
      state: this.state,
    });
    this._scheduleTurnController();
  }

  _scheduleTurnController() {
    if (!this.state || this.state.phase === 'finished') return;
    const current = this.state.players[this.state.currentTeam];
    if (!current) return;

    if (current.isBot || current.autoPlay) {
      this._triggerAutomatedAction();
    } else {
      this._armHumanTimeout();
    }
  }

  _triggerAutomatedAction() {
    if (!this.state || this._busy) return;
    const teamId = this.state.currentTeam;
    if (this.state.phase === 'waiting_roll') {
      this._schedule(() => {
        if (!this.state || this.state.phase !== 'waiting_roll' || this._busy) return;
        const player = this.state.players[teamId];
        if (this.state.powerMode && player) {
          const hasOnTrack = player.tokens.some((p) => p >= 0 && p <= 50);
          if (player.powers.shield > 0 && !player.shieldActive && hasOnTrack && Math.random() < 0.45) {
            this.activateShieldPower(teamId, true);
          }
          if (player.powers.double > 0 && !this.state.armedDouble && player.tokens.some((p) => p >= 0 && p <= 44) && Math.random() < 0.45) {
            this.toggleDoublePower(teamId, true);
          }
          if (player.powers.control > 0 && Math.random() < 0.45) {
            const bestFace = this._pickBotControlFace(teamId);
            if (bestFace) {
              this.useControlPower(bestFace, true);
              return;
            }
          }
        }
        this.rollDice(true);
      }, 520);
    } else if (this.state.phase === 'choosing_token' && this.state.validTokens.length > 0) {
      const pick = this._chooseBotToken(teamId, this.state.validTokens, this.state.diceValue);
      this._schedule(() => this.moveToken(pick, true), 380);
    }
  }

  _pickBotControlFace(teamId) {
    const player = this.state.players[teamId];
    if (!player) return null;
    const isDouble = Boolean(this.state.armedDouble);
    const mult = isDouble ? 2 : 1;
    let bestPlayable = null;
    // Prefer exact finish or capture, else highest playable face (never waste Control on an unplayable face)
    for (let f = 6; f >= 1; f--) {
      const steps = f * mult;
      const valid = this.getValidTokens(teamId, steps, f, isDouble);
      if (bestPlayable === null && valid.length > 0) bestPlayable = f;
      if (valid.some((idx) => player.tokens[idx] >= 0 && player.tokens[idx] + steps === MAX_PROGRESS)) return f;
      const { attackerTokens } = this.getCaptureOpportunities(teamId, valid, steps);
      if (attackerTokens.size > 0) return f;
    }
    return bestPlayable;
  }

  _armHumanTimeout() {
    this._clearTurnTimeout();
    if (!this.state || this.state.phase === 'finished') return;
    const teamId = this.state.currentTeam;
    const player = this.state.players[teamId];
    if (!player || player.isBot || player.autoPlay) return;

    const seq = this._sessionSeq;
    this._turnTimeoutId = setTimeout(() => {
      this._turnTimeoutId = null;
      if (seq !== this._sessionSeq || !this.state || this.state.currentTeam !== teamId) return;
      if (this.state.phase === 'waiting_roll' || this.state.phase === 'choosing_token') {
        this.setAutoPlay(teamId, true);
      }
    }, TURN_TIMEOUT_MS);
  }

  _chooseBotToken(teamId, validTokens, dice) {
    const player = this.state.players[teamId];
    let bestToken = validTokens[0];
    let bestScore = -Infinity;

    for (const idx of validTokens) {
      const cur = player.tokens[idx];
      const next = cur === -1 ? 0 : cur + dice;
      let score = next;

      if (next === MAX_PROGRESS) score += 200;

      const nextTrack = progressToTrackIndex(teamId, next);
      if (nextTrack !== null && !SAFE_TRACK_INDICES.has(nextTrack)) {
        const canCapture = this.state.players.some(
          (o) =>
            o.enabled &&
            o.teamId !== teamId &&
            !o.shieldActive &&
            o.tokens.some((p) => progressToTrackIndex(o.teamId, p) === nextTrack)
        );
        if (canCapture) score += 165;
      }

      if (nextTrack !== null && this.state.powerMode && this.state.powerTiles[nextTrack]) score += 75;

      if (nextTrack !== null && SAFE_TRACK_INDICES.has(nextTrack)) score += 65;
      if (cur === -1) score += 95;
      if (cur <= 50 && next > 50) score += 85;

      if (score > bestScore) {
        bestScore = score;
        bestToken = idx;
      }
    }

    return bestToken;
  }
}
