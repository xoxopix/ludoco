/**
 * LUDOCO — Application Entry Point
 */

import { SoundFX } from './audio.js';
import { FXEngine } from './fx.js';
import { LocalGameAdapter } from './game-adapter.js';
import { OnlineGameAdapter } from './online-adapter.js';
import { UIController } from './ui.js';

function boot() {
  const sfx = new SoundFX();
  const fx = new FXEngine(sfx);
  const localAdapter = new LocalGameAdapter();
  const onlineAdapter = new OnlineGameAdapter();
  const ui = new UIController(localAdapter, fx, sfx, onlineAdapter);

  fx.playIntroCurtain();

  window.__LUDOCO__ = { adapter: localAdapter, onlineAdapter, fx, sfx, ui };
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
