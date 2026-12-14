import React, { useCallback, useContext, useEffect, useState } from "react";
import { useHistory, useLocation } from "react-router-dom";
import { ConfigurationContext } from "src/hooks/Config";
import { ACTIVE_EVENT } from "./FeedChipIsland";
import { NotificationBell } from "./NotificationBell";
import {
  PerformersFilterModal,
  readPerformerFilter,
  writePerformerFilter,
} from "./PerformersFilterModal";
import "./TopRightBar.scss";

const scenesSvg = (
  <svg
    width={16}
    height={16}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18" />
    <line x1="7" y1="2" x2="7" y2="22" />
    <line x1="17" y1="2" x2="17" y2="22" />
    <line x1="2" y1="12" x2="22" y2="12" />
  </svg>
);

const performersSvg = (
  <svg
    width={16}
    height={16}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
  </svg>
);

const feedSvg = (
  <svg
    width={16}
    height={16}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <polygon points="5 3 19 12 5 21 5 3" />
  </svg>
);

export const TopRightBar: React.FC = () => {
  const history = useHistory();
  const location = useLocation();
  const { configuration } = useContext(ConfigurationContext);
  const usePerformersFilter =
    configuration?.ui?.topBarPerformersFilter ?? true;
  const [modalOpen, setModalOpen] = useState(false);
  const [selectedCount, setSelectedCount] = useState<number>(
    () => readPerformerFilter().length
  );

  useEffect(() => {
    const sync = () => setSelectedCount(readPerformerFilter().length);
    window.addEventListener(ACTIVE_EVENT, sync);
    return () => window.removeEventListener(ACTIVE_EVENT, sync);
  }, []);

  // If the setting is switched back to Scenes, clear any active performer filter so Feed isn't stuck filtered.
  useEffect(() => {
    if (!usePerformersFilter && readPerformerFilter().length > 0) {
      writePerformerFilter([]);
    }
  }, [usePerformersFilter]);

  const onScenes = useCallback(() => {
    history.push("/scenes");
  }, [history]);

  const onFeed = useCallback(() => {
    history.push("/");
  }, [history]);

  const onApplied = useCallback(
    (ids: string[]) => {
      setSelectedCount(ids.length);
      if (location.pathname !== "/" && !location.pathname.startsWith("/feed/")) {
        history.push("/");
      }
    },
    [history, location.pathname]
  );

  return (
    <>
      <div className="topright-bar">
        <NotificationBell />

        <span className="topright-divider" />

        {usePerformersFilter ? (
          <button
            type="button"
            className={`topright-action${selectedCount > 0 ? " is-active" : ""}`}
            title={
              selectedCount > 0
                ? `Performers filter (${selectedCount} selected)`
                : "Filter Feed by performers"
            }
            onClick={() => setModalOpen(true)}
            aria-label="Filter Feed by performers"
            aria-pressed={selectedCount > 0}
          >
            {performersSvg}
            <span className="topright-label">Performers</span>
            {selectedCount > 0 ? (
              <span className="topright-count">{selectedCount}</span>
            ) : null}
          </button>
        ) : (
          <button
            type="button"
            className="topright-action"
            title="Scenes"
            onClick={onScenes}
            aria-label="Scenes"
          >
            {scenesSvg}
            <span className="topright-label">Scenes</span>
          </button>
        )}

        <span className="topright-divider" />

        <button
          type="button"
          className="topright-pill"
          title="Feed"
          onClick={onFeed}
        >
          {feedSvg}
          <span>Feed</span>
        </button>
      </div>
      {modalOpen ? (
        <PerformersFilterModal
          onClose={() => setModalOpen(false)}
          onApplied={onApplied}
        />
      ) : null}
    </>
  );
};

export default TopRightBar;
