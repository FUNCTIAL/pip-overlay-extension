/**
 * PiP Overlay — content.js
 * Firefox-style Picture-in-Picture overlay.
 *  - Syncs visibility with the player's native controls (not hover)
 *  - Hides when video scrolls out of viewport
 *  - Works on YouTube, Twitch, Twitter/X, and generic players
 */

(function () {
  'use strict';

  if (window.__pipOverlayInit) return;
  window.__pipOverlayInit = true;

  const tracked = new WeakMap();

  /* ─── Detect YouTube ─────────────────────────────────────────────── */
  const IS_YOUTUBE = location.hostname.includes('youtube.com');

  /* ─── SVG icon ───────────────────────────────────────────────────── */
  function makeSVG() {
    return `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
      <rect x="2" y="4" width="20" height="14" rx="2" stroke="white" stroke-width="1.6" fill="none"/>
      <rect x="13" y="10.5" width="7" height="5" rx="1" fill="white"/>
    </svg>`;
  }

  /* ─── Create the button ──────────────────────────────────────────── */
  function createButton(video) {
    const btn = document.createElement('button');
    btn.className = 'pip-overlay-btn';
    btn.innerHTML = makeSVG();
    btn.setAttribute('aria-label', 'Watch in Picture-in-Picture');

    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      e.preventDefault();
      try {
        if (document.pictureInPictureElement === video) {
          await document.exitPictureInPicture();
          btn.classList.remove('pip-active');
        } else {
          if (document.pictureInPictureElement) await document.exitPictureInPicture();
          // YouTube disables PiP via attribute — temporarily lift it
          const wasDisabled = video.disablePictureInPicture;
          if (wasDisabled) video.disablePictureInPicture = false;
          await video.requestPictureInPicture();
          if (wasDisabled) video.disablePictureInPicture = true;
          btn.classList.add('pip-active');
        }
      } catch (err) {
        console.warn('[PiP Overlay]', err.message);
      }
    });

    video.addEventListener('leavepictureinpicture', () => {
      btn.classList.remove('pip-active');
    });

    return btn;
  }

  /* ─── Find the player container ─────────────────────────────────── */
  function findPlayerContainer(video) {
    if (IS_YOUTUBE) {
      const ytPlayer = video.closest('.html5-video-player, #movie_player, ytd-player');
      if (ytPlayer) return ytPlayer;
    }

    // Walk up — find positioned ancestor that closely wraps the video
    let node = video.parentElement;
    while (node && node !== document.body) {
      const style = window.getComputedStyle(node);
      if (['relative', 'absolute', 'fixed', 'sticky'].includes(style.position)) {
        const r = node.getBoundingClientRect();
        const vr = video.getBoundingClientRect();
        if (r.width >= vr.width * 0.8 && r.height >= vr.height * 0.8) {
          return node;
        }
      }
      node = node.parentElement;
    }
    return null;
  }

  /* ─── Attach button to DOM ───────────────────────────────────────── */
  function attachButton(video, btn) {
    const container = findPlayerContainer(video);

    if (container) {
      const pos = window.getComputedStyle(container).position;
      if (pos === 'static') container.style.position = 'relative';
      container.appendChild(btn);
      btn.dataset.attached = 'container';
    } else {
      // Fixed fallback
      btn.style.position = 'fixed';
      document.body.appendChild(btn);
      btn.dataset.attached = 'fixed';

      const sync = () => {
        const r = video.getBoundingClientRect();
        btn.style.left = `${r.right - 64}px`;
        btn.style.top  = `${r.bottom - 90}px`;
      };
      sync();
      let rafId;
      const loop = () => { sync(); rafId = requestAnimationFrame(loop); };
      rafId = requestAnimationFrame(loop);
      btn._cancelRaf = () => cancelAnimationFrame(rafId);
    }
  }

  /* ─── Find the controls element ─────────────────────────────────── */
  function findControls(video, container) {
    if (IS_YOUTUBE) {
      return container?.querySelector('.ytp-chrome-bottom, .ytp-gradient-bottom') ?? null;
    }
    if (!container) return null;

    const candidates = container.querySelectorAll([
      '[class*="control"]',
      '[class*="Control"]',
      '[class*="toolbar"]',
      '[class*="Toolbar"]',
      '[class*="chrome"]',
      '[class*="bottom"]',
      '[class*="Bottom"]',
    ].join(','));

    let best = null, bestBottom = -Infinity;
    const cr = container.getBoundingClientRect();
    for (const el of candidates) {
      if (el === container) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom > bestBottom && r.width > cr.width * 0.4) {
        best = el;
        bestBottom = r.bottom;
      }
    }
    return best;
  }

  /* ─── Controls visibility watcher ───────────────────────────────── */
  function setupControlsWatcher(video, btn, container) {
    let inView = false;
    let hideTimer = null;

    function show() {
      clearTimeout(hideTimer);
      if (inView) btn.classList.add('pip-visible');
    }

    function hide(delay = 0) {
      clearTimeout(hideTimer);
      if (delay > 0) {
        hideTimer = setTimeout(() => btn.classList.remove('pip-visible'), delay);
      } else {
        btn.classList.remove('pip-visible');
      }
    }

    // ── YouTube: watch .ytp-autohide class on player ──────────────────────
    let ytObserver = null;
    if (IS_YOUTUBE && container) {
      const ytCheck = () => {
        // ytp-autohide = controls hidden
        const controlsHidden = container.classList.contains('ytp-autohide');
        controlsHidden ? hide(0) : show();
      };
      ytObserver = new MutationObserver(ytCheck);
      ytObserver.observe(container, { attributes: true, attributeFilter: ['class'] });
      // Also watch the video player root one level up
      const ytRoot = container.closest('ytd-player, #player') || container.parentElement;
      if (ytRoot && ytRoot !== container) {
        ytObserver.observe(ytRoot, { attributes: true, attributeFilter: ['class'] });
      }
      ytCheck(); // initial state
    }

    // ── Generic: watch controls opacity/class changes ─────────────────────
    let attrObserver = null;
    const controls = findControls(video, container);
    if (controls && !IS_YOUTUBE) {
      let lastVisible = null;
      const checkControlsVisible = () => {
        const s = window.getComputedStyle(controls);
        const op = parseFloat(s.opacity);
        const vis = s.display !== 'none' && s.visibility !== 'hidden' && op > 0.15;
        if (vis !== lastVisible) {
          lastVisible = vis;
          vis ? show() : hide(0);
        }
      };
      attrObserver = new MutationObserver(checkControlsVisible);
      attrObserver.observe(controls, { attributes: true, attributeFilter: ['class', 'style'] });
      if (container) {
        attrObserver.observe(container, { attributes: true, attributeFilter: ['class', 'style'] });
      }
      checkControlsVisible();
    }

    // ── Fallback: mousemove idle (when no controls element found and not YT) ─
    if (!controls && !IS_YOUTUBE) {
      let idleTimer;
      const target = container || video;
      const onMove = () => {
        show();
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => hide(0), 1000);
      };
      target.addEventListener('mousemove', onMove, { passive: true });
      target.addEventListener('mouseenter', () => show(), { passive: true });
      target.addEventListener('mouseleave', () => hide(200), { passive: true });
      btn._fallbackCleanup = () => {
        target.removeEventListener('mousemove', onMove);
        clearTimeout(idleTimer);
      };
    }

    // ── IntersectionObserver: hide when scrolled out of view ─────────────
    const ioObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        inView = entry.isIntersecting && entry.intersectionRatio > 0.3;
        if (!inView) hide(0);
      }
    }, { threshold: [0, 0.3, 1] });
    ioObserver.observe(video);

    return { attrObserver, ioObserver, ytObserver };
  }

  /* ─── Track one video ────────────────────────────────────────────── */
  function trackVideo(video) {
    if (tracked.has(video)) return;
    tracked.set(video, null);

    const init = () => {
      const r = video.getBoundingClientRect();
      if (r.width < 200 || r.height < 100) return;

      const btn       = createButton(video);
      const container = findPlayerContainer(video);

      attachButton(video, btn);
      const observers = setupControlsWatcher(video, btn, container);
      tracked.set(video, { btn, observers });
    };

    if (video.readyState >= 1) {
      init();
    } else {
      video.addEventListener('loadedmetadata', init, { once: true });
    }
  }

  /* ─── Untrack ────────────────────────────────────────────────────── */
  function untrackVideo(video) {
    const data = tracked.get(video);
    if (!data) { tracked.delete(video); return; }
    const { btn, observers } = data;
    observers?.attrObserver?.disconnect();
    observers?.ioObserver?.disconnect();
    observers?.ytObserver?.disconnect();
    btn?._cancelRaf?.();
    btn?._fallbackCleanup?.();
    btn?.remove();
    tracked.delete(video);
  }

  /* ─── Scan + observe DOM ─────────────────────────────────────────── */
  function scanVideos() {
    document.querySelectorAll('video').forEach(trackVideo);
  }

  const domObserver = new MutationObserver((mutations) => {
    let needsScan = false;
    for (const m of mutations) {
      m.addedNodes.forEach(n => {
        if (n.nodeType !== 1) return;
        if (n.tagName === 'VIDEO') trackVideo(n);
        else if (n.querySelector?.('video')) needsScan = true;
      });
      m.removedNodes.forEach(n => {
        if (n.nodeType !== 1) return;
        if (n.tagName === 'VIDEO') untrackVideo(n);
        n.querySelectorAll?.('video').forEach(untrackVideo);
      });
    }
    if (needsScan) scanVideos();
  });

  domObserver.observe(document.documentElement, { childList: true, subtree: true });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scanVideos);
  } else {
    scanVideos();
  }

  // Staggered rescans for late-loading players
  setTimeout(scanVideos, 1000);
  setTimeout(scanVideos, 3000);
  setTimeout(scanVideos, 6000);

})();
