package videophash

import (
	"context"
	"fmt"
	"math/bits"
	"slices"
	"strconv"

	"github.com/stashapp/stash/pkg/ffmpeg"
)

// Median differing bits of 64 at or below which two frames are the same
// picture. Re-encodes of one video land at 0-5.
const maxFrameDistance = 5

var framePositions = []float64{0.1, 0.3, 0.5, 0.7, 0.9}

// SameFrames confirms a perceptual hash match frame by frame before a copy is
// deleted. A crop, new watermark or trimmed intro can fail it, which only means
// the copy is kept.
func SameFrames(encoder *ffmpeg.FFMpeg, a, b string, duration float64) (bool, error) {
	var dists []int
	for _, p := range framePositions {
		t := duration * p
		ha, err := frameHash(encoder, a, t)
		if err != nil {
			return false, err
		}
		hb, err := frameHash(encoder, b, t)
		if err != nil {
			return false, err
		}
		dists = append(dists, bits.OnesCount64(ha^hb))
	}
	slices.Sort(dists)
	return dists[len(dists)/2] <= maxFrameDistance, nil
}

// frameHash is a 64-bit difference hash of the frame at t seconds.
func frameHash(encoder *ffmpeg.FFMpeg, path string, t float64) (uint64, error) {
	const w, h = 9, 8
	args := []string{
		"-v", "error", "-ss", strconv.FormatFloat(t, 'f', 2, 64), "-i", path,
		"-frames:v", "1", "-vf", "scale=9:8:flags=area,format=gray", "-f", "rawvideo", "-",
	}
	data, err := encoder.GenerateOutput(context.Background(), args, nil)
	if err != nil {
		return 0, err
	}
	if len(data) < w*h {
		return 0, fmt.Errorf("no frame at %.1fs in %s", t, path)
	}

	var hash uint64
	for r := 0; r < h; r++ {
		for c := 0; c < w-1; c++ {
			hash <<= 1
			if data[r*w+c] > data[r*w+c+1] {
				hash |= 1
			}
		}
	}
	return hash, nil
}
