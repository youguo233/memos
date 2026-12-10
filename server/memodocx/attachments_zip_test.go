package memodocx

import (
	"testing"

	"github.com/usememos/memos/store"
)

func TestRewriteAttachmentLinks(t *testing.T) {
	links := attachmentLinks{"A1": "photo.png", "B2": "report.pdf"}
	in := "![p](/file/attachments/A1/x.png) [r](</file/attachments/B2/report.pdf>) [abs](https://log.hiyyg.com/file/attachments/B2/r.pdf) " +
		"[other](https://example.com/file/attachments/A1/x.png) [miss](/file/attachments/ZZ/z.txt)\n```\n/file/attachments/A1/x.png\n```\n"
	got := rewriteAttachmentLinks(in, links, []string{"log.hiyyg.com"})
	want := "![p](photo.png) [r](<report.pdf>) [abs](report.pdf) " +
		"[other](https://example.com/file/attachments/A1/x.png) [miss](/file/attachments/ZZ/z.txt)\n```\n/file/attachments/A1/x.png\n```\n"
	if got != want {
		t.Fatalf("got  %q\nwant %q", got, want)
	}
}

func TestSplitAttachmentName(t *testing.T) {
	cases := map[string][2]string{
		"report.pdf":      {"report", ".pdf"},
		"a/b/照片 1.PNG":    {"照片_1", ".PNG"},
		"../../etc/x.txt": {"x", ".txt"},
		"":                {"attachment", ""},
	}
	for in, want := range cases {
		s, e := splitAttachmentName(in)
		if s != want[0] || e != want[1] {
			t.Errorf("%q: got %q %q want %q %q", in, s, e, want[0], want[1])
		}
	}
	used := map[string]bool{}
	reserveName(used, "memo-x.md")
	atts := []*zipAttachment{
		{att: &store.Attachment{Filename: "memo-x.md"}},
		{att: &store.Attachment{Filename: "a.txt"}},
		{att: &store.Attachment{Filename: "A.txt"}},
	}
	nameAttachments(used, atts)
	if atts[0].name != "memo-x-2.md" || atts[1].name != "a.txt" || atts[2].name != "A-2.txt" {
		t.Fatalf("names: %q %q %q", atts[0].name, atts[1].name, atts[2].name)
	}
}
