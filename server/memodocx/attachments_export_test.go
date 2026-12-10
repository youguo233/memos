package memodocx

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/usememos/memos/server/auth"
	"github.com/usememos/memos/store"
	teststore "github.com/usememos/memos/store/test"
)

type exportFixture struct {
	svc   *Service
	mux   *http.ServeMux
	token string
	user  *store.User
	m1    *store.Memo
	m2    *store.Memo
}

func newExportFixture(ctx context.Context, t *testing.T) *exportFixture {
	t.Helper()
	st := teststore.NewTestingStore(ctx, t)
	user, err := st.CreateUser(ctx, &store.User{Username: "exporter", Role: store.RoleAdmin, PasswordHash: "x"})
	if err != nil {
		t.Fatal(err)
	}
	mk := func(uid, content string) *store.Memo {
		m, err := st.CreateMemo(ctx, &store.Memo{UID: uid, CreatorID: user.ID, Content: content, Visibility: store.Private})
		if err != nil {
			t.Fatal(err)
		}
		return m
	}
	m1 := mk("memoone", "first ![pic](/file/attachments/att-pic/photo.png) and [doc](/file/attachments/att-doc/report.pdf)")
	m2 := mk("memotwo", "second memo")
	att := func(uid, filename, typ string, memo *store.Memo, blob string) {
		_, err := st.CreateAttachment(ctx, &store.Attachment{UID: uid, CreatorID: user.ID, Filename: filename, Type: typ, Size: int64(len(blob)), Blob: []byte(blob), MemoID: &memo.ID})
		if err != nil {
			t.Fatal(err)
		}
	}
	att("att-pic", "photo.png", "image/png", m1, "PNGDATA")
	att("att-doc", "report.pdf", "application/pdf", m1, "PDFDATA")
	att("att-dup", "photo.png", "image/png", m1, "PNGDATA2")
	att("att-ext", "external.txt", "text/plain", m2, "")
	token, _, err := auth.GenerateAccessTokenV2(user.ID, user.Username, string(user.Role), "NORMAL", user.PasswordHash, []byte("secret"))
	if err != nil {
		t.Fatal(err)
	}
	svc := NewService(st, t.TempDir(), "secret")
	mux := http.NewServeMux()
	svc.RegisterRoutes(mux, http.NotFoundHandler())
	return &exportFixture{svc: svc, mux: mux, token: token, user: user, m1: m1, m2: m2}
}

func (f *exportFixture) do(t *testing.T, method, target, body string) *httptest.ResponseRecorder {
	t.Helper()
	var r io.Reader
	if body != "" {
		r = strings.NewReader(body)
	}
	req := httptest.NewRequest(method, target, r)
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Authorization", "Bearer "+f.token)
	rec := httptest.NewRecorder()
	f.mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("%s %s: %d %s", method, target, rec.Code, rec.Body.String())
	}
	return rec
}

func zipEntries(t *testing.T, data []byte) map[string]string {
	t.Helper()
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatalf("not a zip: %v", err)
	}
	out := map[string]string{}
	for _, f := range zr.File {
		rc, _ := f.Open()
		b, _ := io.ReadAll(rc)
		rc.Close()
		out[f.Name] = string(b)
	}
	return out
}

func docxText(t *testing.T, data []byte) string {
	t.Helper()
	e := zipEntries(t, []byte(data))
	return e["word/document.xml"] + e["word/_rels/document.xml.rels"]
}

func TestMarkdownExportWithAttachments(t *testing.T) {
	ctx := context.Background()
	f := newExportFixture(ctx, t)

	plain := f.do(t, "GET", "/file/memos/memoone/md", "")
	if ct := plain.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/markdown") {
		t.Fatalf("default should be markdown, got %q", ct)
	}
	if !strings.Contains(plain.Body.String(), "/file/attachments/att-doc/report.pdf") {
		t.Fatalf("default markdown should keep server links:\n%s", plain.Body.String())
	}

	rec := f.do(t, "GET", "/file/memos/memoone/md?includeAttachments=true", "")
	if ct := rec.Header().Get("Content-Type"); ct != "application/zip" {
		t.Fatalf("want zip, got %q", ct)
	}
	if cd := rec.Header().Get("Content-Disposition"); !strings.Contains(cd, ".zip") {
		t.Fatalf("download name should be .zip: %q", cd)
	}
	entries := zipEntries(t, rec.Body.Bytes())
	var md string
	for name, body := range entries {
		if strings.HasSuffix(name, ".md") {
			if strings.Contains(name, "/") {
				t.Errorf("single memo document should be at zip root: %s", name)
			}
			md = body
		}
	}
	for _, want := range []string{"photo.png", "report.pdf", "photo-2.png"} {
		if _, ok := entries[want]; !ok {
			t.Errorf("missing attachment %q in zip: %v", want, keys(entries))
		}
	}
	if entries["photo.png"] == entries["photo-2.png"] {
		t.Errorf("duplicate names should hold distinct contents")
	}
	if strings.Contains(md, "/file/attachments/") {
		t.Errorf("markdown still has server attachment links:\n%s", md)
	}
	if !strings.Contains(md, "(photo.png)") || !strings.Contains(md, "(report.pdf)") || !strings.Contains(md, "(<photo-2.png>)") {
		t.Errorf("markdown should link sibling files:\n%s", md)
	}
}

