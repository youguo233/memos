package memodocx

import (
	"archive/zip"
	"bytes"
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/pkg/errors"

	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/store"
)

// zipAttachment is one attachment file packed next to an exported document.
type zipAttachment struct {
	att  *store.Attachment
	name string // unique file name in the document's directory
	data []byte
}

// memoAttachments lists a memo's attachments that have readable stored
// content, oldest first. Attachments that cannot be read (external links,
// missing files, storage errors) are skipped with a warning.
func (s *Service) memoAttachments(ctx context.Context, memo *store.Memo) []*zipAttachment {
	atts, err := s.Store.ListAttachments(ctx, &store.FindAttachment{MemoID: &memo.ID})
	if err != nil {
		slog.Warn("export: failed to list attachments", "memo", memo.UID, "error", err)
		return nil
	}
	// Oldest first, so duplicate file names get their "-2" suffix in upload order.
	slices.SortStableFunc(atts, func(a, b *store.Attachment) int { return int(a.ID - b.ID) })
	var out []*zipAttachment
	for _, a := range atts {
		data, err := s.attachmentFileBytes(ctx, a)
		if err != nil {
			slog.Warn("export: attachment skipped", "memo", memo.UID, "attachment", a.UID, "error", err)
			continue
		}
		out = append(out, &zipAttachment{att: a, data: data})
	}
	return out
}

// attachmentFileBytes reads the complete stored content of an attachment
// (DB blob, local disk, or S3) without the size cap used for inline images.
func (s *Service) attachmentFileBytes(ctx context.Context, a *store.Attachment) ([]byte, error) {
	switch a.StorageType {
	case storepb.AttachmentStorageType_S3:
		driver, obj, err := s.Store.ResolveAttachmentS3Driver(ctx, a)
		if err != nil {
			return nil, err
		}
		o, err := driver.GetObjectStream(ctx, obj.Key, "")
		if err != nil {
			return nil, errors.Wrap(err, "failed to stream from S3")
		}
		defer o.Body.Close()
		return io.ReadAll(o.Body)
	case storepb.AttachmentStorageType_EXTERNAL:
		return nil, errors.New("external attachment is a link, not a stored file")
	default:
		return s.attachmentBlob(ctx, a)
	}
}

// nameAttachments gives each attachment a unique, safe file name that does
// not clash with the names already in used (the exported document, earlier
// attachments). Names are compared case-insensitively because Windows and
// macOS extract zip entries into case-insensitive folders.
func nameAttachments(used map[string]bool, atts []*zipAttachment) {
	for _, za := range atts {
		stem, ext := splitAttachmentName(za.att.Filename)
		za.name = uniqueNameFold(used, stem, ext)
	}
}

func reserveName(used map[string]bool, name string) {
	used[strings.ToLower(name)] = true
}

func uniqueNameFold(used map[string]bool, stem, ext string) string {
	name := stem + ext
	for i := 2; used[strings.ToLower(name)]; i++ {
		name = stem + "-" + strconv.Itoa(i) + ext
	}
	reserveName(used, name)
	return name
}

// splitAttachmentName returns a safe stem and extension (with dot) for a zip
// entry. Directory parts are dropped; an empty stem becomes "attachment".
func splitAttachmentName(filename string) (string, string) {
	base := path.Base(strings.ReplaceAll(strings.TrimSpace(filename), "\\", "/"))
	if base == "." || base == "/" {
		base = ""
	}
	ext := path.Ext(base)
	stem := strings.TrimSuffix(base, ext)
	if ext == base { // dotfile such as ".env": keep as stem
		stem, ext = base, ""
	}
	stem = strings.Trim(safeName(stem), "_")
	if stem == "" || stem == "memos" && strings.Trim(base, " _.") == "" {
		stem = "attachment"
	}
	if ext != "" {
		ext = "." + strings.Trim(safeName(strings.TrimPrefix(ext, ".")), "_")
		if ext == "." {
			ext = ""
		}
	}
	return stem, ext
}

// attachmentLinks maps an attachment uid to its relative Markdown link
// destination in the document's directory, e.g. "report.pdf".
type attachmentLinks map[string]string

func linksFor(atts []*zipAttachment) attachmentLinks {
	links := attachmentLinks{}
	for _, za := range atts {
		links[za.att.UID] = escapeLinkPath(za.name)
	}
	return links
}

