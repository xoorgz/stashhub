package file

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDeleterLongName(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, strings.Repeat("a", 250)+".mp4")
	if err := os.WriteFile(path, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}

	d := NewDeleter()
	if err := d.Files([]string{path}); err != nil {
		t.Fatalf("marking a 254-byte name: %v", err)
	}
	d.Rollback()
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("rollback did not restore the file: %v", err)
	}

	if err := d.Files([]string{path}); err != nil {
		t.Fatal(err)
	}
	d.Commit()
	left, _ := os.ReadDir(dir)
	if len(left) != 0 {
		t.Fatalf("commit left %d files behind", len(left))
	}
}
