package manager

import (
	"context"
	"fmt"
	"math"
	"math/bits"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/stashapp/stash/pkg/ffmpeg"
	"github.com/stashapp/stash/pkg/file"
	"github.com/stashapp/stash/pkg/file/video"
	"github.com/stashapp/stash/pkg/hash/videophash"
	"github.com/stashapp/stash/pkg/job"
	"github.com/stashapp/stash/pkg/logger"
	"github.com/stashapp/stash/pkg/models"
	"github.com/stashapp/stash/pkg/models/paths"
	"github.com/stashapp/stash/pkg/scene"
)

// Copies this close in length share timing, so their subtitles and funscripts fit the kept file.
const sidecarMaxDurationDiff = 1.0

type MergeDuplicatesInput struct {
	Distance     int     `json:"distance"`
	DurationDiff float64 `json:"duration_diff"`
	DryRun       bool    `json:"dry_run"`
}

// mergeDuplicatesJob folds every set of duplicate scenes into the copy with the
// best video, keeping all history and metadata, then deletes the worse files.
type mergeDuplicatesJob struct {
	repository     models.Repository
	sceneService   SceneService
	fileNamingAlgo models.HashAlgorithm
	paths          *paths.Paths
	ffmpeg         *ffmpeg.FFMpeg
	input          MergeDuplicatesInput
	confirmed      map[models.FileID]bool
}

type sidecarMove struct{ from, to string }

func (j *mergeDuplicatesJob) Execute(ctx context.Context, progress *job.Progress) error {
	mode := "Merging"
	if j.input.DryRun {
		mode = "Dry run: would merge"
	}

	var groups [][]*models.Scene
	var multiFile []*models.Scene
	if err := j.repository.WithReadTxn(ctx, func(ctx context.Context) error {
		var err error
		groups, err = j.repository.Scene.FindDuplicates(ctx, j.input.Distance, j.input.DurationDiff)
		if err != nil {
			return err
		}
		multiFile, err = j.multiFileScenes(ctx)
		return err
	}); err != nil {
		return fmt.Errorf("finding duplicates: %w", err)
	}

	inGroup := map[int]bool{}
	for _, g := range groups {
		for _, s := range g {
			inGroup[s.ID] = true
		}
	}
	for _, s := range multiFile {
		if !inGroup[s.ID] {
			groups = append(groups, []*models.Scene{s})
		}
	}

	progress.SetTotal(len(groups))
	merged, deleted := 0, 0
	var freed int64

	for _, g := range groups {
		if job.IsCancelled(ctx) {
			logger.Info("Stopping due to user request")
			return nil
		}

		ids := make([]int, len(g))
		for i, s := range g {
			ids[i] = s.ID
		}
		progress.ExecuteTask(fmt.Sprintf("%s scenes %v", mode, ids), func() {
			m, d, b, err := j.mergeGroup(ctx, ids)
			if err != nil {
				logger.Errorf("Merging duplicate scenes %v: %v", ids, err)
				return
			}
			merged += m
			deleted += d
			freed += b
		})
		progress.Increment()
	}

	logger.Infof("%s %d scenes, deleting %d files, freeing %.1f GB", mode, merged, deleted, float64(freed)/1e9)
	return nil
}

func (j *mergeDuplicatesJob) multiFileScenes(ctx context.Context) ([]*models.Scene, error) {
	all := -1
	filter := &models.SceneFilterType{
		FileCount: &models.IntCriterionInput{Value: 1, Modifier: models.CriterionModifierGreaterThan},
	}
	return scene.Query(ctx, j.repository.Scene, filter, &models.FindFilterType{PerPage: &all})
}

