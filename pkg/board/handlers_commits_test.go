package board

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/dgageot/board/pkg/git"
)

func TestCommitRoutes(t *testing.T) {
	repo := t.TempDir()
	run := func(args ...string) string {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = repo
		out, err := cmd.CombinedOutput()
		require.NoError(t, err, string(out))
		return strings.TrimSpace(string(out))
	}
	run("init")
	run("-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "Base")
	run("update-ref", "refs/remotes/origin/main", "HEAD")
	require.NoError(t, os.WriteFile(filepath.Join(repo, "file.txt"), []byte("committed\n"), 0o644))
	run("add", ".")
	run("-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "One change")
	hash := run("rev-parse", "HEAD")

	b, store := newTestBoard(t)
	require.NoError(t, store.SeedColumns(defaultColumns))
	require.NoError(t, store.InsertCard(&Card{
		ID: "c1", Title: "T", Column: "dev", Status: StatusWaiting,
		Worktree: repo, Session: "s1",
	}))
	mux, err := buildMux(b)
	require.NoError(t, err)
	request := func(path string) *httptest.ResponseRecorder {
		t.Helper()
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, http.NoBody))
		assert.Equal(t, "no-store", rec.Header().Get("Cache-Control"))
		return rec
	}

	checkCommits := func(dirty bool) {
		t.Helper()
		rec := request("/api/cards/c1/commits")
		require.Equal(t, http.StatusOK, rec.Code)
		var response cardCommitsResponse
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &response))
		assert.Equal(t, []git.Commit{{Hash: hash, Subject: "One change"}}, response.Commits)
		assert.Equal(t, dirty, response.HasUncommittedChanges)
	}

	checkCommits(false)
	untracked := filepath.Join(repo, "new.txt")
	require.NoError(t, os.WriteFile(untracked, nil, 0o600))
	checkCommits(true)
	require.NoError(t, os.Remove(untracked))
	require.NoError(t, os.WriteFile(filepath.Join(repo, "file.txt"), []byte("dirty\n"), 0o644))
	checkCommits(true)
	run("add", "file.txt")
	checkCommits(true)

	rec := request("/api/cards/c1/diff?commit=" + hash)
	require.Equal(t, http.StatusOK, rec.Code)
	var diff map[string]string
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &diff))
	assert.Contains(t, diff["diff"], "+committed")
	assert.NotContains(t, diff["diff"], "dirty")

	rec = request("/api/cards/c1/diff")
	require.Equal(t, http.StatusOK, rec.Code)
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &diff))
	assert.Contains(t, diff["diff"], "+dirty")

	assert.Equal(t, http.StatusNotFound, request("/api/cards/missing/commits").Code)
	assert.Equal(t, http.StatusNotFound, request("/api/cards/missing/diff?commit="+hash).Code)
	assert.Equal(t, http.StatusNotFound, request("/api/cards/c1/diff?commit=HEAD").Code)
	assert.Equal(t, http.StatusNotFound, request("/api/cards/c1/diff?commit="+strings.Repeat("0", 40)).Code)
}

func TestCommitRoutesMissingWorktree(t *testing.T) {
	b, store := newTestBoard(t)
	require.NoError(t, store.SeedColumns(defaultColumns))
	require.NoError(t, store.InsertCard(&Card{
		ID: "c1", Title: "T", Column: "dev", Status: StatusWaiting,
		Worktree: filepath.Join(t.TempDir(), "missing"), Session: "s1",
	}))
	mux, err := buildMux(b)
	require.NoError(t, err)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/cards/c1/commits", http.NoBody))
	assert.Equal(t, http.StatusOK, rec.Code)
	assert.JSONEq(t, `{"commits":[],"hasUncommittedChanges":false}`, rec.Body.String())
}

func TestArchivedTaskKeepsOriginalDiffBase(t *testing.T) {
	repo := t.TempDir()
	run := func(args ...string) string {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = repo
		out, err := cmd.CombinedOutput()
		require.NoError(t, err, string(out))
		return strings.TrimSpace(string(out))
	}
	run("init")
	run("-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "Base")
	base := run("rev-parse", "HEAD")
	require.NoError(t, os.WriteFile(filepath.Join(repo, "file.txt"), []byte("archived work\n"), 0o600))
	run("add", ".")
	run("-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "Task")
	hash := run("rev-parse", "HEAD")

	b, store := newTestBoard(t)
	require.NoError(t, store.InsertCard(&Card{ID: "archived", Status: StatusClosed, Worktree: repo, DiffBase: base}))
	handler, err := buildMux(b)
	require.NoError(t, err)
	for _, state := range []string{"local-only", "upstream-advanced"} {
		t.Run(state, func(t *testing.T) {
			if state == "upstream-advanced" {
				run("update-ref", "refs/remotes/origin/main", "HEAD")
			}
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/cards/archived/commits", http.NoBody))
			require.Equal(t, http.StatusOK, rec.Code)
			var response cardCommitsResponse
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &response))
			assert.Equal(t, []git.Commit{{Hash: hash, Subject: "Task"}}, response.Commits)
			assert.False(t, response.HasUncommittedChanges)
			for _, path := range []string{"/api/cards/archived/diff", "/api/cards/archived/diff?commit=" + hash} {
				rec := httptest.NewRecorder()
				handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, http.NoBody))
				require.Equal(t, http.StatusOK, rec.Code)
				assert.Contains(t, rec.Body.String(), "+archived work")
			}
		})
	}
}
