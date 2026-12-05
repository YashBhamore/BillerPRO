import { useEffect } from 'react';

// When the on-screen keyboard opens, keep the app inside the space above it
// instead of letting the browser slide the whole page around.
//
// iPhone home-screen apps do not shrink the page for the keyboard: they
// scroll the screen up and down to keep the text box visible, which looked
// like the app zooming and jumping (seen on "Edit target"). Android shrinks
// the page (viewport meta: interactive-widget=resizes-content); this code is
// harmless there and covers older Chrome.
//
// While typing: the app is sized to the visible area, the page itself is
// kept from scrolling, the text box is scrolled into view inside the app,
// the tab bar is hidden (#root.kb-open, see index.css) to free space, and
// bottom sheets sit on top of the keyboard (--kb).
// Touch screens only, and only while a text box has focus, so resizing a
// desktop window never hides the tab bar.
export function useKeyboardShell() {
  useEffect(() => {
    const vv = window.visualViewport;
    const root = document.getElementById('root');
    if (!vv || !root || !window.matchMedia?.('(pointer: coarse)').matches) return;

    let full = vv.height;          // tallest height seen = keyboard closed
    let open = false;
    const typing = () => {
      const el = document.activeElement as HTMLElement | null;
      return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
        && !['checkbox', 'radio', 'file', 'button', 'submit'].includes((el as HTMLInputElement).type);
    };

    const sync = () => {
      if (!typing()) full = Math.max(full, vv.height);
      const nowOpen = typing() && vv.height < full * 0.85;
      if (nowOpen) {
        if (window.scrollY) window.scrollTo(0, 0);     // the page must not slide
        root.style.height = `${vv.height}px`;
        root.style.transform = vv.offsetTop ? `translateY(${vv.offsetTop}px)` : '';
      } else {
        root.style.height = '';
        root.style.transform = '';
      }
      root.classList.toggle('kb-open', nowOpen);
      // Bottom sheets live outside #root (Portal); they rise above the
      // keyboard by this much (0 on Android, where the page itself shrinks).
      const kb = nowOpen ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) : 0;
      document.documentElement.style.setProperty('--kb', `${kb}px`);
      if (nowOpen && !open) {
        const el = document.activeElement as HTMLElement | null;
        requestAnimationFrame(() => el?.scrollIntoView?.({ block: 'center', behavior: 'smooth' }));
      }
      open = nowOpen;
    };
    const rotate = () => { full = 0; setTimeout(sync, 350); };
    const blur = () => setTimeout(sync, 50);   // focus may move to the next box

    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
    window.addEventListener('orientationchange', rotate);
    document.addEventListener('focusin', sync);
    document.addEventListener('focusout', blur);
    return () => {
      vv.removeEventListener('resize', sync);
      vv.removeEventListener('scroll', sync);
      window.removeEventListener('orientationchange', rotate);
      document.removeEventListener('focusin', sync);
      document.removeEventListener('focusout', blur);
    };
  }, []);
}
