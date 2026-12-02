package media

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func discLogger() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

// TinyMP4 must be a walkable box structure whose total size matches TinyMP4Len.
func TestTinyMP4IsValid(t *testing.T) {
	b := TinyMP4()
	if len(b) != TinyMP4Len || len(b) < 64 {
		t.Fatalf("size mismatch: %d vs %d", len(b), TinyMP4Len)
	}
	pos, boxes := 0, []string{}
	for pos+8 <= len(b) {
		size := int(binary.BigEndian.Uint32(b[pos : pos+4]))
		if size < 8 || pos+size > len(b) {
			t.Fatalf("bad box at %d: size %d", pos, size)
		}
		boxes = append(boxes, string(b[pos+4:pos+8]))
		pos += size
	}
	if pos != len(b) {
		t.Fatalf("trailing bytes: %d of %d", pos, len(b))
	}
	if strings.Join(boxes, ",") != "ftyp,moov" {
		t.Fatalf("top-level boxes: %v", boxes)
	}
}

func TestFakeEgressLifecycle(t *testing.T) {
	fakeEgressReset()
	c := NewFake(discLogger())
	ctx := context.Background()
	dir := t.TempDir()
	file := filepath.Join(dir, "rec.mp4")

	id, err := c.StartEgress(ctx, "o1.r.aurora", file)
	if err != nil || id == "" {
		t.Fatalf("start: %v %q", err, id)
	}
	if info, _ := c.GetEgress(ctx, "r", id); info.Status != EgressActive {
		t.Fatalf("fresh egress must be active: %+v", info)
	}
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatal("no file may exist before the egress ends")
	}
	if err := c.StopEgress(ctx, "r", id); err != nil {
		t.Fatal(err)
	}
	info, err := c.GetEgress(ctx, "r", id)
	if err != nil || info.Status != EgressComplete {
		t.Fatalf("stopped egress: %v %+v", err, info)
	}
	if len(info.Files) != 1 || info.Files[0].Size != int64(TinyMP4Len) {
		t.Fatalf("file result: %+v", info.Files)
	}
	if fi, err := os.Stat(file); err != nil || fi.Size() != int64(TinyMP4Len) {
		t.Fatalf("file on disk: %v %d", err, fi)
	}
	if info, _ := c.GetEgress(ctx, "r", "unknown"); info.Status != EgressNotFound {
		t.Fatalf("unknown egress: %+v", info)
	}
}

// The real client must send the exact shapes LiveKit's Twirp routes expect and map the
// status enum faithfully.
func TestEgressTwirpShapes(t *testing.T) {
	var startBody, stopBody, listBody map[string]any
	var startAuth, listAuth string
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		switch r.URL.Path {
		case "/twirp/livekit.Egress/StartRoomCompositeEgress":
			startAuth = r.Header.Get("Authorization")
			json.Unmarshal(b, &startBody)
			writeJSONEgress(w, map[string]any{"egress_id": "EG123", "status": "EGRESS_ACTIVE"})
		case "/twirp/livekit.Egress/StopEgress":
			json.Unmarshal(b, &stopBody)
			writeJSONEgress(w, map[string]any{"egress_id": "EG123", "status": "EGRESS_ENDING"})
		case "/twirp/livekit.Egress/ListEgress":
			// livekit v1.13 replaced GetEgress with ListEgress; an unknown id is an
			// empty list (HTTP 200), not an error
			listAuth = r.Header.Get("Authorization")
			json.Unmarshal(b, &listBody)
			if listBody["egress_id"] != "EG123" {
				writeJSONEgress(w, map[string]any{"items": []any{}})
				return
			}
			writeJSONEgress(w, map[string]any{"items": []any{map[string]any{
				"egress_id": "EG123", "status": "EGRESS_COMPLETE",
				// proto3 JSON renders int64 fields as strings, exactly like livekit does
				"file_results": []map[string]any{{"filename": "/out/rec.mp4", "size": "42"}}}}})
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()
	c := New(Config{PublicURL: "ws://x", APIURL: ts.URL, Key: "k", Secret: strings.Repeat("s", 32), TokenTTL: 30e9}, discLogger())
	ctx := context.Background()

	id, err := c.StartEgress(ctx, "o1.r.aurora", "/out/rec.mp4")
	if err != nil || id != "EG123" {
		t.Fatalf("start: %v %q", err, id)
	}
	if startBody["room_name"] != "o1.r.aurora" || startBody["audio_only"] != true {
		t.Fatalf("start body: %v", startBody)
	}
	outs := startBody["file_outputs"].([]any)
	fo := outs[0].(map[string]any)
	if fo["file_type"] != "MP4" || fo["filepath"] != "/out/rec.mp4" {
		t.Fatalf("file output: %v", fo)
	}
	if !strings.Contains(startAuth, "Bearer ") {
		t.Fatal("start must carry a bearer token")
	}
	if err := c.StopEgress(ctx, "r", "EG123"); err != nil {
		t.Fatal(err)
	}
	if stopBody["egress_id"] != "EG123" {
		t.Fatalf("stop body: %v", stopBody)
	}
	info, err := c.GetEgress(ctx, "r", "EG123")
	if err != nil || info.Status != EgressComplete || len(info.Files) != 1 || info.Files[0].Size != 42 {
		t.Fatalf("get: %v %+v", err, info)
	}
	if listBody["egress_id"] != "EG123" {
		t.Fatalf("list body: %v", listBody)
	}
	if listAuth == "" {
		t.Fatal("list must carry a bearer token")
	}

	// an unknown egress id (livekit answers with an empty list) must normalize to a
	// not-found status
	c2 := New(Config{PublicURL: "ws://x", APIURL: ts.URL, Key: "k", Secret: strings.Repeat("s", 32), TokenTTL: 30e9}, discLogger())
	info2, err := c2.GetEgress(ctx, "r", "nope")
	if err != nil || info2.Status != EgressNotFound {
		t.Fatalf("unknown id must be a not-found status: %v %+v", err, info2)
	}
}

func writeJSONEgress(w http.ResponseWriter, v map[string]any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}
