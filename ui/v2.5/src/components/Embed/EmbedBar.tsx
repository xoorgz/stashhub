import React, { useContext, useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { ConfigurationContext } from "src/hooks/Config";
import { MuteOffIcon, MuteOnIcon, NewIcon } from "../Feed/icons";
import { ACTIVE_EVENT, NEW_KEY, readFlag, writeFlag } from "../TopRightBar/FeedChipIsland";
import "./EmbedBar.scss";

/** True when another app shows stashhub in a frame. */
export const EMBEDDED = (() => {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
})();
// Before the first render, so the feed measures its tiles at the framed height.
if (EMBEDDED) document.documentElement.classList.add("is-embedded");

/** Origin of the app around stashhub once it asks for what plays; nothing is sent before. */
let reportTo: string | null = null;
export const reportWatch = (msg: Record<string, unknown>) => {
  if (reportTo) window.parent.postMessage({ stashhub: "watch", ...msg }, reportTo);
};
/** The app around stashhub, learned from its first message; the chip mirror goes there. */
let hostOrigin: string | null = null;
/** The app can shrink stashhub into a small window of its own (it says so on load). */
let canShrink = false;
const CAPS_EVENT = "stashhub:caps";
const ISLAND = ".topright-island-row";
const CHIPS = ".feed-chip-island .feed-chip-island-btn";

/** The filter chips and where their row sits, so the app can mirror them in its
 *  own bar (small window) or line its buttons up beside them (full screen). */
let chipsQueued = false;
const postChips = () => {
  chipsQueued = false;
  if (!hostOrigin) return;
  const row = document.querySelector(ISLAND)?.getBoundingClientRect();
  const chips = Array.from(document.querySelectorAll<HTMLButtonElement>(CHIPS)).map((b) => ({
    title: b.getAttribute("title") || "",
    active: b.getAttribute("aria-pressed") === "true",
    icon: b.innerHTML,
  }));
  const msg = { stashhub: "chips", chips,
    row: row && row.width ? { left: Math.round(row.left), top: Math.round(row.top), height: Math.round(row.height) } : null };
  // The feed changes classes all the time; only a real change goes out.
  const sig = JSON.stringify(msg);
  if (sig === lastChips) return;
  lastChips = sig;
  window.parent.postMessage(msg, hostOrigin);
};
let lastChips = "";
const queueChips = () => {
  if (chipsQueued) return;
  chipsQueued = true;
  requestAnimationFrame(postChips);
};

if (EMBEDDED) {
  window.addEventListener("message", (e) => {
    if (e.source !== window.parent) return;
    if (!hostOrigin) {
      hostOrigin = e.origin;
      new MutationObserver(queueChips).observe(document.body,
        { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-pressed", "class"] });
      window.addEventListener("resize", queueChips);
    }
    if (e.data?.stashhub === "chip") document.querySelectorAll<HTMLButtonElement>(CHIPS)[Number(e.data.index)]?.click();
    if (e.data?.stashhub === "caps") {
      canShrink = !!e.data.shrink;
      window.dispatchEvent(new Event(CAPS_EVENT));
    }
    // Only while the app asks, i.e. while it is watching along; off stops every report.
    if (e.data?.stashhub === "report") reportTo = e.data.on === false ? null : e.origin;
    // Shrunk to a small window: the video and the feed's own rail only.
    if (e.data?.stashhub === "compact") document.documentElement.classList.toggle("is-compact", !!e.data.on);
    queueChips();
  });
  // In the app's small window two fingers move and pinch the window itself; one finger stays the feed's.
  const compact = () => document.documentElement.classList.contains("is-compact");
  const toHost = (msg: Record<string, unknown>) => {
    if (hostOrigin) window.parent.postMessage(msg, hostOrigin);
  };
  let spread: number | null = null;
  const pair = (t: TouchList) => ({
    x: (t[0].clientX + t[1].clientX) / 2,
    y: (t[0].clientY + t[1].clientY) / 2,
    d: Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY) || 1,
  });
  const claim = (e: Event) => {
    if (e.cancelable) e.preventDefault();
    e.stopPropagation();
  };
  const twoFingers = { capture: true, passive: false };
  window.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 2 || !compact()) return;
    claim(e);
    const p = pair(e.touches);
    spread = p.d;
    toHost({ stashhub: "gesture", phase: "start", x: p.x, y: p.y });
  }, twoFingers);
  window.addEventListener("touchmove", (e) => {
    if (spread === null || e.touches.length < 2) return;
    claim(e);
    const p = pair(e.touches);
    toHost({ stashhub: "gesture", phase: "move", x: p.x, y: p.y, scale: p.d / spread });
  }, twoFingers);
  const lift = (e: TouchEvent) => {
    if (spread === null || e.touches.length >= 2) return;
    spread = null;
    toHost({ stashhub: "gesture", phase: "end" });
  };
  window.addEventListener("touchend", lift, true);
  window.addEventListener("touchcancel", lift, true);
  // Trackpad pinch: Chromium sends it as ctrl+wheel, WebKit as gesture events.
  window.addEventListener("wheel", (e) => {
    if (!e.ctrlKey || !compact()) return;
    claim(e);
    toHost({ stashhub: "zoom", factor: Math.exp(-e.deltaY / 100) });
  }, twoFingers);
  let lastScale = 1;
  window.addEventListener("gesturestart", (e) => {
    if (!compact()) return;
    claim(e);
    lastScale = 1;
  }, twoFingers);
  window.addEventListener("gesturechange", (e) => {
    if (!compact()) return;
    claim(e);
    const scale = (e as Event & { scale: number }).scale;
    toHost({ stashhub: "zoom", factor: scale / lastScale });
    lastScale = scale;
  }, twoFingers);
  // Every other button pressed; the like, O and mute report themselves with more detail.
  document.addEventListener("click", (e) => {
    const el = (e.target as Element | null)?.closest("button, a, [role=button]");
    if (!reportTo || !el || el.closest(".feed-like-btn, .feed-float-like, .feed-o-btn, .feed-mute-toggle")) return;
    const label = (el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent || "").trim().replace(/\s+/g, " ");
    if (label) reportWatch({ type: "click", label });
  }, true);
}

