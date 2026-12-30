/**
 * LUDOCO — Supercharged GSAP 3 FX & Choreography Engine
 * Uses CustomEase, MotionPathPlugin, quickTo parallax, shutter transitions,
 * board-thrown 3D dice physics, dynamic 3D board tilting, and reactive vinyl stickers.
 */

import { BOARD_SIZE, DICE_ROTATIONS, TEAMS } from './config.js';
import { BG_STICKERS, INTERACTION_EFFECT_SVGS, createImpactStickerSVG } from './icons.js';

const FX_STORAGE_KEY = 'ludoco_fx_v1';

export class FXEngine {
  constructor(sfx) {
    this.sfx = sfx;
    this.fxLevel = this._loadSavedFxLevel(); // 'full' | 'soft' (always defaults to 'full')
    this.prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.body.dataset.fx = this.fxLevel;

    this.stageCamera = document.getElementById('stage-camera');
    this.boardWrap = document.getElementById('board-3d-wrap');
    this.boardSurface = document.getElementById('board-surface');
    this.boardFxLayer = document.getElementById('board-fx-layer');
    this.interactFxLayer = document.getElementById('interact-fx-layer');
    this.boardDiceRig = document.getElementById('board-dice-rig');
    this.boardDiceCube = document.getElementById('board-dice-cube');
    this.boardDiceShadow = document.getElementById('board-dice-shadow');
    this.boardDiceRig2 = document.getElementById('board-dice-rig-2');
    this.boardDiceCube2 = document.getElementById('board-dice-cube-2');
    this.boardDiceShadow2 = document.getElementById('board-dice-shadow-2');

    this.bgStickersLayer = document.getElementById('bg-stickers-layer');
    this.bgAmbientWash = document.getElementById('bg-ambient-wash');
    this.speedlinesEl = document.getElementById('fx-speedlines');
    this.rgbFlashEl = document.getElementById('fx-rgb-flash');
    this.pageShutter = document.getElementById('page-shutter');
    this.introCurtain = document.getElementById('intro-curtain');
    this.slamLayer = document.getElementById('kinetic-slam-layer');
    this.slamWord = document.getElementById('kinetic-slam-word');
    this.slamSub = document.getElementById('kinetic-slam-sub');

    this.bgStickerNodes = [];
    this._diceSpinCount = 0;
    this._slamTimeline = null;
    this._tiltTimeline = null;
    this._shakeTimeline = null;
    this._fxEpoch = 0;
    this._activeTimelines = new Set();

    this._registerPlugins();
    this._initBackgroundStickers();
    this._bindWordmarkPhysics();
    this._bindVisibilitySync();
  }

