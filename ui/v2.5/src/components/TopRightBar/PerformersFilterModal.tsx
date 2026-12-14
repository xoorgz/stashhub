import React, { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { gql, useApolloClient } from "@apollo/client";
import { baseURL } from "src/core/createClient";
import { SweatDrops } from "../Shared/SweatDrops";
import { ACTIVE_EVENT } from "./FeedChipIsland";
import "./PerformersFilterModal.scss";

export const PERFORMERS_KEY = "feed.filter.performers";

export function readPerformerFilter(): string[] {
  try {
    const raw = localStorage.getItem(PERFORMERS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.map((x) => String(x)).filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

export function writePerformerFilter(ids: string[]) {
  try {
    if (ids.length > 0) {
      localStorage.setItem(PERFORMERS_KEY, JSON.stringify(ids));
    } else {
      localStorage.removeItem(PERFORMERS_KEY);
    }
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new CustomEvent(ACTIVE_EVENT));
}

interface TopPerformer {
  id: string;
  name: string;
  aliases: string[];
  imageUrl: string;
  playCount: number;
  oCounter: number;
  sceneCount: number;
}

const TOP_PERFORMERS_QUERY = gql`
  query FeedTopPerformers {
    findPerformers(filter: { per_page: -1 }) {
      performers {
        id
        name
        alias_list
        o_counter
        scene_count
        image_path
      }
    }
    findScenes(filter: { per_page: -1 }) {
      scenes {
        play_count
        performers {
          id
        }
      }
    }
  }
`;

const CACHE_TTL_MS = 5 * 60_000;
let cachedPerformers: { ts: number; list: TopPerformer[] } | null = null;

function relativizeImage(path?: string | null): string {
  if (!path) return "";
  try {
    const u = new URL(path, window.location.origin);
    const cleanBase = baseURL.endsWith("/") ? baseURL.slice(0, -1) : baseURL;
    return `${cleanBase}${u.pathname}${u.search}`;
  } catch {
    return path;
  }
}

interface PerformersFilterModalProps {
  onClose: () => void;
  onApplied?: (ids: string[]) => void;
}

export const PerformersFilterModal: React.FC<PerformersFilterModalProps> = ({
  onClose,
  onApplied,
}) => {
  const client = useApolloClient();
  const [performers, setPerformers] = useState<TopPerformer[]>(
    () => cachedPerformers?.list ?? []
  );
  const [loading, setLoading] = useState(!cachedPerformers);
  const [query, setQuery] = useState("");
  const [pickedIds, setPickedIds] = useState<string[]>(() =>
    readPerformerFilter()
  );

  useEffect(() => {
    let cancelled = false;
    if (cachedPerformers && Date.now() - cachedPerformers.ts < CACHE_TTL_MS) {
      setPerformers(cachedPerformers.list);
      setLoading(false);
      return;
    }
    setLoading(true);
    client
      .query({ query: TOP_PERFORMERS_QUERY, fetchPolicy: "network-only" })
      .then((res) => {
        if (cancelled) return;
        const rawPerfs = res.data?.findPerformers?.performers ?? [];
        const rawScenes = res.data?.findScenes?.scenes ?? [];
        const playsById = new Map<string, number>();
        for (const sc of rawScenes) {
          const pc = Number(sc?.play_count ?? 0);
          if (pc <= 0) continue;
          for (const pf of sc?.performers ?? []) {
            const pid = String(pf?.id ?? "");
            if (pid) playsById.set(pid, (playsById.get(pid) ?? 0) + pc);
          }
        }
        const list: TopPerformer[] = rawPerfs
          .filter((p: { id?: string; name?: string }) => p?.id && p?.name)
          .map(
            (p: {
              id: string;
              name: string;
              alias_list?: string[];
              o_counter?: number;
              scene_count?: number;
              image_path?: string;
            }) => ({
              id: String(p.id),
              name: p.name.trim(),
              aliases: (p.alias_list ?? []).filter(Boolean),
              imageUrl: relativizeImage(p.image_path),
              playCount: playsById.get(String(p.id)) ?? 0,
              oCounter: Number(p.o_counter ?? 0),
              sceneCount: Number(p.scene_count ?? 0),
            })
          )
          .sort((a: TopPerformer, b: TopPerformer) => {
            const scoreDiff =
              b.playCount + b.oCounter * 5 - (a.playCount + a.oCounter * 5);
            if (scoreDiff !== 0) return scoreDiff;
            if (b.oCounter !== a.oCounter) return b.oCounter - a.oCounter;
            if (b.playCount !== a.playCount) return b.playCount - a.playCount;
            if (b.sceneCount !== a.sceneCount)
              return b.sceneCount - a.sceneCount;
            return a.name.localeCompare(b.name);
          });
        cachedPerformers = { ts: Date.now(), list };
        setPerformers(list);
      })
      .catch(() => {
        if (!cancelled) setPerformers([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [client]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const pickedSet = useMemo(() => new Set(pickedIds), [pickedIds]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return performers.slice(0, 150);
    return performers.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.aliases.some((a) => a.toLowerCase().includes(q))
    );
  }, [performers, query]);

  const toggle = useCallback((id: string) => {
    setPickedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }, []);

  const apply = useCallback(() => {
    writePerformerFilter(pickedIds);
    onApplied?.(pickedIds);
    onClose();
  }, [pickedIds, onApplied, onClose]);

  const reset = useCallback(() => {
    setPickedIds([]);
    writePerformerFilter([]);
    onApplied?.([]);
    onClose();
  }, [onApplied, onClose]);

  const modal = (
    <div className="perf-filter-backdrop" onClick={onClose}>
      <div className="perf-filter-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="perf-filter-head">
          <div className="perf-filter-title-wrap">
            <h2 className="perf-filter-title">Performers</h2>
            <p className="perf-filter-sub">
              {pickedIds.length > 0
                ? `${pickedIds.length} selected · sorted by plays & O's`
                : "Sorted by most plays & O's · tap 1 or more"}
            </p>
          </div>
          <div className="perf-filter-head-actions">
            {pickedIds.length > 0 ? (
              <button
                type="button"
                className="perf-filter-pill-btn"
                onClick={reset}
              >
                Reset
              </button>
            ) : null}
            <button
              type="button"
              className="perf-filter-close-btn"
              aria-label="Close performers"
              onClick={onClose}
            >
              <svg
                width={16}
                height={16}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2.2}
                strokeLinecap="round"
              >
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>

        <div className="perf-filter-search-wrap">
          <input
            type="search"
            className="perf-filter-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter performers…"
          />
        </div>

        <div className="perf-filter-body">
          {loading ? (
            <p className="perf-filter-empty">Loading…</p>
          ) : filtered.length === 0 ? (
            <p className="perf-filter-empty">No performers found.</p>
          ) : (
            <div className="perf-filter-grid">
              {filtered.map((p) => {
                const isPicked = pickedSet.has(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => toggle(p.id)}
                    className={`perf-filter-card${isPicked ? " is-picked" : ""}`}
                  >
                    {p.imageUrl ? (
                      <img
                        src={p.imageUrl}
                        alt={p.name}
                        loading="lazy"
                        className="perf-filter-img"
                      />
                    ) : null}
                    <div className="perf-filter-meta">
                      <span className="perf-filter-name">{p.name}</span>
                      <span className="perf-filter-stats">
                        <span>{p.playCount} plays</span>
                        {p.oCounter > 0 ? (
                          <>
                            <span>·</span>
                            <span className="perf-filter-o">
                              <SweatDrops />
                              {p.oCounter}
                            </span>
                          </>
                        ) : null}
                      </span>
                    </div>
                    {isPicked ? (
                      <span className="perf-filter-check" aria-hidden="true">
                        <svg
                          width={13}
                          height={13}
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth={3}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="perf-filter-foot">
          <button
            type="button"
            className="perf-filter-reset-btn"
            onClick={reset}
          >
            All Feed
          </button>
          <button
            type="button"
            className="perf-filter-apply-btn"
            onClick={apply}
          >
            {pickedIds.length > 0
              ? `Play ${pickedIds.length} performer${pickedIds.length === 1 ? "" : "s"}`
              : "Show all videos"}
          </button>
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
};
