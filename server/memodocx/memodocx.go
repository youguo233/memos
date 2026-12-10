// Package memodocx serves memos as Word (.docx) documents.
//
//	GET /file/memos/{uid}/docx                       one memo
//	GET /file/users/me/memos.docx?start=&end=&tz=    all of the caller's memos
//
// start and end are optional Unix seconds bounding the memo create time
// (start inclusive, end exclusive). tz is an optional IANA zone used to print
// create times; without it the caller's saved time zone preference, then
// the server's local zone, is used.
package memodocx

import (
	"bytes"
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/usememos/memos/core/access"
	"github.com/usememos/memos/internal/docx"
	"github.com/usememos/memos/internal/httphandler"
	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/server/auth"
	"github.com/usememos/memos/store"
)

// Service renders memos to .docx over plain HTTP.
type Service struct {
	Store         *store.Store
	DataDir       string // instance data dir, for local attachment storage
	authenticator *auth.Authenticator
}

// NewService creates the DOCX export service.
func NewService(st *store.Store, dataDir, secret string) *Service {
	return &Service{Store: st, DataDir: dataDir, authenticator: auth.NewAuthenticator(st, secret)}
}

// RegisterRoutes registers the export routes.
func (s *Service) RegisterRoutes(mux *http.ServeMux, fallback http.Handler) {
	mux.Handle("/file/memos/{uid}/docx", httphandler.GET(httphandler.Func(s.serveMemo), fallback))
	mux.Handle("/file/memos/{uid}/md", httphandler.GET(httphandler.Func(s.serveMemoMarkdown), fallback))
	mux.Handle("POST /file/memos/export", httphandler.Func(s.serveBatch))
	mux.Handle("/file/users/me/memos.docx", httphandler.GET(httphandler.Func(s.serveAll), fallback))
}

func (s *Service) currentUser(ctx context.Context, r *http.Request) (*store.User, error) {
	return s.authenticator.AuthenticateToUser(ctx, r.Header.Get("Authorization"), r.Header.Get("Cookie"))
}

func (s *Service) serveMemo(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	uid := r.PathValue("uid")
	memo, err := s.Store.GetMemo(ctx, &store.FindMemo{UID: &uid})
	if err != nil {
		return &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to find memo", Cause: err}
	}
	if memo == nil {
		return &httphandler.Error{Code: http.StatusNotFound, Message: "memo not found"}
	}
	if err := s.checkRead(ctx, r, memo); err != nil {
		return err
	}
	return s.render(ctx, w, "", []*store.Memo{memo}, s.location(ctx, r), exportOptionsFromRequest(r), "memo-"+uid+".docx")
}

func (s *Service) serveAll(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	user, err := s.currentUser(ctx, r)
	if err != nil {
		return &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to get current user", Cause: err}
	}
	if user == nil {
		return &httphandler.Error{Code: http.StatusUnauthorized, Message: "unauthorized access"}
	}
	start, err := unixParam(r, "start")
	if err != nil {
		return err
	}
	end, err := unixParam(r, "end")
	if err != nil {
		return err
	}
	normal := store.Normal
	memos, err := s.Store.ListMemos(ctx, &store.FindMemo{CreatorID: &user.ID, RowStatus: &normal, ExcludeComments: true, OrderByTimeAsc: true})
	if err != nil {
		return &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to list memos", Cause: err}
	}
	loc := s.location(ctx, r)
	name := user.Nickname
	if name == "" {
		name = user.Username
	}
	var selected []*store.Memo
	for _, memo := range memos {
		if (start != nil && memo.CreatedTs < *start) || (end != nil && memo.CreatedTs >= *end) {
			continue
		}
		selected = append(selected, memo)
	}
	return s.render(ctx, w, "Memos · "+name, selected, loc, exportOptionsFromRequest(r), fmt.Sprintf("memos-%s-%s.docx", user.Username, time.Now().In(loc).Format("20060102-150405")))
}

// render converts memos with pandoc when available, otherwise with the
// built-in pure-Go generator.
func (s *Service) render(ctx context.Context, w http.ResponseWriter, title string, memos []*store.Memo, loc *time.Location, opts exportOptions, filename string) error {
	if opts.IncludeAttachments {
		doc, err := s.docxZipDoc(ctx, title, memos, loc, opts, filename)
		if err != nil {
			return err
		}
		return s.writeExportZip(w, []zipDoc{doc}, zipDownloadName(filename))
	}
	data, err := s.renderDocx(ctx, title, memos, loc, opts)
	if err != nil {
		return err
	}
	return writeBytes(w, data, filename)
}

