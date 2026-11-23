package api

import (
	"context"
	"fmt"
	"math"
	"os"
	"slices"

	"github.com/stashapp/stash/internal/manager"
	"github.com/stashapp/stash/pkg/hash/oshash"
	"github.com/stashapp/stash/pkg/hash/videophash"
	"github.com/stashapp/stash/pkg/models"
	"github.com/stashapp/stash/pkg/scene"
	"github.com/stashapp/stash/pkg/utils"
)

// FindScenesLikeFile hashes a file outside the library the way a scan would,
// so a downloader can tell whether the library already has that video. Picture
// matches count only once their frames agree, since callers delete on a match.
func (r *queryResolver) FindScenesLikeFile(ctx context.Context, path string, distance *int, durationDiff *float64) ([]*models.Scene, error) {
	dist, durDiff := 10, 5.0
	if distance != nil {
		dist = *distance
	}
	if durationDiff != nil {
		durDiff = *durationDiff
	}

	if st, err := os.Stat(path); err != nil || !st.Mode().IsRegular() {
		return nil, fmt.Errorf("not a file: %s", path)
	}

	mgr := manager.GetInstance()
	probe, err := mgr.FFProbe.NewVideoFile(path)
	if err != nil {
		return nil, fmt.Errorf("probing %s: %w", path, err)
	}
	contentHash, err := oshash.FromFilePath(path)
	if err != nil {
		return nil, fmt.Errorf("hashing %s: %w", path, err)
	}
	phash, err := videophash.Generate(mgr.FFMpeg, &models.VideoFile{
		BaseFile: &models.BaseFile{Path: path},
		Duration: probe.FileDuration,
	})
	if err != nil {
		return nil, fmt.Errorf("perceptual hash of %s: %w", path, err)
	}

	all := -1
	findAll := &models.FindFilterType{PerPage: &all}
	// the filter matches below distance, FindDuplicates at or below it
	below := dist + 1
	var ret []*models.Scene
	err = r.withReadTxn(ctx, func(ctx context.Context) error {
		qb := r.repository.Scene
		same, err := scene.Query(ctx, qb, &models.SceneFilterType{
			Oshash: &models.StringCriterionInput{Value: contentHash, Modifier: models.CriterionModifierEquals},
		}, findAll)
		if err != nil {
			return err
		}
		ret = same

		similar, err := scene.Query(ctx, qb, &models.SceneFilterType{
			PhashDistance: &models.PhashDistanceCriterionInput{
				Value:    utils.PhashToString(int64(*phash)),
				Modifier: models.CriterionModifierEquals,
				Distance: &below,
			},
		}, findAll)
		if err != nil {
			return err
		}
		for _, s := range similar {
			if err := s.LoadFiles(ctx, qb); err != nil {
				return err
			}
			f := s.Files.Primary()
			if f == nil || math.Abs(f.Duration-probe.FileDuration) > durDiff {
				continue
			}
			if slices.ContainsFunc(ret, func(x *models.Scene) bool { return x.ID == s.ID }) {
				continue
			}
			same, err := videophash.SameFrames(mgr.FFMpeg, path, f.Path, math.Min(f.Duration, probe.FileDuration))
			if err != nil || !same {
				continue
			}
			ret = append(ret, s)
		}
		return nil
	})
	return ret, err
}