  /**
   * When user switches tabs/windows, browsers freeze requestAnimationFrame.
   * Passing suppressEvents=false forces GSAP onComplete callbacks to fire so Promises resolve
   * and game logic/bots keep advancing via setTimeout in background!
   */
  _bindVisibilitySync() {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) return;
      [...this._activeTimelines].forEach((tl) => {
        try {
          tl.progress(1, false);
        } catch (_) {
          // Ignore already completed timelines
        }
      });
    });
  }

  get gsap() {
    return window.gsap || null;
  }

  _loadSavedFxLevel() {
    try {
      const v = localStorage.getItem(FX_STORAGE_KEY);
      if (v === 'soft' || v === 'full') return v;
    } catch (_) {
      // Ignore storage errors
    }
    // Auto-default to FX Suave on budget/mid-low touch phones (e.g. <=4GB RAM or <=4 cores)
    // while keeping FX Full on desktop & flagship phones. Users can always toggle & save freely.
    const isTouchMobile =
      window.matchMedia?.('(pointer: coarse)').matches &&
      Math.min(window.innerWidth, window.innerHeight) <= 900;
    const mem = Number(navigator.deviceMemory || 0);
    const cores = Number(navigator.hardwareConcurrency || 0);
    if (isTouchMobile && ((mem > 0 && mem <= 4) || (cores > 0 && cores <= 4))) {
      return 'soft';
    }
    return 'full';
  }

  get isSoft() {
    return this.fxLevel === 'soft';
  }

  get isReduced() {
    return this.prefersReduced;
  }

  setFxLevel(level) {
    this.fxLevel = level === 'soft' ? 'soft' : 'full';
    document.body.dataset.fx = this.fxLevel;
    try {
      localStorage.setItem(FX_STORAGE_KEY, this.fxLevel);
    } catch (_) {
      // Ignore storage quota / private mode
    }
  }

  /**
   * Smooth Apple-style turn switch transition on ticker text + studio ambient bloom.
   */
  transitionTurnTicker(textEl, newText, teamColor) {
    if (!textEl) return;
    if (!this.gsap || this.prefersReduced || document.hidden) {
      textEl.textContent = newText;
      return;
    }
    const g = this.gsap;
    g.killTweensOf(textEl);
    g.to(textEl, {
      opacity: 0,
      y: -5,
      duration: 0.12,
      ease: 'power2.in',
      onComplete: () => {
        // Clear transform & flush pill layout so Chromium recalculates auto width cleanly (prevents "Turno de M...")
        g.set(textEl, { clearProps: 'transform' });
        textEl.textContent = newText;
        void textEl.parentElement?.offsetWidth;
        g.fromTo(
          textEl,
          { opacity: 0, y: 6 },
          { opacity: 1, y: 0, duration: 0.22, ease: 'power3.out', clearProps: 'transform,opacity' }
        );
      },
    });

    if (this.bgAmbientWash && teamColor) {
      g.fromTo(
        this.bgAmbientWash,
        { opacity: 0.14 },
        { opacity: 0.24, duration: 0.45, ease: 'power2.out' }
      );
    }
  }

  _trackTimeline(tl) {
    this._activeTimelines.add(tl);
    const cleanup = () => this._activeTimelines.delete(tl);
    tl.eventCallback('onComplete', ((prev) => () => { cleanup(); prev?.(); })(tl.eventCallback('onComplete')));
    tl.eventCallback('onInterrupt', cleanup);
    return tl;
  }

  /**
   * Cancel every in-flight match animation, reset 3D transforms, and clear board FX.
   * Prevents orphaned bot/dice animations from leaking after leaving to lobby.
   */
  cancelAll() {
    this._fxEpoch += 1;
    clearTimeout(this._reducedSlamTimer);
    if (this._slamTimeline) {
      this._slamTimeline.kill();
      this._slamTimeline = null;
    }
    if (this._tiltTimeline) {
      this._tiltTimeline.kill();
      this._tiltTimeline = null;
    }
    if (this._shakeTimeline) {
      this._shakeTimeline.kill();
      this._shakeTimeline = null;
    }
    this._activeTimelines.forEach((tl) => tl.kill());
    this._activeTimelines.clear();

    const g = this.gsap;
    if (g) {
      g.killTweensOf([
        this.boardWrap,
        this.stageCamera,
        this.boardDiceRig,
        this.boardDiceCube,
        this.boardDiceShadow,
        this.boardDiceRig2,
        this.boardDiceCube2,
        this.boardDiceShadow2,
        this.speedlinesEl,
        this.rgbFlashEl,
        this.slamLayer,
        this.slamWord,
        this.slamSub,
      ]);
      g.killTweensOf('.token, .token-pawn, .token-shadow, .yard, .center-home, .player-card');
      g.set(this.boardWrap, { clearProps: 'transform,opacity' });
      g.set(this.stageCamera, { clearProps: 'transform' });
      g.set([this.speedlinesEl, this.rgbFlashEl, this.slamLayer], { opacity: 0 });
      g.set([this.boardDiceRig, this.boardDiceShadow, this.boardDiceRig2, this.boardDiceShadow2], { opacity: 0 });
    }

    if (this.boardDiceRig) this.boardDiceRig.style.visibility = 'hidden';
    if (this.boardDiceRig2) this.boardDiceRig2.style.visibility = 'hidden';
    if (this.slamLayer) this.slamLayer.style.opacity = '0';
    if (this.boardFxLayer) this.boardFxLayer.innerHTML = '';
    if (this.interactFxLayer) this.interactFxLayer.innerHTML = '';
    document.querySelectorAll('.token[data-animating]').forEach((el) => {
      delete el.dataset.animating;
    });
    document.querySelectorAll('.pcard-fx-slot').forEach((slot) => {
      slot.innerHTML = '';
    });
  }

  _registerPlugins() {
    const g = this.gsap;
    if (!g) return;
    if (window.CustomEase) {
      g.registerPlugin(window.CustomEase);
      this.easeWhip = window.CustomEase.create('comicWhip', 'M0,0 C0.14,0 0.24,1 1,1');
      this.easeSlap = window.CustomEase.create('stickerSlap', 'M0,0 C0.2,0 0.25,1.28 0.55,1.06 0.78,0.92 0.88,1 1,1');
    } else {
      this.easeWhip = 'power4.inOut';
      this.easeSlap = 'back.out(2.2)';
    }
    if (window.MotionPathPlugin) {
      g.registerPlugin(window.MotionPathPlugin);
    }
  }

  /* ========================================================================
     1. Interactive Living Background Stickers (Parallax + Click + Game Reactions)
     ======================================================================== */

  _initBackgroundStickers() {
    if (!this.bgStickersLayer) return;
    this.bgStickersLayer.innerHTML = '';
    this.bgStickerNodes = [];

    const g = this.gsap;
    const parallaxSetters = [];

    BG_STICKERS.forEach((def) => {
      const el = document.createElement('div');
      el.className = 'bg-sticker';
      el.dataset.stickerId = def.id;
      el.style.left = `${def.x}%`;
      el.style.top = `${def.y}%`;
      el.innerHTML = def.svg;
      this.bgStickersLayer.appendChild(el);

      if (g) {
        g.set(el, {
          xPercent: -50,
          yPercent: -50,
          rotation: def.rot,
          scale: 0.01,
          opacity: 0,
        });

        const qx = g.quickTo(el, 'x', { duration: 0.7, ease: 'power3.out' });
        const qy = g.quickTo(el, 'y', { duration: 0.7, ease: 'power3.out' });
        parallaxSetters.push({ qx, qy, depth: def.depth });

        // Tactile click-to-peel bounce in Lobby
        el.addEventListener('click', () => {
          this.sfx.stickerPop();
          g.fromTo(
            el,
            { scale: def.scale * 1.28, rotation: def.rot + (Math.random() > 0.5 ? 24 : -24) },
            { scale: def.scale, rotation: def.rot, duration: 0.55, ease: 'elastic.out(1, 0.45)' }
          );
        });
      }

      this.bgStickerNodes.push({ el, def });
    });

    // Silky fine-pointer parallax in Lobby only (paused in Game Arena to keep frame budget 100% free for board/dice)
    if (g && !this.prefersReduced && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
      window.addEventListener('pointermove', (e) => {
        if (document.body.dataset.screen !== 'lobby') return;
        const nx = (e.clientX / window.innerWidth - 0.5) * 2;
        const ny = (e.clientY / window.innerHeight - 0.5) * 2;
        for (let i = 0; i < parallaxSetters.length; i++) {
          const p = parallaxSetters[i];
          p.qx(-nx * 22 * p.depth);
          p.qy(-ny * 22 * p.depth);
        }
      }, { passive: true });
    }
  }

  /**
   * Make the background stickers react dynamically to every game moment!
   */
  reactStickers(eventType, teamColor) {
    const g = this.gsap;
    if (!g || this.prefersReduced || this.isSoft || this.bgStickerNodes.length === 0) return;
    // In mobile gameplay, dimmed bg stickers (0.18 opacity) sit behind the board — skip animating them for smooth 60fps
    if (document.body.dataset.screen === 'game' && window.innerWidth <= 900) return;

    // Pulse ambient studio color wash
    if (this.bgAmbientWash && teamColor) {
      g.fromTo(
        this.bgAmbientWash,
        { opacity: eventType === 'capture' || eventType === 'six' ? 0.52 : 0.34 },
        { opacity: 0.2, duration: 0.75, ease: 'power2.out' }
      );
    }

    if (eventType === 'roll') {
      this.bgStickerNodes.forEach(({ el, def }, i) => {
        g.to(el, {
          rotation: def.rot + (i % 2 === 0 ? 10 : -10),
          scale: def.scale * 1.07,
          duration: 0.22,
          yoyo: true,
          repeat: 1,
          ease: 'power2.inOut',
        });
      });
    } else if (eventType === 'six' || eventType === 'victory') {
      this.bgStickerNodes.forEach(({ el, def }, i) => {
        g.fromTo(
          el,
          { scale: def.scale * 1.24, rotation: def.rot - 14 },
          {
            scale: def.scale,
            rotation: def.rot,
            duration: 0.52,
            delay: i * 0.02,
            ease: 'back.out(2)',
          }
        );
      });
    } else if (eventType === 'capture') {
      // Shockwave push outward from board center
      this.bgStickerNodes.forEach(({ el, def }) => {
        const pushX = def.x < 50 ? -28 : 28;
        const pushY = def.y < 50 ? -22 : 22;
        g.fromTo(
          el,
          { x: pushX, y: pushY, scale: def.scale * 1.24, rotation: def.rot + (pushX > 0 ? 22 : -22) },
          {
            x: 0,
            y: 0,
            scale: def.scale,
            rotation: def.rot,
            duration: 0.65,
            ease: 'elastic.out(1.1, 0.45)',
          }
        );
      });
    } else if (eventType === 'move') {
      // Subtle celebratory ripple across 3 stickers
      const subset = this.bgStickerNodes.slice(0, 4);
      subset.forEach(({ el, def }, i) => {
        g.to(el, {
          scale: def.scale * 1.12,
          rotation: def.rot + (i % 2 === 0 ? 8 : -8),
          duration: 0.16,
          delay: i * 0.03,
          yoyo: true,
          repeat: 1,
          ease: 'power2.out',
        });
      });
    }
  }

  /* ========================================================================
     2. Modular LUDOCO Wordmark Letter Physics
     ======================================================================== */

  _bindWordmarkPhysics() {
    const g = this.gsap;
    const tiles = [...document.querySelectorAll('.logo-tile')];
    if (!g || !tiles.length) return;

    const baseRots = [-5, 3, -3, 5, -4, 4];
    let hoveredTile = null;
    let waveTl = null;

    tiles.forEach((tile, idx) => {
      const baseRot = baseRots[idx] ?? 0;

      tile.addEventListener('pointerenter', () => {
        hoveredTile = tile;
        if (this.prefersReduced || (waveTl && waveTl.isActive())) return;
        g.to(tile, {
          y: -11,
          scale: 1.08,
          rotation: baseRot + (idx % 2 === 0 ? -4 : 4),
          duration: 0.24,
          ease: 'back.out(2.2)',
          overwrite: 'auto',
        });
      });

      tile.addEventListener('pointerleave', () => {
        if (hoveredTile === tile) hoveredTile = null;
        if (this.prefersReduced || (waveTl && waveTl.isActive())) return;
        g.to(tile, {
          y: 0,
          scale: 1,
          rotation: baseRot,
          duration: 0.36,
          ease: 'power3.out',
          overwrite: 'auto',
        });
      });

      tile.addEventListener('click', () => {
        this.sfx.stickerPop();
        if (this.prefersReduced) return;
        if (waveTl) waveTl.kill();

        // Smooth ripple radiating from the clicked letter with soft landing (zero fromTo snap)
        waveTl = g.timeline({
          onComplete: () => {
            waveTl = null;
            tiles.forEach((t, j) => {
              if (t !== hoveredTile) {
                g.to(t, { y: 0, scale: 1, rotation: baseRots[j] ?? 0, duration: 0.24, ease: 'power3.out', overwrite: 'auto' });
              }
            });
          },
        });

        tiles.forEach((t, j) => {
          const delay = Math.abs(j - idx) * 0.045;
          const restY = t === hoveredTile ? -11 : 0;
          const restScale = t === hoveredTile ? 1.08 : 1;
          const restRot = baseRots[j] ?? 0;

          waveTl
            .to(t, {
              y: -20,
              scale: 1.1,
              rotation: restRot + (j % 2 === 0 ? -5 : 5),
              duration: 0.18,
              ease: 'power2.out',
              overwrite: 'auto',
            }, delay)
            .to(t, {
              y: restY,
              scale: restScale,
              rotation: restRot,
              duration: 0.32,
              ease: 'back.out(1.6)',
            }, delay + 0.18);
        });
      });
    });
  }

  /* ========================================================================
     3. Stunning Page Intro Curtain + Multi-Slice Screen Shutter Transitions
     ======================================================================== */

  playIntroCurtain() {
    const g = this.gsap;
    if (!g || this.prefersReduced || !this.introCurtain) {
      if (this.introCurtain) this.introCurtain.style.display = 'none';
      this.bgStickerNodes.forEach(({ el, def }) => {
        if (g) g.set(el, { scale: def.scale, clearProps: 'opacity' });
      });
      return;
    }

    if (this.isSoft) {
      // Same graceful intro rhythm as desktop (dots -> LUDOCO -> smooth GPU curtain lift),
      // with lobby elements & stickers already settled underneath so low-end phones stay at 60fps
      this.bgStickerNodes.forEach(({ el, def }) => {
        g.set(el, { scale: def.scale, clearProps: 'opacity' });
      });
      const tl = g.timeline({
        onComplete: () => {
          this.introCurtain.style.display = 'none';
        },
      });
      tl.fromTo(
        '.intro-dot',
        { scale: 0.4, y: 14, opacity: 0, force3D: true },
        { scale: 1, y: 0, opacity: 1, duration: 0.34, stagger: 0.045, ease: 'back.out(2.2)', force3D: true }
      )
        .fromTo(
          '.intro-label',
          { x: -12, opacity: 0, force3D: true },
          { x: 0, opacity: 1, duration: 0.3, ease: 'power3.out', force3D: true },
          '-=0.18'
        )
        .to(
          this.introCurtain,
          { yPercent: -100, duration: 0.48, ease: this.easeWhip, force3D: true },
          '+=0.18'
        );
      return;
    }

    const tl = g.timeline({
      onComplete: () => {
        this.introCurtain.style.display = 'none';
      },
    });

    // Four color dots + brand pop in
    tl.fromTo(
      '.intro-dot',
      { scale: 0.4, y: 18, opacity: 0 },
      { scale: 1, y: 0, opacity: 1, duration: 0.34, stagger: 0.045, ease: 'back.out(2.6)' }
    )
      .fromTo(
        '.intro-label',
        { x: -12, opacity: 0 },
        { x: 0, opacity: 1, duration: 0.3, ease: 'power3.out' },
        '-=0.18'
      )
      // Peel curtain upward with 100% GPU transform (replaces CPU-bound clipPath)
      .to(
        this.introCurtain,
        { yPercent: -100, duration: 0.48, ease: this.easeWhip, force3D: true },
        '+=0.14'
      )
      // Modular LUDOCO letters bounce in cleanly as the curtain clears (no double-title overlap)
      .fromTo(
        '.logo-tile',
        { y: -44, scale: 0.72, opacity: 0 },
        { y: 0, scale: 1, opacity: 1, duration: 0.5, stagger: 0.045, ease: 'back.out(2)' },
        '-=0.14'
      )
      // Lobby card & lead text slide cleanly
      .fromTo(
        '.hero-lead, .hero-pawns-showcase, .lobby-panel',
        { y: 20, opacity: 0, scale: 0.97 },
        { y: 0, opacity: 1, scale: 1, duration: 0.42, stagger: 0.055, ease: 'power3.out', clearProps: 'transform,opacity' },
        '-=0.34'
      );

    // Slap background vinyl stickers onto the studio desk (clear inline opacity so game-mode CSS dimming applies)
    this.bgStickerNodes.forEach(({ el, def }, i) => {
      tl.to(
        el,
        {
          scale: def.scale,
          opacity: 0.72,
          duration: 0.46,
          ease: this.easeSlap,
          clearProps: 'opacity',
        },
        0.58 + i * 0.032
      );
    });
  }

  /**
   * 4-Color Staggered Shutter Wipe between Lobby <-> Game Arena.
   */
  playShutterTransition(onMidpoint) {
    const g = this.gsap;
    if (!g || this.prefersReduced || !this.pageShutter || document.hidden) {
      onMidpoint();
      return Promise.resolve();
    }

    this.sfx.whoosh();
    const slices = this.pageShutter.querySelectorAll('.shutter-slice');

    return new Promise((resolve) => {
      const tl = g.timeline({
        onStart: () => {
          this.pageShutter.style.visibility = 'visible';
        },
        onComplete: () => {
          this.pageShutter.style.visibility = 'hidden';
          resolve();
        },
      });

      tl.set(slices, { transformOrigin: 'bottom center', scaleY: 0 })
        .to(slices, {
          scaleY: 1,
          duration: 0.34,
          stagger: 0.04,
          ease: this.easeWhip,
        })
        .add(() => {
          onMidpoint();
        })
        .set(slices, { transformOrigin: 'top center' })
        .to(slices, {
          scaleY: 0,
          duration: 0.34,
          stagger: 0.04,
          ease: this.easeWhip,
        });
    });
  }

  /**
   * Choreographed Arena Assembly: Board pops flat, yards snap, 16 pawns slap down.
   */
  playArenaAssembly(onComplete = null) {
    const g = this.gsap;
    if (!g || this.prefersReduced || this.isSoft) {
      onComplete?.();
      return;
    }

    const tl = g.timeline({
      onComplete: () => onComplete?.(),
    });
    tl.fromTo(
      this.boardWrap,
      { scale: 0.9, rotationX: 14, opacity: 0 },
      { scale: 1, rotationX: 0, opacity: 1, duration: 0.54, ease: 'back.out(1.4)', clearProps: 'transform,opacity' }
    )
      .fromTo(
        '.yard, .center-home',
        { scale: 0.86, opacity: 0 },
        { scale: 1, opacity: 1, duration: 0.36, stagger: 0.04, ease: 'back.out(1.7)', clearProps: 'transform,opacity' },
        '-=0.38'
      )
      .fromTo(
        '.player-card',
        { y: 16, opacity: 0, scale: 0.95 },
        { y: 0, opacity: 1, scale: 1, duration: 0.32, stagger: 0.045, ease: 'power3.out', clearProps: 'transform,opacity' },
        '-=0.32'
      )
      .fromTo(
        '.token-pawn',
        { yPercent: -100, scale: 0.65, opacity: 0 },
        { yPercent: -18, scale: 1, opacity: 1, duration: 0.4, stagger: { amount: 0.2, from: 'random' }, ease: 'back.out(2)', clearProps: 'transform,opacity' },
        '-=0.26'
      );
    this._trackTimeline(tl);
  }

  /* ========================================================================
     4. Dynamic 3D Board Tilt (Flat at rest -> Tilts toward action -> Springs flat)
     ======================================================================== */

  dynamicBoardTilt(col = 7, row = 7, strength = 1) {
    const g = this.gsap;
    if (!g || !this.boardWrap || this.prefersReduced || this.isSoft) return;

    const nx = Math.max(-1, Math.min(1, (col - 7) / 7));
    const ny = Math.max(-1, Math.min(1, (row - 7) / 7));

    const rotY = nx * 7 * strength;
    const rotX = -ny * 7 * strength + (strength > 1.2 ? 5 : 0);
    const scaleDip = 1 - 0.014 * Math.min(strength, 1.5);

    if (this._tiltTimeline) this._tiltTimeline.kill();
    this._tiltTimeline = g.timeline({
      onComplete: () => {
        // Always clear inline 3D matrix so the board snaps back razor-sharp on the pixel grid
        g.set(this.boardWrap, { clearProps: 'transform' });
        this._tiltTimeline = null;
      },
    });
    this._tiltTimeline
      .to(this.boardWrap, {
        rotationX: rotX,
        rotationY: rotY,
        scale: scaleDip,
        duration: 0.14,
        ease: 'power2.out',
      })
      .to(this.boardWrap, {
        rotationX: 0,
        rotationY: 0,
        scale: 1,
        duration: 0.42,
        ease: 'power3.out',
      });
  }

  /* ========================================================================
     5. Creative 3D Dice Thrown Directly ONTO THE BOARD with Real Bounces!
     ======================================================================== */

  throwDiceOnBoard(value, teamColor, isDouble = false, celebrate = true) {
    const g = this.gsap;
    const target = DICE_ROTATIONS[value] || DICE_ROTATIONS[1];
    this.reactStickers('roll', teamColor);

    // Keep match progressing smoothly when user switches to another tab/window
    if (document.hidden) {
      return new Promise((resolve) => setTimeout(() => resolve(true), 220));
    }

    if (!g || this.prefersReduced || !this.boardDiceRig || !this.boardDiceCube) {
      this.sfx.diceBounce(1);
      if (celebrate && (value === 6 || isDouble)) this.sfx.sixChime();
      return Promise.resolve(true);
    }

    const useTwin = Boolean(isDouble && this.boardDiceRig2 && this.boardDiceCube2);
    this._diceSpinCount += 1;
    const spinBase = this._diceSpinCount * 720;
    const finalRotX = spinBase + target.x;
    const finalRotY = spinBase + target.y;

    const cubeSize = this.boardDiceRig.offsetWidth || 58;
    const twinSpread = useTwin ? Math.max(34, Math.round(cubeSize * 0.72)) : 0;
    const baseLandX = Math.round((Math.random() - 0.5) * (useTwin ? 24 : 44));
    const baseLandY = Math.round((Math.random() - 0.5) * 28);
    const startY = (this.boardSurface?.clientHeight || 420) * 0.58;

    const diceList = [
      {
        rig: this.boardDiceRig,
        cube: this.boardDiceCube,
        shadow: this.boardDiceShadow,
        landX: baseLandX - twinSpread,
        landY: baseLandY,
        offsetT: 0,
        spinSign: 1,
      },
    ];
    if (useTwin) {
      diceList.push({
        rig: this.boardDiceRig2,
        cube: this.boardDiceCube2,
        shadow: this.boardDiceShadow2,
        landX: baseLandX + twinSpread,
        landY: baseLandY + 4,
        offsetT: 0.035,
        spinSign: -1,
      });
    } else if (this.boardDiceRig2) {
      this.boardDiceRig2.style.visibility = 'hidden';
      g.set([this.boardDiceRig2, this.boardDiceShadow2], { opacity: 0 });
    }

    const epoch = this._fxEpoch;
    return new Promise((resolve) => {
      let settled = false;
      let watchdog = null;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        this.boardDiceRig.style.visibility = 'hidden';
        if (this.boardDiceRig2) this.boardDiceRig2.style.visibility = 'hidden';
        resolve(ok);
      };

      this.sfx.whoosh();
      const tl = g.timeline({
        onStart: () => {
          this.boardDiceRig.style.visibility = 'visible';
          if (useTwin) this.boardDiceRig2.style.visibility = 'visible';
        },
        onComplete: () => finish(epoch === this._fxEpoch),
        onInterrupt: () => finish(false),
      });
      this._trackTimeline(tl);

      // Watchdog guarantees resolution even if OS/browser freezes rAF without firing visibilitychange
      watchdog = setTimeout(() => {
        if (settled) return;
        tl.progress(1, false);
        finish(epoch === this._fxEpoch);
      }, 2200);

      diceList.forEach((d, idx) => {
        const t0 = d.offsetT;
        const isPrimary = idx === 0;
        const exitAt = 0.73 + (celebrate && (value === 6 || useTwin) ? 0.56 : 0.36);

        tl.set(d.rig, {
          x: d.landX * -1.2,
          y: startY,
          z: 30,
          scale: 0.55,
          opacity: 0,
        }, 0)
          .set(d.shadow, {
            x: d.landX * -1.2,
            y: startY + 28,
            scale: 0.4,
            opacity: 0,
          }, 0)
          // PHASE 1: High curved launch onto the board
          .to(d.rig, { opacity: 1, duration: 0.1 }, t0)
          .to(d.rig, {
            x: d.landX * 0.45,
            y: d.landY - 82,
            z: 140,
            scale: 1.32,
            duration: 0.28,
            ease: 'power2.out',
          }, t0)
          .to(d.shadow, {
            x: d.landX * 0.45,
            y: d.landY + 26,
            scale: 0.72,
            opacity: 0.38,
            duration: 0.28,
            ease: 'power2.out',
          }, t0)
          .to(d.cube, {
            rotationX: finalRotX - 240,
            rotationY: finalRotY - 210 * d.spinSign,
            rotationZ: 28 * d.spinSign,
            duration: 0.28,
            ease: 'none',
          }, t0)

          // PHASE 2: First hard bounce on the board surface
          .to(d.rig, {
            x: d.landX * 0.82,
            y: d.landY,
            z: 0,
            scale: 0.96,
            duration: 0.19,
            ease: 'power3.in',
            onComplete: () => {
              if (document.hidden) return;
              if (isPrimary) this.sfx.diceBounce(1);
              const { cx, cy } = this.cellToCenterPx(7, 7);
              this.spawnTileRipple(cx + d.landX * 0.82, cy + d.landY, useTwin ? '#FFB800' : teamColor);
            },
          }, t0 + 0.28)
          .to(d.shadow, {
            x: d.landX * 0.82,
            y: d.landY + 22,
            scale: 1.12,
            opacity: 0.72,
            duration: 0.19,
            ease: 'power3.in',
          }, t0 + 0.28)
          .to(d.cube, {
            rotationX: finalRotX - 95,
            rotationY: finalRotY - 80 * d.spinSign,
            rotationZ: -12 * d.spinSign,
            duration: 0.19,
            ease: 'none',
          }, t0 + 0.28)

          // PHASE 3: Second lighter hop & snap onto exact rolled face
          .to(d.rig, {
            x: d.landX * 0.94,
            y: d.landY - 30,
            z: 54,
            scale: 1.12,
            duration: 0.13,
            ease: 'power2.out',
          }, t0 + 0.47)
          .to(d.shadow, {
            scale: 0.82,
            opacity: 0.45,
            duration: 0.13,
            ease: 'power2.out',
          }, t0 + 0.47)
          .to(d.rig, {
            x: d.landX,
            y: d.landY,
            z: 0,
            scale: 1.04,
            duration: 0.13,
            ease: 'power3.in',
            onComplete: () => {
              if (document.hidden || !isPrimary) return;
              this.sfx.diceBounce(0.65);
              const { cx, cy } = this.cellToCenterPx(7, 7);
              if (celebrate && useTwin) {
                this.sfx.sixChime();
                this.triggerSpeedlines(0.8);
                this.screenShake('medium');
                this.dynamicBoardTilt(7, 7, 1.4);
                this.spawnShards(cx + baseLandX, cy + baseLandY, '#FFB800', 12);
                this.spawnImpactSticker(cx + baseLandX, cy + baseLandY - 16, `¡×2! (${value * 2})`, '#FFB800', '#171000');
                this.reactStickers('six', '#FFB800');
              } else if (celebrate && value === 6) {
                this.sfx.sixChime();
                this.triggerSpeedlines(0.85);
                this.rgbFlash(0.6);
                this.screenShake('medium');
                this.dynamicBoardTilt(7, 7, 1.55);
                this.spawnShards(cx + baseLandX, cy + baseLandY, '#FFB800', 10);
                this.spawnImpactSticker(cx + baseLandX, cy + baseLandY - 12, '¡6×!', '#FFB800', '#171000');
                this.reactStickers('six', teamColor);
              } else {
                this.spawnTileRipple(cx + d.landX, cy + d.landY, '#FBF9F5');
              }
            },
          }, t0 + 0.60)
          .to(d.shadow, {
            x: d.landX,
            y: d.landY + 22,
            scale: 1.05,
            opacity: 0.68,
            duration: 0.13,
            ease: 'power3.in',
          }, t0 + 0.60)
          .to(d.cube, {
            rotationX: finalRotX,
            rotationY: finalRotY,
            rotationZ: 0,
            duration: 0.26,
            ease: 'back.out(1.7)',
          }, t0 + 0.47)

          // PHASE 4: Readable pause on the board, then zip cleanly back
          .to(d.rig, {
            y: startY * 0.65,
            scale: 0.4,
            opacity: 0,
            duration: 0.22,
            ease: 'power3.in',
          }, exitAt)
          .to(d.shadow, {
            opacity: 0,
            scale: 0.3,
            duration: 0.18,
          }, exitAt);
      });
    });
  }

  /* ========================================================================
     6. Sculpted Ludo Pawn Hopping & Capture Knockback Choreography
     ======================================================================== */

  setTokenPosition(tokenEl, x, y, scale = 1) {
    if (this.gsap) {
      this.gsap.set(tokenEl, { x, y, scale });
    } else {
      tokenEl.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${scale})`;
    }
  }

  /**
   * Single continuous GSAP master timeline across ALL hop waypoints:
   * - Zero inter-step Promise/rAF pauses
   * - True smooth parabolic gravity arc (sine.out up -> sine.in down)
   * - Cleanly resolves in background tabs so the match never stalls
   */
  hopTokenPath(tokenEl, waypoints, teamColor) {
    const g = this.gsap;
    const pawn = tokenEl.querySelector('.token-pawn');
    const last = waypoints[waypoints.length - 1];

    if (document.hidden) {
      this.setTokenPosition(tokenEl, last.x, last.y, last.scale ?? 1);
      return new Promise((resolve) => setTimeout(() => resolve(true), 160));
    }

    if (!g || this.prefersReduced) {
      this.setTokenPosition(tokenEl, last.x, last.y, last.scale ?? 1);
      this.sfx.hop(0);
      return Promise.resolve(true);
    }

    const epoch = this._fxEpoch;
    tokenEl.dataset.animating = '1';
    tokenEl.style.zIndex = '90';
    const hopDur = this.isSoft ? 0.14 : 0.16;
    const arcLift = this.isSoft ? 26 : 34;
    const startPawnY = tokenEl.classList.contains('is-stacked') ? 0 : -18;
    let prevX = g.getProperty(tokenEl, 'x') || 0;

    return new Promise((resolve) => {
      let settled = false;
      let watchdog = null;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        delete tokenEl.dataset.animating;
        if (pawn) g.set(pawn, { clearProps: 'transform' });
        if (ok && epoch === this._fxEpoch && !document.hidden) {
          this.reactStickers('move', teamColor);
        }
        resolve(ok);
      };

      // Anchor stacked pawn smoothly at its current visual offset before hopping (zero 18% frame-1 snap)
      if (pawn) g.set(pawn, { yPercent: startPawnY });

      const master = g.timeline({
        onComplete: () => finish(epoch === this._fxEpoch),
        onInterrupt: () => finish(false),
      });
      this._trackTimeline(master);

      watchdog = setTimeout(() => {
        if (settled) return;
        master.progress(1, false);
        this.setTokenPosition(tokenEl, last.x, last.y, last.scale ?? 1);
        finish(epoch === this._fxEpoch);
      }, Math.round(waypoints.length * hopDur * 1000 + 1400));

      waypoints.forEach((pt, i) => {
        const startAt = i * hopDur;
        const isLast = i === waypoints.length - 1;
        const stepDur = isLast ? hopDur * 1.15 : hopDur;
        const leanDir = pt.x > prevX ? 7 : pt.x < prevX ? -7 : 0;
        prevX = pt.x;

        master.call(() => {
          if (epoch === this._fxEpoch) this.sfx.hop(i);
        }, null, startAt);

        // Smooth continuous horizontal travel with gentle deceleration into the final square
        master.to(tokenEl, {
          x: pt.x,
          y: pt.y,
          scale: pt.scale ?? 1,
          duration: stepDur,
          ease: isLast ? 'power2.out' : 'sine.inOut',
          force3D: true,
        }, startAt);

        // True parabolic gravity arc matched 1:1 to stepDur (zero sliding after touchdown)
        if (pawn) {
          if (this.isSoft) {
            master.to(pawn, {
              yPercent: -18 - arcLift,
              duration: stepDur * 0.48,
              ease: 'sine.out',
              force3D: true,
            }, startAt)
              .to(pawn, {
                yPercent: -18,
                duration: stepDur * 0.52,
                ease: 'sine.in',
                force3D: true,
              }, startAt + stepDur * 0.48);
          } else {
            master.to(pawn, {
              yPercent: -18 - arcLift,
              rotation: leanDir,
              scaleX: 0.9,
              scaleY: 1.12,
              duration: stepDur * 0.48,
              ease: 'sine.out',
            }, startAt)
              .to(pawn, {
                yPercent: -18,
                rotation: 0,
                scaleX: 1.1,
                scaleY: 0.9,
                duration: stepDur * 0.38,
                ease: 'sine.in',
              }, startAt + stepDur * 0.48)
              .to(pawn, {
                scaleX: 1,
                scaleY: 1,
                duration: stepDur * 0.14,
                ease: 'power2.out',
              }, startAt + stepDur * 0.86);
          }
        }

        master.call(() => {
          if (epoch === this._fxEpoch && !document.hidden) {
            this.spawnTileRipple(pt.cx, pt.cy, teamColor);
          }
        }, null, startAt + stepDur * 0.86);
      });
    });
  }

  /**
   * High-impact Capture Sequence: Hit-stop + Speedlines + 3D Board Dent + 720° Knockback Arc.
   */
  async knockbackToken(tokenEl, destX, destY, impactPt, attackerColor, attackerInk) {
    const g = this.gsap;

    if (document.hidden) {
      this.setTokenPosition(tokenEl, destX, destY, 1);
      return true;
    }

    this.sfx.capture();
    if (!this.isSoft) {
      this.spawnImpactSticker(impactPt.cx, impactPt.cy, '¡KO!', attackerColor, attackerInk);
      this.spawnShards(impactPt.cx, impactPt.cy, attackerColor, 10);
    }

    if (!g || this.prefersReduced) {
      this.setTokenPosition(tokenEl, destX, destY, 1);
      return true;
    }

    const epoch = this._fxEpoch;
    // Skip hit-stop pause in FX Suave so low-end phones never feel frozen on capture
    if (!this.isSoft) {
      await new Promise((r) => setTimeout(r, 65));
      if (epoch !== this._fxEpoch) return false;
    }

    this.triggerSpeedlines(1);
    this.rgbFlash(0.88);
    this.screenShake('heavy');
    this.dynamicBoardTilt(impactPt.col, impactPt.row, 1.8);
    this.reactStickers('capture', attackerColor);

    const curX = g.getProperty(tokenEl, 'x') || impactPt.x;
    const curY = g.getProperty(tokenEl, 'y') || impactPt.y;
    const midX = (curX + destX) / 2;
    const midY = Math.min(curY, destY) - (this.isSoft ? 56 : 90);

    return new Promise((resolve) => {
      let settled = false;
      let watchdog = null;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        delete tokenEl.dataset.animating;
        g.set(tokenEl, { rotation: 0 });
        resolve(ok);
      };

      tokenEl.dataset.animating = '1';
      tokenEl.style.zIndex = '95';
      let anim;
      if (this.isSoft || !window.MotionPathPlugin) {
        // Pure GPU 2-step parabolic arc (zero MotionPathPlugin per-frame math on Kirin 710)
        anim = g.timeline({
          onComplete: () => finish(epoch === this._fxEpoch),
          onInterrupt: () => finish(false),
        });
        anim
          .to(tokenEl, { x: destX, rotation: 360, scale: 1, duration: 0.46, ease: 'power2.inOut', force3D: true }, 0)
          .to(tokenEl, { y: midY, duration: 0.22, ease: 'sine.out', force3D: true }, 0)
          .to(tokenEl, { y: destY, duration: 0.24, ease: 'sine.in', force3D: true }, 0.22);
      } else {
        anim = g.to(tokenEl, {
          motionPath: {
            path: [
              { x: curX, y: curY },
              { x: midX, y: midY },
              { x: destX, y: destY },
            ],
            curviness: 1.4,
          },
          rotation: 720,
          scale: 1,
          duration: 0.54,
          ease: 'power2.inOut',
          force3D: true,
          onComplete: () => finish(epoch === this._fxEpoch),
          onInterrupt: () => finish(false),
        });
      }
      this._trackTimeline(anim);

      watchdog = setTimeout(() => {
        if (settled) return;
        anim.progress(1, false);
        this.setTokenPosition(tokenEl, destX, destY, 1);
        finish(epoch === this._fxEpoch);
      }, 1500);
    });
  }

  /* ========================================================================
     7. Impact Helpers (Shake, Speedlines, RGB Split, Kinetic Banner, Stickers)
     ======================================================================== */

  screenShake(intensity = 'medium') {
    if (!this.gsap || !this.stageCamera || this.prefersReduced) return;
    const isHeavy = intensity === 'heavy';
    const amp = this.isSoft ? (isHeavy ? 8 : 4.5) : (isHeavy ? 14 : 7);
    const rot = this.isSoft ? (isHeavy ? 0.9 : 0.45) : (isHeavy ? 1.8 : 0.85);

    const g = this.gsap;
    if (this._shakeTimeline) this._shakeTimeline.kill();
    const tl = g.timeline({
      onComplete: () => {
        g.set(this.stageCamera, { clearProps: 'transform' });
        this._shakeTimeline = null;
      },
    });
    this._shakeTimeline = tl;
    const steps = isHeavy ? 6 : 4;
    const stepDur = this.isSoft ? 0.055 : 0.045;

    for (let i = 0; i < steps; i++) {
      const decay = 1 - i / steps;
      tl.to(this.stageCamera, {
        x: (i % 2 === 0 ? 1 : -1) * amp * decay,
        y: (i % 3 === 0 ? -1 : 1) * amp * 0.55 * decay,
        rotation: (i % 2 === 0 ? -1 : 1) * rot * decay,
        duration: stepDur,
        ease: 'sine.inOut',
        force3D: true,
      });
    }
    tl.to(this.stageCamera, { x: 0, y: 0, rotation: 0, duration: 0.14, ease: 'power2.out', force3D: true });
  }

  triggerSpeedlines(peak = 0.9) {
    if (!this.gsap || !this.speedlinesEl || this.prefersReduced || this.isSoft) return;
    const g = this.gsap;
    g.killTweensOf(this.speedlinesEl);
    // Animate opacity only so the full-screen conic gradient never re-rasterizes on GPU
    g.fromTo(
      this.speedlinesEl,
      { opacity: peak },
      { opacity: 0, duration: 0.38, ease: 'power3.out' }
    );
  }

  rgbFlash(peakOpacity = 0.6) {
    if (!this.gsap || !this.rgbFlashEl || this.prefersReduced || this.isSoft) return;
    this.gsap.killTweensOf(this.rgbFlashEl);
    this.gsap.fromTo(
      this.rgbFlashEl,
      { opacity: peakOpacity },
      { opacity: 0, duration: 0.28, ease: 'power2.out' }
    );
  }

  kineticSlam(word, subtitle = '', teamColor = '#FF4D3D', teamInk = '#FFFFFF') {
    if (!this.slamLayer || !this.slamWord || !this.slamSub) return;

    this.slamWord.textContent = word;
    this.slamSub.textContent = subtitle;
    this.slamSub.style.display = subtitle ? 'inline-block' : 'none';
    this.slamSub.style.background = teamColor;
    this.slamSub.style.color = teamInk;

    if (!this.gsap || this.prefersReduced) {
      this.slamLayer.style.opacity = '1';
      clearTimeout(this._reducedSlamTimer);
      this._reducedSlamTimer = setTimeout(() => {
        this.slamLayer.style.opacity = '0';
      }, 650);
      return;
    }

    if (this._slamTimeline) this._slamTimeline.kill();

    const g = this.gsap;
    const tl = g.timeline();

    // Scale <= 1.0 with force3D keeps the text rasterized once at native DPR and animated purely on GPU
    tl.set(this.slamLayer, { opacity: 1 })
      .fromTo(
        this.slamWord,
        { scale: 0.72, opacity: 0, y: 18, rotation: -6, force3D: true },
        { scale: 1, opacity: 1, y: 0, rotation: -2, duration: 0.22, ease: 'back.out(2.1)', force3D: true },
        0
      )
      .fromTo(
        this.slamSub,
        { y: 14, opacity: 0, scale: 0.86, force3D: true },
        { y: 0, opacity: 1, scale: 1, duration: 0.2, ease: 'power3.out', force3D: true },
        0.05
      )
      .to(
        [this.slamWord, this.slamSub],
        { opacity: 0, scale: 0.92, y: -16, duration: 0.22, ease: 'power2.in', force3D: true },
        0.62
      )
      .set(this.slamLayer, { opacity: 0 });

    this._slamTimeline = tl;
  }

  spawnTileRipple(cx, cy, color, targetLayer = this.boardFxLayer) {
    if (!targetLayer || this.prefersReduced || this.isSoft) return;
    const el = document.createElement('div');
    el.className = 'fx-ripple';
    el.style.borderColor = color;
    targetLayer.appendChild(el);

    if (this.gsap) {
      this.gsap.fromTo(
        el,
        { x: cx, y: cy, scale: 0.45, opacity: 0.95 },
        {
          scale: 1.65,
          opacity: 0,
          duration: 0.36,
          ease: 'power2.out',
          onComplete: () => el.remove(),
        }
      );
    } else {
      el.remove();
    }
  }

  spawnImpactSticker(cx, cy, label, bgColor = '#FF4D3D', inkColor = '#FFFFFF', targetLayer = this.boardFxLayer) {
    if (!targetLayer) return;
    const el = document.createElement('div');
    el.className = 'fx-impact-sticker';
    el.innerHTML = createImpactStickerSVG(label, bgColor, inkColor);
    targetLayer.appendChild(el);

    const rot = Math.round(Math.random() * 16 - 8);
    if (this.gsap && !this.prefersReduced) {
      const g = this.gsap;
      g.fromTo(
        el,
        { x: cx, y: cy, xPercent: -50, yPercent: -50, scale: 0.55, rotation: -16, opacity: 0 },
        {
          y: cy - 34,
          scale: 1.06,
          rotation: rot,
          opacity: 1,
          duration: 0.26,
          ease: 'back.out(2.5)',
          onComplete: () => {
            g.to(el, {
              y: cy - 64,
              opacity: 0,
              scale: 0.88,
              duration: 0.3,
              delay: 0.46,
              ease: 'power2.in',
              onComplete: () => el.remove(),
            });
          },
        }
      );
    } else {
      el.style.transform = `translate3d(${cx}px, ${cy - 24}px, 0) translate(-50%, -50%)`;
      setTimeout(() => el.remove(), 700);
    }
  }

  spawnShards(cx, cy, color, count = 10, targetLayer = this.boardFxLayer) {
    if (!targetLayer || !this.gsap || this.prefersReduced || this.isSoft) return;
    const total = Math.min(count, 10);
    const palette = [color, '#FBF9F5', '#FFB800', '#3B82FF', '#14D98E'];
    const frag = document.createDocumentFragment();
    const shards = [];

    for (let i = 0; i < total; i++) {
      const el = document.createElement('div');
      el.className = 'fx-shard';
      el.style.background = palette[i % palette.length];
      el.style.borderRadius = i % 2 === 0 ? '50%' : '3px';
      frag.appendChild(el);
      shards.push(el);
    }
    // Single DOM append avoids N forced style recalcs mid-frame
    targetLayer.appendChild(frag);

    shards.forEach((el, i) => {
      const angle = (Math.PI * 2 * i) / total + (Math.random() * 0.35 - 0.175);
      const dist = 38 + Math.random() * 54;
      this.gsap.fromTo(
        el,
        { x: cx, y: cy, scale: 1, rotation: 0, opacity: 1 },
        {
          x: cx + Math.cos(angle) * dist,
          y: cy + Math.sin(angle) * dist,
          scale: 0.15,
          rotation: Math.random() * 240 - 120,
          opacity: 0,
          duration: 0.42 + Math.random() * 0.14,
          ease: 'power3.out',
          onComplete: () => el.remove(),
        }
      );
    });
  }

  /**
   * Comic Starburst Onomatopoeia over the team's Yard (1.0s hold):
   * - Takes the chosen emote's own color palette (emote.bg / emote.ink)
   * - Text-based emotes (SKILL?, JAJA!, EZ!, F) fuse directly into the starburst with zero duplicate white borders/text
   * - Face/icon emotes fuse their SVG cleanly into the starburst without redundant white inner strokes
   */
  spawnYardMemeEmote(cx, cy, emote, teamId) {
    if (!this.boardFxLayer) return;
    const team = TEAMS[teamId] || TEAMS[0];
    const bg = emote.bg || team.color;
    const ink = emote.ink || team.ink;

    const existing = this.boardFxLayer.querySelector(`.fx-yard-emote[data-team="${teamId}"]`);
    if (existing) {
      if (this.gsap) this.gsap.killTweensOf(existing);
      existing.remove();
    }

    const isFused = Boolean(emote.fusedText);
    const innerHtml = isFused
      ? `<span class="fx-yard-emote-msg fx-yard-emote-msg--fused" style="color:${ink}">${emote.fusedText}</span>`
      : `
        <span class="fx-yard-emote-art">${emote.svg}</span>
        <span class="fx-yard-emote-msg" style="color:${ink}">${emote.label.toUpperCase()}</span>
      `;

    const el = document.createElement('div');
    el.className = `fx-yard-emote ${isFused ? 'is-fused' : ''}`;
    el.dataset.team = String(teamId);
    el.innerHTML = `
      <div class="yard-comic-burst">
        <svg class="yard-comic-bg" viewBox="0 0 180 126" fill="none" aria-hidden="true">
          <path d="M90 6l16 21 28-12-5 28 31 9-22 23 17 24-31 1-9 20-25-16-25 16-9-20-31-1 17-24-22-23 31-9-5-28 28 12L90 6z"
                fill="${bg}" stroke="#FBF9F5" stroke-width="6.5" stroke-linejoin="round"/>
        </svg>
        <div class="yard-comic-content">${innerHtml}</div>
      </div>
    `;
    this.boardFxLayer.appendChild(el);

    const rot = Math.round(Math.random() * 10 - 5);
    if (this.gsap && !this.prefersReduced) {
      const g = this.gsap;
      const tl = g.timeline({ onComplete: () => el.remove() });
      tl.fromTo(
        el,
        { x: cx, y: cy + 10, xPercent: -50, yPercent: -50, scale: 0.45, rotation: -12, opacity: 0 },
        { y: cy, scale: 1, rotation: rot, opacity: 1, duration: 0.22, ease: 'back.out(2.2)' }
      ).to(el, {
        y: cy - 16,
        scale: 0.88,
        opacity: 0,
        duration: 0.22,
        delay: 1.0,
        ease: 'power2.in',
      });
    } else {
      el.style.transform = `translate3d(${cx}px, ${cy}px, 0) translate(-50%, -50%)`;
      setTimeout(() => el.remove(), 1100);
    }
  }

  /**
   * Online Quick Chat Bubble rendered strictly over the sender's Yard.
   * Uses textContent only (XSS-safe) and stays visible ~2.6s for comfortable reading.
   */
  spawnYardChatBubble(cx, cy, text, teamId) {
    if (!this.boardFxLayer) return;
    const team = TEAMS[teamId] || TEAMS[0];

    const existing = this.boardFxLayer.querySelector(`.fx-yard-chat[data-team="${teamId}"]`);
    if (existing) {
      if (this.gsap) this.gsap.killTweensOf(existing);
      existing.remove();
    }

    const el = document.createElement('div');
    el.className = 'fx-yard-chat';
    el.dataset.team = String(teamId);
    el.style.borderColor = team.color;
    el.textContent = text;
    this.boardFxLayer.appendChild(el);

    if (this.gsap && !this.prefersReduced) {
      const g = this.gsap;
      const tl = g.timeline({ onComplete: () => el.remove() });
      tl.fromTo(
        el,
        { x: cx, y: cy + 10, xPercent: -50, yPercent: -50, scale: 0.78, opacity: 0, force3D: true },
        { y: cy - 4, scale: 1, opacity: 1, duration: 0.22, ease: 'back.out(1.7)', force3D: true }
      ).to(el, {
        y: cy - 18,
        scale: 0.92,
        opacity: 0,
        duration: 0.22,
        delay: 2.5,
        ease: 'power2.in',
        force3D: true,
      });
    } else {
      el.style.transform = `translate3d(${cx}px, ${cy}px, 0) translate(-50%, -50%)`;
      setTimeout(() => el.remove(), 2600);
    }
  }

  /**
   * Online-Only Player Interaction Choreography (Avatar-to-Avatar in Viewport Overlay)
   * Renders strictly inside #interact-fx-layer (position: fixed) so ZERO layout metrics are touched.
   */
  playPlayerInteraction(fromPt, toPt, item, targetCardEl = null) {
    const layer = this.interactFxLayer || this.boardFxLayer;
    if (!layer || !item) return;
    const g = this.gsap;
    const calloutX = Math.max(76, Math.min(window.innerWidth - 76, toPt.cx));
    const calloutY = Math.max(66, toPt.cy - 18);

    if (document.hidden) return;
    if (!g || this.prefersReduced) {
      this.spawnImpactSticker(calloutX, calloutY, item.callout || item.label.toUpperCase(), item.color, item.ink, layer);
      return;
    }

    const shakeCard = () => {
      if (!targetCardEl) return;
      g.fromTo(
        targetCardEl,
        { x: -6, rotation: -1.5 },
        { x: 0, rotation: 0, duration: 0.36, ease: 'elastic.out(1.2, 0.35)', clearProps: 'transform' }
      );
    };

    const spawnParticles = (svgHtml, count, opts = {}) => {
      const { spread = 52, liftY = -36, dur = 0.72 } = opts;
      const total = this.isSoft ? Math.min(count, 4) : count;
      const frag = document.createDocumentFragment();
      const nodes = [];
      for (let i = 0; i < total; i++) {
        const p = document.createElement('div');
        p.className = 'fx-interact-particle';
        p.innerHTML = svgHtml;
        frag.appendChild(p);
        nodes.push(p);
      }
      layer.appendChild(frag);
      nodes.forEach((p, i) => {
        const ang = (Math.PI * 2 * i) / total + (Math.random() * 0.4 - 0.2);
        const dx = Math.cos(ang) * (spread * (0.55 + Math.random() * 0.55));
        const dy = Math.sin(ang) * (spread * 0.5) + liftY * (0.6 + Math.random() * 0.5);
        g.fromTo(
          p,
          { x: toPt.cx, y: toPt.cy, xPercent: -50, yPercent: -50, scale: 0.4, opacity: 1, rotation: Math.random() * 40 - 20, force3D: true },
          {
            x: toPt.cx + dx,
            y: toPt.cy + dy,
            scale: 1.05,
            rotation: Math.random() * 140 - 70,
            opacity: 0,
            duration: dur + Math.random() * 0.25,
            ease: 'power2.out',
            force3D: true,
            onComplete: () => p.remove(),
          }
        );
      });
    };

    const spawnSplat = (svgHtml) => {
      const sp = document.createElement('div');
      sp.className = 'fx-interact-splat';
      sp.innerHTML = svgHtml;
      layer.appendChild(sp);
      g.fromTo(
        sp,
        { x: toPt.cx, y: toPt.cy, xPercent: -50, yPercent: -50, scale: 0.3, opacity: 0, force3D: true },
        {
          scale: 1.06,
          opacity: 1,
          duration: 0.18,
          ease: 'back.out(2.2)',
          force3D: true,
          onComplete: () => {
            g.to(sp, {
              y: toPt.cy + 14,
              opacity: 0,
              duration: 0.55,
              delay: 0.85,
              ease: 'power1.in',
              force3D: true,
              onComplete: () => sp.remove(),
            });
          },
        }
      );
    };

    const actor = document.createElement('div');
    actor.className = 'fx-interact-actor';
    actor.innerHTML = item.svg;
    layer.appendChild(actor);

    const midX = (fromPt.cx + toPt.cx) / 2;
    const midY = Math.max(44, Math.min(fromPt.cy, toPt.cy) - 86);
    const motionToTarget = window.MotionPathPlugin
      ? {
          motionPath: {
            path: [
              { x: fromPt.cx, y: fromPt.cy },
              { x: midX, y: midY },
              { x: toPt.cx, y: toPt.cy },
            ],
            curviness: 1.35,
          },
        }
      : { x: toPt.cx, y: toPt.cy };

    const tl = g.timeline({ onComplete: () => actor.remove() });
    this._trackTimeline(tl);

    if (item.kind === 'throw_hit' || item.kind === 'punch') {
      this.sfx.whoosh();
      const isPunch = item.kind === 'punch';
      tl.set(actor, { x: fromPt.cx, y: fromPt.cy, xPercent: -50, yPercent: -50, scale: 0.6, opacity: 0 })
        .to(actor, { opacity: 1, duration: 0.08 }, 0)
        .to(actor, {
          ...(isPunch ? { x: toPt.cx, y: toPt.cy } : motionToTarget),
          scale: isPunch ? 1.42 : 1.22,
          rotation: isPunch ? -14 : 540,
          duration: isPunch ? 0.34 : 0.48,
          ease: isPunch ? 'power3.in' : 'power2.inOut',
          onComplete: () => {
            if (isPunch) this.sfx.interactPunch();
            else this.sfx.interactChancla();
            shakeCard();
            this.spawnTileRipple(toPt.cx, toPt.cy, item.color, layer);
            this.spawnShards(toPt.cx, toPt.cy, item.color, 8, layer);
            this.spawnImpactSticker(calloutX, calloutY, item.callout, item.color, item.ink, layer);
          },
        }, 0)
        .to(actor, { scale: 0.72, y: toPt.cy + 18, opacity: 0, duration: 0.28, ease: 'power2.in' });
    } else if (item.kind === 'splat_tomato' || item.kind === 'splat_egg') {
      this.sfx.whoosh();
      const isTomato = item.kind === 'splat_tomato';
      const splatSvg = isTomato ? INTERACTION_EFFECT_SVGS.tomatoSplat : INTERACTION_EFFECT_SVGS.eggSplat;
      tl.set(actor, { x: fromPt.cx, y: fromPt.cy, xPercent: -50, yPercent: -50, scale: 0.65, opacity: 0 })
        .to(actor, { opacity: 1, duration: 0.08 }, 0)
        .to(actor, {
          ...motionToTarget,
          scale: 1.15,
          rotation: 360,
          duration: 0.48,
          ease: 'power2.inOut',
          onComplete: () => {
            if (isTomato) this.sfx.interactTomato();
            else this.sfx.interactEgg();
            shakeCard();
            spawnSplat(splatSvg);
            this.spawnImpactSticker(calloutX, calloutY, item.callout, item.color, item.ink, layer);
          },
        }, 0)
        .to(actor, { scaleX: 1.45, scaleY: 0.35, opacity: 0, duration: 0.12 });
    } else if (item.kind === 'sweep') {
      this.sfx.interactBroom();
      tl.set(actor, { x: toPt.cx + 22, y: toPt.cy - 8, xPercent: -50, yPercent: -50, scale: 0.5, rotation: 22, opacity: 0 })
        .to(actor, { opacity: 1, scale: 1.18, duration: 0.16, ease: 'back.out(2)' })
        .to(actor, {
          x: toPt.cx - 22,
          rotation: -24,
          duration: 0.2,
          ease: 'sine.inOut',
          onStart: () => spawnParticles(INTERACTION_EFFECT_SVGS.dust, 4, { spread: 36, liftY: -10, dur: 0.5 }),
        })
        .to(actor, {
          x: toPt.cx + 22,
          rotation: 24,
          duration: 0.2,
          ease: 'sine.inOut',
          onStart: () => {
            this.sfx.interactBroom();
            spawnParticles(INTERACTION_EFFECT_SVGS.dust, 4, { spread: 38, liftY: -14, dur: 0.5 });
          },
        })
        .to(actor, {
          x: toPt.cx - 18,
          rotation: -20,
          duration: 0.2,
          ease: 'sine.inOut',
          onComplete: () => this.spawnImpactSticker(calloutX, calloutY, item.callout, item.color, item.ink, layer),
        })
        .to(actor, { opacity: 0, scale: 0.7, duration: 0.22 });
    } else if (item.kind === 'pour') {
      tl.set(actor, { x: toPt.cx + 20, y: Math.max(36, toPt.cy - 34), xPercent: -50, yPercent: -50, scale: 0.5, rotation: 0, opacity: 0 })
        .to(actor, { opacity: 1, scale: 1.15, duration: 0.18, ease: 'back.out(2)' })
        .to(actor, {
          rotation: -62,
          duration: 0.26,
          ease: 'power2.out',
          onComplete: () => {
            this.sfx.interactTea();
            spawnSplat(INTERACTION_EFFECT_SVGS.teaSplash);
            this.spawnImpactSticker(calloutX, calloutY, item.callout, item.color, item.ink, layer);
          },
        })
        .to(actor, { rotation: -48, duration: 0.35 })
        .to(actor, { opacity: 0, y: Math.max(24, toPt.cy - 46), duration: 0.22 });
    } else if (item.kind === 'petals' || item.kind === 'hearts') {
      const isHearts = item.kind === 'hearts';
      this.sfx.whoosh();
      const particleSvg = isHearts ? INTERACTION_EFFECT_SVGS.miniHeart : INTERACTION_EFFECT_SVGS.petal;
      tl.set(actor, { x: fromPt.cx, y: fromPt.cy, xPercent: -50, yPercent: -50, scale: 0.55, opacity: 0 })
        .to(actor, { opacity: 1, duration: 0.1 }, 0)
        .to(actor, {
          ...motionToTarget,
          scale: 1.24,
          rotation: isHearts ? 0 : 18,
          duration: 0.54,
          ease: 'power2.out',
          onComplete: () => {
            if (isHearts) this.sfx.interactHeart();
            else this.sfx.interactFlowers();
            spawnParticles(particleSvg, 8, { spread: 58, liftY: -40, dur: 0.85 });
            this.spawnTileRipple(toPt.cx, toPt.cy, item.color, layer);
          },
        }, 0)
        .to(actor, { scale: 1.38, duration: 0.14, yoyo: true, repeat: 1, ease: 'sine.inOut' })
        .to(actor, { y: toPt.cy - 18, opacity: 0, scale: 0.85, duration: 0.26 });
    } else if (item.kind === 'slap') {
      tl.set(actor, { x: toPt.cx + 22, y: toPt.cy - 14, xPercent: -50, yPercent: -50, scale: 1.3, rotation: 36, opacity: 0 })
        .to(actor, { opacity: 1, duration: 0.12 })
        .to(actor, {
          x: toPt.cx - 4,
          y: toPt.cy + 4,
          rotation: -18,
          scale: 1.05,
          duration: 0.12,
          ease: 'power4.in',
          onComplete: () => {
            this.sfx.interactSlap();
            shakeCard();
            this.spawnTileRipple(toPt.cx, toPt.cy, item.color, layer);
            this.spawnImpactSticker(calloutX, calloutY, item.callout, item.color, item.ink, layer);
          },
        })
        .to(actor, { scale: 0.8, opacity: 0, duration: 0.26, delay: 0.18 });
    } else {
      // 'shush' (silencio)
      this.sfx.interactShush();
      tl.set(actor, { x: toPt.cx, y: toPt.cy + 10, xPercent: -50, yPercent: -50, scale: 0.45, opacity: 0 })
        .to(actor, {
          y: toPt.cy,
          scale: 1.22,
          opacity: 1,
          duration: 0.24,
          ease: 'back.out(2.2)',
          onComplete: () => {
            this.spawnTileRipple(toPt.cx, toPt.cy, item.color, layer);
            this.spawnImpactSticker(calloutX, calloutY, item.callout, item.color, item.ink, layer);
          },
        })
        .to(actor, { rotation: -6, duration: 0.14, yoyo: true, repeat: 3, ease: 'sine.inOut' })
        .to(actor, { y: toPt.cy - 14, opacity: 0, scale: 0.85, duration: 0.24 });
    }
  }

  animateCounters(containerEl) {
    if (!this.gsap || this.prefersReduced || !containerEl) return;
    containerEl.querySelectorAll('[data-count-to]').forEach((el) => {
      const target = Number(el.dataset.countTo || 0);
      const obj = { val: 0 };
      this.gsap.to(obj, {
        val: target,
        duration: 0.7,
        ease: 'power2.out',
        onUpdate: () => {
          el.textContent = String(Math.round(obj.val));
        },
      });
    });
  }

  cellToCenterPx(col, row) {
    const inner = this.boardFxLayer ? this.boardFxLayer.clientWidth : 450;
    const cell = inner / BOARD_SIZE;
    return {
      cx: (col + 0.5) * cell,
      cy: (row + 0.5) * cell,
    };
  }
}