// docxZipDoc renders memos into one Word document placed at the zip root,
// with the memos' attachments beside it. Attachment references in the
// document become relative links to those sibling files.
func (s *Service) docxZipDoc(ctx context.Context, title string, memos []*store.Memo, loc *time.Location, opts exportOptions, filename string) (zipDoc, error) {
	var atts []*zipAttachment
	for _, memo := range memos {
		atts = append(atts, s.memoAttachments(ctx, memo)...)
	}
	used := map[string]bool{}
	reserveName(used, filename)
	nameAttachments(used, atts)
	opts.links = linksFor(atts)
	data, err := s.renderDocx(ctx, title, memos, loc, opts)
	if err != nil {
		return zipDoc{}, err
	}
	return zipDoc{name: filename, data: data, atts: atts}, nil
}

func (s *Service) writeExportZip(w http.ResponseWriter, docs []zipDoc, filename string) error {
	data, err := buildExportZip(docs)
	if err != nil {
		return &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to build zip", Cause: err}
	}
	return writeFile(w, data, "application/zip", filename)
}

// renderDocx returns the .docx bytes for memos.
func (s *Service) renderDocx(ctx context.Context, title string, memos []*store.Memo, loc *time.Location, opts exportOptions) ([]byte, error) {
	if bin := pandocPath(); bin != "" {
		entries := make([]entry, 0, len(memos))
		for _, memo := range memos {
			sec := section(memo, loc, opts)
			entries = append(entries, entry{Title: sec.Title, Subtitle: sec.Subtitle, Markdown: stripTrailingTagLines(s.memoImages(ctx, memo, opts))})
		}
		md := buildMarkdown(entries)
		if len(entries) == 0 {
			md = "_No memos in the selected range._\n"
		}
		out, err := pandocConvert(ctx, bin, md, title)
		if err == nil {
			return out, nil
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		slog.Warn("docx export: pandoc conversion failed, falling back to built-in generator", "error", err)
	} else {
		pandocMissingOnce.Do(func() {
			slog.Warn("docx export: pandoc not found in PATH (or MEMOS_PANDOC_PATH); using built-in generator with limited Markdown support")
		})
	}
	doc := &docx.Document{Title: title}
	for _, memo := range memos {
		sec := section(memo, loc, opts)
		if opts.IncludeAttachments {
			// The built-in generator cannot embed images; link attachment
			// references to the files packed next to the document and list
			// the memo's attachments as relative links.
			sec.Markdown = s.builtinAttachmentLinks(ctx, memo, sec.Markdown, opts)
		}
		doc.Sections = append(doc.Sections, sec)
	}
	if len(doc.Sections) == 0 {
		doc.Sections = []docx.Section{{Markdown: "_No memos in the selected range._"}}
	}
	var buf bytes.Buffer
	if err := doc.Write(&buf); err != nil {
		return nil, &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to render docx", Cause: err}
	}
	return buf.Bytes(), nil
}

var pandocMissingOnce sync.Once

// exportOptions selects which metadata the Word/Markdown export prints.
// Both default to true (the historical output) when the client sends nothing.
type exportOptions struct {
	// IncludeTime prints the created-time heading and the "updated ..." stamp.
	IncludeTime bool
	// IncludeVisibility prints the PRIVATE / PROTECTED / PUBLIC label.
	IncludeVisibility bool
	// IncludeAttachments packs the exported document(s) into a zip together
	// with the memos' attachment files, in the same directory as the document
	// that references them. Defaults to false.
	IncludeAttachments bool

	// links maps attachment uid -> relative link for attachments packed next
	// to the document being rendered (only when IncludeAttachments).
	links attachmentLinks
	// origins are this instance's origins, for rewriting absolute URLs.
	origins []string
}

// exportOptionsFromQuery reads ?includeTime=&includeVisibility= ("false", "0"
// or "no" turn an option off). Missing or unparsable values keep the default.
func exportOptionsFromQuery(q url.Values) exportOptions {
	return exportOptions{
		IncludeTime:        boolParam(q.Get("includeTime"), true),
		IncludeVisibility:  boolParam(q.Get("includeVisibility"), true),
		IncludeAttachments: boolParam(q.Get("includeAttachments"), false),
	}
}

// exportOptionsFromRequest reads the export options and records the request's
// origins so absolute attachment URLs on this instance can be rewritten.
func exportOptionsFromRequest(r *http.Request) exportOptions {
	opts := exportOptionsFromQuery(r.URL.Query())
	opts.origins = requestOrigins(r)
	return opts
}

func boolParam(raw string, def bool) bool {
	if raw == "" {
		return def
	}
	v, err := strconv.ParseBool(raw)
	if err != nil {
		switch strings.ToLower(raw) {
		case "no", "off":
			return false
		case "yes", "on":
			return true
		}
		return def
	}
	return v
}

func section(memo *store.Memo, loc *time.Location, opts exportOptions) docx.Section {
	var sub []string
	if tags := memo.Payload.GetTags(); len(tags) > 0 {
		sub = append(sub, "#"+strings.Join(tags, " #"))
	}
	if opts.IncludeVisibility && memo.Visibility != "" && memo.Visibility != store.SpaceAudience {
		sub = append(sub, string(memo.Visibility))
	}
	if opts.IncludeTime && memo.UpdatedTs != memo.CreatedTs {
		sub = append(sub, "updated "+time.Unix(memo.UpdatedTs, 0).In(loc).Format("2006-01-02 15:04"))
	}
	title := ""
	if opts.IncludeTime {
		title = time.Unix(memo.CreatedTs, 0).In(loc).Format("2006-01-02 15:04 MST")
	}
	return docx.Section{
		Title:    title,
		Subtitle: strings.Join(sub, " · "),
		Markdown: stripTrailingTagLines(memo.Content),
	}
}

func writeBytes(w http.ResponseWriter, data []byte, filename string) error {
	w.Header().Set("Content-Type", docx.MediaType)
	w.Header().Set("Content-Disposition", "attachment; filename*=UTF-8''"+url.PathEscape(filename))
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.WriteHeader(http.StatusOK)
	_, err := w.Write(data)
	return err
}

// location resolves the zone for printed times: the tz query parameter, then
// the caller's saved custom time zone preference, then the server's local zone.
func (s *Service) location(ctx context.Context, r *http.Request) *time.Location {
	if tz := r.URL.Query().Get("tz"); tz != "" {
		if loc, err := time.LoadLocation(tz); err == nil {
			return loc
		}
	}
	if user, err := s.currentUser(ctx, r); err == nil && user != nil {
		key := storepb.UserSetting_GENERAL
		if setting, err := s.Store.GetUserSetting(ctx, &store.FindUserSetting{UserID: &user.ID, Key: key}); err == nil && setting != nil {
			if tz := setting.GetGeneral().GetTimezone(); tz != "" {
				if loc, err := time.LoadLocation(tz); err == nil {
					return loc
				}
			}
		}
	}
	return time.Local
}

func unixParam(r *http.Request, key string) (*int64, error) {
	raw := r.URL.Query().Get(key)
	if raw == "" {
		return nil, nil
	}
	v, err := strconv.ParseInt(raw, 10, 64)
	if err != nil {
		return nil, &httphandler.Error{Code: http.StatusBadRequest, Message: "invalid " + key}
	}
	return &v, nil
}

// checkRead applies the same read rules as the memo API.
func (s *Service) checkRead(ctx context.Context, r *http.Request, memo *store.Memo) error {
	allowAnonymous, err := s.Store.AllowsAnonymousAccess(ctx)
	if err != nil {
		return &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to get instance access policy", Cause: err}
	}
	facts, err := access.ResolveMemoReadFacts(ctx, s.Store, memo)
	if err != nil {
		return &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to resolve memo access", Cause: err}
	}
	user, err := s.currentUser(ctx, r)
	if err != nil {
		return &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to get current user", Cause: err}
	}
	readContext, err := facts.WithViewer(ctx, s.Store, user, allowAnonymous, nil)
	if err != nil {
		return &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to resolve memo access", Cause: err}
	}
	switch access.CheckMemoReadContext(readContext).Denial {
	case access.MemoReadDenialNone:
		return nil
	case access.MemoReadDenialNotFound:
		return &httphandler.Error{Code: http.StatusNotFound, Message: "memo not found"}
	case access.MemoReadDenialUnauthenticated:
		return &httphandler.Error{Code: http.StatusUnauthorized, Message: "unauthorized access"}
	default:
		return &httphandler.Error{Code: http.StatusForbidden, Message: "forbidden access"}
	}
}