// escapeLinkPath percent-encodes characters that would end a Markdown link
// destination or a URI.
func escapeLinkPath(p string) string {
	var b strings.Builder
	for _, r := range p {
		switch r {
		case ' ', '(', ')', '<', '>', '"', '#', '?', '%', '\\':
			b.WriteString(url.PathEscape(string(r)))
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// memoAttachmentURLRe matches a Memos attachment URL, relative or absolute
// ("[origin]/file/attachments/{uid}[/{filename}][?query]"). Group 1 is the
// optional origin, group 2 the uid.
var memoAttachmentURLRe = regexp.MustCompile(`(?:(https?://[^\s/<>"'()\[\]]+))?/file/attachments/([^/?#\s<>"')\]]+)(?:/[^\s<>"')\]?#]*)?(?:\?[^\s<>"')\]#]*)?`)

// rewriteAttachmentLinks points Markdown links and images that target an
// attachment packed in the zip at that file, which sits in the same directory
// as the document. Other URLs are left unchanged, including absolute URLs on
// hosts other than this instance. Fenced code blocks are left untouched.
func rewriteAttachmentLinks(md string, links attachmentLinks, origins []string) string {
	if len(links) == 0 || !strings.Contains(md, "/file/attachments/") {
		return md
	}
	lines := strings.SplitAfter(md, "\n")
	fence := ""
	var out strings.Builder
	for _, l := range lines {
		t := strings.TrimLeft(l, " ")
		if fence == "" && (strings.HasPrefix(t, "```") || strings.HasPrefix(t, "~~~")) {
			fence = t[:3]
			out.WriteString(l)
			continue
		}
		if fence != "" {
			if strings.HasPrefix(t, fence) {
				fence = ""
			}
			out.WriteString(l)
			continue
		}
		out.WriteString(memoAttachmentURLRe.ReplaceAllStringFunc(l, func(m string) string {
			sm := memoAttachmentURLRe.FindStringSubmatch(m)
			if sm[1] != "" && !originAllowed(sm[1], origins) {
				return m
			}
			uid, err := url.PathUnescape(sm[2])
			if err != nil {
				uid = sm[2]
			}
			if rel, ok := links[uid]; ok {
				return rel
			}
			return m
		}))
	}
	return out.String()
}

func originAllowed(origin string, origins []string) bool {
	host := originHost(origin)
	for _, o := range origins {
		if strings.EqualFold(originHost(o), host) {
			return true
		}
	}
	return false
}

func originHost(origin string) string {
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		return strings.TrimRight(origin, "/")
	}
	return u.Host
}

// requestOrigins returns origins that identify this Memos instance in
// absolute attachment URLs: the request host (honouring X-Forwarded-Host).
func requestOrigins(r *http.Request) []string {
	var out []string
	for _, h := range []string{r.Header.Get("X-Forwarded-Host"), r.Host} {
		if i := strings.IndexByte(h, ','); i >= 0 {
			h = h[:i]
		}
		if h = strings.TrimSpace(h); h != "" {
			out = append(out, h)
		}
	}
	return out
}

// zipDoc is one exported document and the attachments in its directory.
type zipDoc struct {
	dir  string // "" for the zip root, otherwise "folder/"
	name string // document file name
	data []byte
	mod  time.Time
	atts []*zipAttachment
}

func buildExportZip(docs []zipDoc) ([]byte, error) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, d := range docs {
		if err := addZipFile(zw, d.dir+d.name, d.data, d.mod); err != nil {
			return nil, err
		}
		for _, za := range d.atts {
			if err := addZipFile(zw, d.dir+za.name, za.data, time.Unix(za.att.UpdatedTs, 0)); err != nil {
				return nil, err
			}
		}
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func addZipFile(zw *zip.Writer, name string, data []byte, mod time.Time) error {
	h := &zip.FileHeader{Name: name, Method: zip.Deflate}
	if mod.Unix() > 0 {
		h.Modified = mod
	}
	f, err := zw.CreateHeader(h)
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	return err
}

// zipDownloadName swaps the extension of a document download name for .zip.
func zipDownloadName(name string) string {
	return strings.TrimSuffix(name, path.Ext(name)) + ".zip"
}

// builtinAttachmentLinks adapts one memo's Markdown for the built-in DOCX
// generator when attachments are packed in the zip: /file/attachments links
// become relative links to the sibling files, and attachments not referenced
// in the body are listed at the end as relative links.
func (s *Service) builtinAttachmentLinks(ctx context.Context, memo *store.Memo, md string, opts exportOptions) string {
	md = rewriteAttachmentLinks(md, opts.links, opts.origins)
	atts, err := s.Store.ListAttachments(ctx, &store.FindAttachment{MemoID: &memo.ID})
	if err != nil {
		slog.Warn("docx export: failed to list attachments", "memo", memo.UID, "error", err)
	}
	slices.SortStableFunc(atts, func(a, b *store.Attachment) int { return int(a.ID - b.ID) })
	var files []string
	for _, a := range atts {
		rel, ok := opts.links[a.UID]
		if !ok || strings.Contains(memo.Content, a.UID) {
			continue
		}
		files = append(files, "- ["+escapeInline(a.Filename)+"](<"+rel+">)")
	}
	if len(files) > 0 {
		md = strings.TrimRight(md, "\n") + "\n\n*Attachments:*\n\n" + strings.Join(files, "\n")
	}
	return md
}