/** Asks the feed to act on the video on screen. Dispatched inside the click,
 *  so picture-in-picture and unmuting keep the tap's user activation. */
export const FEED_COMMAND_EVENT = "stashhub:feed-command";
export const FEED_MUTED_EVENT = "stashhub:feed-muted";
export type FeedCommand = "back10" | "fwd10" | "mute" | "pip";
const FEED_COMMANDS: readonly string[] = ["back10", "fwd10", "mute", "pip"];
export const isFeedCommand = (c: unknown): c is FeedCommand => FEED_COMMANDS.includes(c as string);

const command = (cmd: FeedCommand) =>
  document.dispatchEvent(new CustomEvent(FEED_COMMAND_EVENT, { detail: { cmd } }));

const icon = (path: React.ReactNode) => (
  <svg width={24} height={24} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {path}
  </svg>
);

const skipIcon = (dir: "back" | "fwd") =>
  icon(
    <>
      <path d={dir === "back" ? "M3 12a9 9 0 1 0 3-6.7L3 8" : "M21 12a9 9 0 1 1-3-6.7L21 8"} />
      <path d={dir === "back" ? "M3 3v5h5" : "M21 3v5h-5"} />
      <text x="12" y="15.5" textAnchor="middle" fontSize="7.5" fontWeight="700"
        fill="currentColor" stroke="none" fontFamily="system-ui, sans-serif">10</text>
    </>
  );

/** The close for the app around stashhub, under the Feed pill. */
export const EmbedClose: React.FC = () =>
  EMBEDDED ? (
    <button type="button" className="embed-close" aria-label="Close" title="Close"
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => window.parent.postMessage({ stashhub: "close" }, "*")}>
      <span><svg width={24} height={24} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}
        strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg></span>
    </button>
  ) : null;

/** The feed's controls when framed, where nothing of the page may sit near the phone's home indicator. */
export const EmbedBar: React.FC = () => {
  const { pathname } = useLocation();
  const onFeed = pathname === "/" || pathname.startsWith("/feed/");
  const section = onFeed ? "feed" : pathname.split("/")[1] || "feed";
  useEffect(() => reportWatch({ type: "nav", path: section }), [section]);
  const { configuration } = useContext(ConfigurationContext);
  const showNew = configuration?.ui?.showFeedNewFilter ?? false;
  const [newOn, setNewOn] = useState(() => readFlag(NEW_KEY));
  const [muted, setMuted] = useState(() => sessionStorage.getItem("feed.muted") !== "0");
  const [shrink, setShrink] = useState(canShrink);

  useEffect(() => {
    const syncNew = () => setNewOn(readFlag(NEW_KEY));
    const syncMuted = (e: Event) => setMuted((e as CustomEvent<boolean>).detail);
    const syncCaps = () => setShrink(canShrink);
    window.addEventListener(ACTIVE_EVENT, syncNew);
    window.addEventListener(FEED_MUTED_EVENT, syncMuted);
    window.addEventListener(CAPS_EVENT, syncCaps);
    return () => {
      window.removeEventListener(ACTIVE_EVENT, syncNew);
      window.removeEventListener(FEED_MUTED_EVENT, syncMuted);
      window.removeEventListener(CAPS_EVENT, syncCaps);
    };
  }, []);

  const btn = (label: string, onClick: (e: React.MouseEvent<HTMLButtonElement>) => void, child: React.ReactNode, active = false, extra = "") => (
    <button type="button" className={`embed-bar-btn${active ? " is-active" : ""}${extra}`}
      aria-label={label} title={label} aria-pressed={active || undefined} onClick={onClick}>
      {child}
    </button>
  );

  if (!onFeed) return null;
  return (
    <nav className="embed-bar" onContextMenu={(e) => e.preventDefault()}>
      <div className="embed-bar-pill">
        {btn("Back 10 seconds", () => command("back10"), skipIcon("back"))}
        {btn("Forward 10 seconds", () => command("fwd10"), skipIcon("fwd"))}
        {btn(muted ? "Unmute" : "Mute", () => command("mute"), muted ? <MuteOffIcon /> : <MuteOnIcon />)}
        {btn("Picture in picture", () => command("pip"),
          icon(<><rect x="2" y="4" width="20" height="16" rx="2" /><rect x="12" y="12" width="7" height="5" rx="1" fill="currentColor" /></>))}
        {showNew && btn("New videos only", () => writeFlag(NEW_KEY, !readFlag(NEW_KEY)), <NewIcon />, newOn)}
        {shrink && btn("Small window", () => window.parent.postMessage({ stashhub: "shrink" }, hostOrigin ?? "*"),
          icon(<><rect x="2" y="3" width="20" height="18" rx="2" /><path d="M13 13h6v5h-6z" fill="currentColor" /><path d="M10 7 6 11M6 7.5V11h3.5" /></>))}
      </div>
    </nav>
  );
};