func keys(m map[string]string) []string {
	var out []string
	for k := range m {
		out = append(out, k)
	}
	return out
}

func TestBatchExportWithAttachments(t *testing.T) {
	ctx := context.Background()
	f := newExportFixture(ctx, t)
	names, _ := json.Marshal(map[string]any{"names": []string{"memos/memoone", "memos/memotwo"}, "format": "md"})

	perMemo := zipEntries(t, f.do(t, "POST", "/file/memos/export?includeAttachments=true", string(names)).Body.Bytes())
	folders := map[string]bool{}
	for name := range perMemo {
		parts := strings.Split(name, "/")
		if len(parts) < 2 {
			t.Errorf("per-memo entry should be inside a memo folder: %s", name)
		}
		folders[parts[0]] = true
	}
	if len(folders) != 2 {
		t.Errorf("want one folder per memo, got %v", keys(perMemo))
	}
	found := false
	for name, body := range perMemo {
		if strings.HasSuffix(name, ".md") && strings.Contains(body, "first") {
			found = true
			dir := name[:strings.LastIndex(name, "/")+1]
			if _, ok := perMemo[dir+"report.pdf"]; !ok {
				t.Errorf("attachment should sit beside %s: %v", name, keys(perMemo))
			}
			if strings.Contains(body, "/file/attachments/") {
				t.Errorf("per-memo markdown not rewritten:\n%s", body)
			}
		}
	}
	if !found {
		t.Errorf("memo one markdown missing: %v", keys(perMemo))
	}

	mergedBody, _ := json.Marshal(map[string]any{"names": []string{"memos/memoone", "memos/memotwo"}, "format": "md", "merge": true, "includeAttachments": true})
	merged := zipEntries(t, f.do(t, "POST", "/file/memos/export", string(mergedBody)).Body.Bytes())
	for name := range merged {
		if strings.Contains(name, "/") {
			t.Errorf("merged export should keep everything at zip root: %v", keys(merged))
		}
	}
	if _, ok := merged["report.pdf"]; !ok {
		t.Errorf("merged zip missing attachment: %v", keys(merged))
	}

	plainMerged, _ := json.Marshal(map[string]any{"names": []string{"memos/memoone"}, "format": "md", "merge": true})
	rec := f.do(t, "POST", "/file/memos/export", string(plainMerged))
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/markdown") {
		t.Errorf("merged without attachments should stay markdown, got %q", ct)
	}
}

func TestDocxExportWithAttachments(t *testing.T) {
	ctx := context.Background()
	f := newExportFixture(ctx, t)
	plain := f.do(t, "GET", "/file/memos/memoone/docx", "")
	if strings.Contains(plain.Header().Get("Content-Type"), "zip") && !strings.Contains(plain.Header().Get("Content-Type"), "wordprocessingml") {
		t.Fatalf("default docx content type: %q", plain.Header().Get("Content-Type"))
	}
	rec := f.do(t, "GET", "/file/memos/memoone/docx?includeAttachments=true", "")
	if ct := rec.Header().Get("Content-Type"); ct != "application/zip" {
		t.Fatalf("want zip, got %q", ct)
	}
	entries := zipEntries(t, rec.Body.Bytes())
	if _, ok := entries["report.pdf"]; !ok {
		t.Fatalf("docx zip missing attachment: %v", keys(entries))
	}
	for name, body := range entries {
		if strings.HasSuffix(name, ".docx") {
			text := docxText(t, []byte(body))
			if !strings.Contains(text, `Target="report.pdf"`) {
				t.Errorf("docx should hyperlink the sibling attachment report.pdf:\n%s", text)
			}
		}
	}

	all := f.do(t, "GET", "/file/users/me/memos.docx?includeAttachments=true", "")
	if ct := all.Header().Get("Content-Type"); ct != "application/zip" {
		t.Fatalf("export-all want zip, got %q", ct)
	}
	entries = zipEntries(t, all.Body.Bytes())
	if _, ok := entries["report.pdf"]; !ok {
		t.Errorf("export-all zip missing attachment: %v", keys(entries))
	}
}

func TestDocxPandocLinks(t *testing.T) {
	if pandocPath() == "" {
		t.Skip("pandoc not installed")
	}
	ctx := context.Background()
	f := newExportFixture(ctx, t)
	for name, b := range zipEntries(t, f.do(t, "GET", "/file/memos/memoone/docx?includeAttachments=true", "").Body.Bytes()) {
		if strings.HasSuffix(name, ".docx") {
			text := docxText(t, []byte(b))
			i := strings.Index(text, "<w:body>")
			t.Logf("%s body: %s", name, text[i:])
			if !strings.Contains(text, `Target="report.pdf"`) {
				t.Errorf("pandoc docx missing relative link to report.pdf")
			}
		}
	}
}