func (j *mergeDuplicatesJob) mergeGroup(ctx context.Context, ids []int) (merged, deleted int, freed int64, err error) {
	fileDeleter := &scene.FileDeleter{
		Deleter:        file.NewDeleter(),
		FileNamingAlgo: j.fileNamingAlgo,
		Paths:          j.paths,
	}
	var moves []sidecarMove

	err = j.repository.WithTxn(ctx, func(ctx context.Context) error {
		qb := j.repository.Scene
		scenes, err := qb.FindMany(ctx, ids)
		if err != nil {
			return err
		}
		for _, s := range scenes {
			if err := s.LoadRelationships(ctx, qb); err != nil {
				return err
			}
			if err := s.LoadFiles(ctx, qb); err != nil {
				return err
			}
		}

		dest := slices.MaxFunc(scenes, func(a, b *models.Scene) int {
			return compareVideo(bestFile(a), bestFile(b))
		})
		best := bestFile(dest)
		var sources []int
		merging := []*models.Scene{dest}
		for _, s := range scenes {
			if s == dest {
				continue
			}
			if !j.sameVideo(bestFile(s), best) {
				logger.Infof("Not merging scene %d into %d: frames differ, check by hand", s.ID, dest.ID)
				continue
			}
			sources = append(sources, s.ID)
			merging = append(merging, s)
		}

		var drop []*models.VideoFile
		for _, s := range merging {
			for _, f := range s.Files.List() {
				if f.ID != best.ID && j.sameVideo(f, best) {
					drop = append(drop, f)
				}
			}
		}
		if len(sources) == 0 && len(drop) == 0 {
			return nil
		}

		logger.Infof("Keeping scene %d %s (%dx%d %s), merging %v, deleting %d files",
			dest.ID, filepath.Base(best.Path), best.Width, best.Height, best.VideoCodec, sources, len(drop))
		for _, f := range drop {
			logger.Infof("  delete %s (%dx%d %s, %.0f MB)", f.Path, f.Width, f.Height, f.VideoCodec, float64(f.Size)/1e6)
			freed += f.Size
		}
		merged, deleted = len(sources), len(drop)
		if j.input.DryRun {
			return nil
		}

		if len(sources) > 0 {
			opts := scene.MergeOptions{
				ScenePartial:       mergedMetadata(dest, merging),
				IncludePlayHistory: true,
				IncludeOHistory:    true,
			}
			if err := j.sceneService.Merge(ctx, sources, dest.ID, fileDeleter, opts); err != nil {
				return err
			}
		}

		if dest.PrimaryFileID == nil || *dest.PrimaryFileID != best.ID {
			p := models.NewScenePartial()
			p.PrimaryFileID = &best.ID
			if _, err := qb.UpdatePartial(ctx, dest.ID, p); err != nil {
				return fmt.Errorf("setting primary file: %w", err)
			}
		}

		for _, f := range drop {
			m, err := j.carrySidecars(ctx, f, best)
			if err != nil {
				return err
			}
			moves = append(moves, m...)
			if err := file.Destroy(ctx, j.repository.File, f, fileDeleter.Deleter, true); err != nil {
				return fmt.Errorf("deleting %s: %w", f.Path, err)
			}
		}
		return nil
	})
	if err != nil {
		fileDeleter.Rollback()
		return 0, 0, 0, err
	}

	fileDeleter.Commit()
	for _, m := range moves {
		if err := os.Rename(m.from, m.to); err != nil {
			logger.Errorf("Moving %s to %s: %v", m.from, m.to, err)
		}
	}
	return merged, deleted, freed, nil
}

// sameVideo guards file deletion: only a copy that matches the kept file by
// content hash, or by picture, length and frame by frame, is ever removed.
func (j *mergeDuplicatesJob) sameVideo(f, best *models.VideoFile) bool {
	if same, ok := j.confirmed[f.ID]; ok {
		return same
	}
	same := j.matches(f, best)
	j.confirmed[f.ID] = same
	return same
}

