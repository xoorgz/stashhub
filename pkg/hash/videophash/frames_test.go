package videophash

import (
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/stashapp/stash/pkg/ffmpeg"
)

func TestSameFrames(t *testing.T) {
	bin, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg not installed")
	}
	dir := t.TempDir()
	make := func(name, src, size string) string {
		out := filepath.Join(dir, name)
		cmd := exec.Command(bin, "-v", "error", "-f", "lavfi", "-i", src+"=duration=20:rate=25:size="+size,
			"-c:v", "libx264", "-preset", "ultrafast", out)
		if b, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("making %s: %v %s", name, err, b)
		}
		return out
	}
	orig := make("orig.mp4", "testsrc2", "1280x720")
	smaller := make("smaller.mp4", "testsrc2", "640x360")
	other := make("other.mp4", "testsrc", "1280x720")

	enc := ffmpeg.NewEncoder(bin)
	if same, err := SameFrames(enc, orig, smaller, 20); err != nil || !same {
		t.Fatalf("a re-encode should match: same=%v err=%v", same, err)
	}
	if same, err := SameFrames(enc, orig, other, 20); err != nil || same {
		t.Fatalf("a different video must not match: same=%v err=%v", same, err)
	}
}
