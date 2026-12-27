import { useEffect, useState } from "react";

// Tiles past the first few hold back posters, waveforms and captions until the
// first video plays, so ~90 small requests do not queue ahead of its stream.
const HEAD_START_MS = 500;
const FALLBACK_MS = 4000;

let started = false;
const waiting = new Set<() => void>();

function markStarted() {
  if (started) return;
  started = true;
  document.removeEventListener("playing", onPlaying, true);
  waiting.forEach((fn) => fn());
  waiting.clear();
}

function onPlaying(e: Event) {
  if (!(e.target instanceof HTMLVideoElement)) return;
  window.setTimeout(markStarted, HEAD_START_MS);
}

document.addEventListener("playing", onPlaying, true);
// Autoplay can be refused until a tap; the rest still loads after a while.
window.setTimeout(markStarted, FALLBACK_MS);

/** True once the first feed video plays (or after a fallback delay). */
export function useFeedStarted(): boolean {
  const [on, setOn] = useState(started);
  useEffect(() => {
    if (started) {
      setOn(true);
      return;
    }
    const fn = () => setOn(true);
    waiting.add(fn);
    return () => {
      waiting.delete(fn);
    };
  }, []);
  return on;
}
