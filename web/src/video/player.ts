// One <video> per take, handed from the processing view to the result view.
// Chromium does not start loading a new <video> in a hidden tab that has not played media yet, so when
// the user switches away during processing a fresh element in the result view would sit empty until
// they come back. Reusing the element that is already loaded avoids that and skips a second load.
import { loadVideo } from './frames';

let held: { key: string; el: HTMLVideoElement } | null = null;

/** The take's player, loaded from the first source that works; the held element is reused when ready. */
export async function takePlayer(key: string, sources: string[]): Promise<HTMLVideoElement> {
  if (held && held.key === key && held.el.readyState >= 2 && !held.el.error) return held.el;
  releasePlayer();
  const el = document.createElement('video');
  let err: unknown = new Error('no video source');
  for (const src of sources) {
    try {
      await loadVideo(el, src);
      held = { key, el };
      return el;
    } catch (e) {
      err = e;
    }
  }
  el.removeAttribute('src');
  el.load();
  throw err;
}

/** Stops the held player and frees its decoder. */
export function releasePlayer(): void {
  if (!held) return;
  const { el } = held;
  held = null;
  el.pause();
  el.removeAttribute('src');
  el.load();
  el.remove();
}