func (j *mergeDuplicatesJob) matches(f, best *models.VideoFile) bool {
	oshash := f.Fingerprints.GetString(models.FingerprintTypeOshash)
	if oshash != "" && oshash == best.Fingerprints.GetString(models.FingerprintTypeOshash) {
		return true
	}
	a := f.Fingerprints.For(models.FingerprintTypePhash)
	b := best.Fingerprints.For(models.FingerprintTypePhash)
	if a == nil || b == nil {
		return false
	}
	dist := bits.OnesCount64(uint64(f.Fingerprints.GetInt64(models.FingerprintTypePhash) ^ best.Fingerprints.GetInt64(models.FingerprintTypePhash)))
	if dist > j.input.Distance || math.Abs(f.Duration-best.Duration) > j.input.DurationDiff {
		return false
	}
	same, err := videophash.SameFrames(j.ffmpeg, f.Path, best.Path, math.Min(f.Duration, best.Duration))
	if err != nil {
		logger.Warnf("Comparing frames of %s and %s: %v", f.Path, best.Path, err)
		return false
	}
	return same
}

// carrySidecars gives the kept file the subtitles and funscript of a deleted
// copy when it has none of its own. The renames run after the commit.
func (j *mergeDuplicatesJob) carrySidecars(ctx context.Context, from, to *models.VideoFile) ([]sidecarMove, error) {
	if math.Abs(from.Duration-to.Duration) > sidecarMaxDurationDiff {
		return nil, nil
	}
	var moves []sidecarMove
	fq := j.repository.File

	src, dst := video.GetFunscriptPath(from.Path), video.GetFunscriptPath(to.Path)
	if !to.Interactive && from.Interactive && exists(src) && !exists(dst) {
		moves = append(moves, sidecarMove{src, dst})
		to.Interactive = true
		to.InteractiveSpeed = from.InteractiveSpeed
		if err := fq.Update(ctx, to); err != nil {
			return nil, fmt.Errorf("marking %s interactive: %w", to.Path, err)
		}
	}

	have, err := fq.GetCaptions(ctx, to.ID)
	if err != nil {
		return nil, err
	}
	theirs, err := fq.GetCaptions(ctx, from.ID)
	if err != nil {
		return nil, err
	}
	stem := strings.TrimSuffix(filepath.Base(to.Path), filepath.Ext(to.Path))
	added := false
	for _, c := range theirs {
		if video.IsLangInCaptions(c.LanguageCode, c.CaptionType, have) {
			continue
		}
		name := stem + "." + c.CaptionType
		if c.LanguageCode != video.LangUnknown {
			name = stem + "." + c.LanguageCode + "." + c.CaptionType
		}
		src := filepath.Join(filepath.Dir(from.Path), c.Filename)
		dst := filepath.Join(filepath.Dir(to.Path), name)
		if !exists(src) || exists(dst) {
			continue
		}
		moves = append(moves, sidecarMove{src, dst})
		have = append(have, &models.VideoCaption{LanguageCode: c.LanguageCode, Filename: name, CaptionType: c.CaptionType})
		added = true
	}
	if added {
		if err := fq.UpdateCaptions(ctx, to.ID, have); err != nil {
			return nil, err
		}
	}
	return moves, nil
}

func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func bestFile(s *models.Scene) *models.VideoFile {
	return slices.MaxFunc(s.Files.List(), compareVideo)
}

// compareVideo ranks files: one that plays in every browser first (HEVC plays
// audio only in Chrome), then more pixels, longer, higher bitrate.
func compareVideo(a, b *models.VideoFile) int {
	if c := boolRank(a.VideoCodec != "hevc") - boolRank(b.VideoCodec != "hevc"); c != 0 {
		return c
	}
	if c := a.Width*a.Height - b.Width*b.Height; c != 0 {
		return c
	}
	if c := a.Duration - b.Duration; math.Abs(c) > 0.5 {
		return int(math.Copysign(1, c))
	}
	return int(a.BitRate - b.BitRate)
}

func boolRank(b bool) int {
	if b {
		return 1
	}
	return 0
}

// mergedMetadata takes text fields from the best described scene, falling back
// to the others, and unions every list so nothing tagged on any copy is lost.
func mergedMetadata(dest *models.Scene, scenes []*models.Scene) models.ScenePartial {
	ranked := slices.Clone(scenes)
	slices.SortStableFunc(ranked, func(a, b *models.Scene) int {
		if c := boolRank(b.Organized) - boolRank(a.Organized); c != 0 {
			return c
		}
		return len(b.TagIDs.List()) + len(b.PerformerIDs.List()) - len(a.TagIDs.List()) - len(a.PerformerIDs.List())
	})

	p := models.NewScenePartial()
	pick := func(get func(*models.Scene) string) models.OptionalString {
		for _, s := range ranked {
			if v := get(s); v != "" {
				if v == get(dest) {
					return models.OptionalString{}
				}
				return models.NewOptionalString(v)
			}
		}
		return models.OptionalString{}
	}
	p.Title = pick(func(s *models.Scene) string { return s.Title })
	p.Code = pick(func(s *models.Scene) string { return s.Code })
	p.Details = pick(func(s *models.Scene) string { return s.Details })
	p.Director = pick(func(s *models.Scene) string { return s.Director })

	created := dest.CreatedAt
	for _, s := range ranked {
		if s.Date != nil && dest.Date == nil {
			p.Date = models.NewOptionalDate(*s.Date)
			dest.Date = s.Date
		}
		if s.StudioID != nil && dest.StudioID == nil {
			p.StudioID = models.NewOptionalInt(*s.StudioID)
			dest.StudioID = s.StudioID
		}
		if s.Rating != nil && (dest.Rating == nil || *s.Rating > *dest.Rating) {
			p.Rating = models.NewOptionalInt(*s.Rating)
			dest.Rating = s.Rating
		}
		if s.Organized && !dest.Organized {
			p.Organized = models.NewOptionalBool(true)
		}
		if s.CreatedAt.Before(created) {
			created = s.CreatedAt
		}
	}
	if !created.Equal(dest.CreatedAt) {
		p.CreatedAt = models.NewOptionalTime(created)
	}

	var tags, performers, galleries []int
	var urls []string
	var stashIDs []models.StashID
	var groups []models.GroupsScenes
	for _, s := range scenes {
		if s == dest {
			continue
		}
		tags = missing(tags, dest.TagIDs.List(), s.TagIDs.List())
		performers = missing(performers, dest.PerformerIDs.List(), s.PerformerIDs.List())
		galleries = missing(galleries, dest.GalleryIDs.List(), s.GalleryIDs.List())
		urls = missing(urls, dest.URLs.List(), s.URLs.List())
		for _, id := range s.StashIDs.List() {
			taken := func(x models.StashID) bool { return x.Endpoint == id.Endpoint && x.StashID == id.StashID }
			if !slices.ContainsFunc(dest.StashIDs.List(), taken) && !slices.ContainsFunc(stashIDs, taken) {
				stashIDs = append(stashIDs, id)
			}
		}
		for _, g := range s.Groups.List() {
			taken := func(x models.GroupsScenes) bool { return x.GroupID == g.GroupID }
			if !slices.ContainsFunc(dest.Groups.List(), taken) && !slices.ContainsFunc(groups, taken) {
				groups = append(groups, g)
			}
		}
	}
	add := models.RelationshipUpdateModeAdd
	p.TagIDs = &models.UpdateIDs{IDs: tags, Mode: add}
	p.PerformerIDs = &models.UpdateIDs{IDs: performers, Mode: add}
	p.GalleryIDs = &models.UpdateIDs{IDs: galleries, Mode: add}
	p.URLs = &models.UpdateStrings{Values: urls, Mode: add}
	p.StashIDs = &models.UpdateStashIDs{StashIDs: stashIDs, Mode: add}
	p.GroupIDs = &models.UpdateGroupIDs{Groups: groups, Mode: add}
	return p
}

// missing appends the values of add that are in neither have nor acc.
func missing[T comparable](acc, have, add []T) []T {
	for _, v := range add {
		if !slices.Contains(have, v) && !slices.Contains(acc, v) {
			acc = append(acc, v)
		}
	}
	return acc
}
