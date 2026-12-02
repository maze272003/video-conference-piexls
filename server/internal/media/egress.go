package media

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"sync/atomic"
)

// Egress control for meeting recording: a hand-rolled Twirp JSON client for the three
// calls the app needs (roadmap §2.1), mirroring removeParticipant. LiveKit routes egress
// RPCs through the media server, which dispatches them to the egress service over Redis;
// Start/Stop carry the roomRecord claim scoped to the room, Get the recorder claim.

// Egress status as normalized by this package, not LiveKit's raw enum names.
const (
	EgressActive   = "active"   // starting, active or ending
	EgressComplete = "complete" // file finalized
	EgressFailed   = "failed"   // aborted, failed or limit reached
	EgressNotFound = "notfound" // unknown egress id (gone with the room or the SFU)
)

var (
	ErrEgressDisabled = errors.New("egress not configured")
	errEgressNotFound = errors.New("egress not found")
)

// EgressFile is one finalized output file.
type EgressFile struct {
	Filename string
	Size     int64
}

// EgressInfo is the slice of LiveKit's EgressInfo the poll needs.
type EgressInfo struct {
	ID     string
	Status string // EgressActive | EgressComplete | EgressFailed | EgressNotFound
	Error  string
	Files  []EgressFile
}

// EgressStarted / EgressStopped count calls in any mode (tests, metrics).
var (
	EgressStarted atomic.Int64
	EgressStopped atomic.Int64
)

// fake egress state (dev/test only, TILEWORK_FAKE_SFU): deterministic ids, a file that
// appears on stop, GetEgress transitions running -> complete.
type fakeEgress struct {
	filepath string
	done     bool
}

var (
	fakeEgMu   sync.Mutex
	fakeEgSeq  int
	fakeEgLive = map[string]*fakeEgress{}
)

// StartEgress starts an audio-only MP4 room-composite recording of room, writing to
// filepath (an absolute path inside the shared EGRESS_DIR). It returns the egress id.
func (c *Client) StartEgress(ctx context.Context, room, filepath string) (string, error) {
	if !c.Enabled() {
		return "", ErrEgressDisabled
	}
	EgressStarted.Add(1)
	if c.fake {
		fakeEgMu.Lock()
		fakeEgSeq++
		id := "fake-egress-" + strconv.Itoa(fakeEgSeq)
		fakeEgLive[id] = &fakeEgress{filepath: filepath}
		fakeEgMu.Unlock()
		return id, nil
	}
	var out struct {
		EgressID string `json:"egress_id"`
	}
	body := map[string]any{
		"room_name":  room,
		"audio_only": true,
		"file_outputs": []map[string]any{{
			"file_type": "MP4", // explicit: audio-only defaults to OGG otherwise (review N3)
			"filepath":  filepath,
		}},
	}
	if err := c.twirpEgress(ctx, "StartRoomCompositeEgress", room, body, &out); err != nil {
		return "", err
	}
	if out.EgressID == "" {
		return "", errors.New("egress: empty egress id")
	}
	return out.EgressID, nil
}

// StopEgress asks the SFU to end a recording. The final file lands asynchronously; the
// poll observes it through GetEgress.
func (c *Client) StopEgress(ctx context.Context, room, id string) error {
	if !c.Enabled() {
		return ErrEgressDisabled
	}
	EgressStopped.Add(1)
	if c.fake {
		fakeEgMu.Lock()
		fe := fakeEgLive[id]
		if fe != nil && !fe.done {
			fe.done = true
			_ = os.MkdirAll(filepath.Dir(fe.filepath), 0o755)
			_ = os.WriteFile(fe.filepath, TinyMP4(), 0o644)
		}
		unknown := fe == nil
		fakeEgMu.Unlock()
		if unknown {
			return errEgressNotFound // same contract as the real client
		}
		return nil
	}
	return c.twirpEgress(ctx, "StopEgress", room, map[string]any{"egress_id": id}, &struct{}{})
}

// GetEgress reports the current state of one egress.
//
// livekit v1.13 removed the GetEgress Twirp route: ListEgress filtered by egress id
// is the supported read, and an unknown id comes back as an empty list (HTTP 200),
// not an error — so an empty list is normalized to EgressNotFound here.
func (c *Client) GetEgress(ctx context.Context, room, id string) (EgressInfo, error) {
	if !c.Enabled() {
		return EgressInfo{}, ErrEgressDisabled
	}
	if c.fake {
		fakeEgMu.Lock()
		fe := fakeEgLive[id]
		fakeEgMu.Unlock()
		if fe == nil {
			return EgressInfo{ID: id, Status: EgressNotFound}, nil
		}
		if !fe.done {
			return EgressInfo{ID: id, Status: EgressActive}, nil
		}
		sz := int64(TinyMP4Len)
		if fi, err := os.Stat(fe.filepath); err == nil {
			sz = fi.Size()
		}
		return EgressInfo{ID: id, Status: EgressComplete, Files: []EgressFile{{Filename: fe.filepath, Size: sz}}}, nil
	}
	var out struct {
		Items []struct {
			EgressID string `json:"egress_id"`
			Status   string `json:"status"`
			Error    string `json:"error"`
			Results  []struct {
				Filename string `json:"filename"`
				// proto3 JSON renders int64 fields as strings ("size":"36277")
				Size string `json:"size"`
			} `json:"file_results"`
		} `json:"items"`
	}
	if err := c.twirpEgress(ctx, "ListEgress", room, map[string]any{"egress_id": id}, &out); err != nil {
		return EgressInfo{}, err
	}
	if len(out.Items) == 0 {
		return EgressInfo{ID: id, Status: EgressNotFound}, nil
	}
	item := out.Items[0]
	info := EgressInfo{ID: item.EgressID, Error: item.Error}
	for _, f := range item.Results {
		size, _ := strconv.ParseInt(f.Size, 10, 64)
		info.Files = append(info.Files, EgressFile{Filename: f.Filename, Size: size})
	}
	switch item.Status {
	case "EGRESS_COMPLETE":
		info.Status = EgressComplete
	case "EGRESS_ABORTED", "EGRESS_FAILED", "EGRESS_LIMIT_REACHED":
		info.Status = EgressFailed
	default: // EGRESS_STARTING, EGRESS_ACTIVE, EGRESS_ENDING
		info.Status = EgressActive
	}
	return info, nil
}

// twirpEgress signs per-call claims (review N3) and decodes the JSON reply.
func (c *Client) twirpEgress(ctx context.Context, method, room string, body, out any) error {
	// the claim is the recorded room for every call — narrower than a roomList grant
	video := map[string]any{"roomRecord": true, "room": room}
	tok, err := c.sign(map[string]any{
		"iss":   c.cfg.Key,
		"nbf":   nowMinus10(),
		"exp":   nowPlus(60),
		"video": video,
	})
	if err != nil {
		return err
	}
	b, _ := json.Marshal(body)
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, c.cfg.APIURL+"/twirp/livekit.Egress/"+method, bytes.NewReader(b))
	req.Header.Set("Authorization", "Bearer "+tok)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return errEgressNotFound
	}
	if resp.StatusCode >= 300 {
		e, _ := io.ReadAll(io.LimitReader(resp.Body, 256))
		return fmt.Errorf("livekit egress %s: status %d: %s", method, resp.StatusCode, e)
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

// IsEgressNotFound reports whether err means "the SFU never knew or no longer knows this
// egress" (room gone, egress service restarted).
func IsEgressNotFound(err error) bool { return errors.Is(err, errEgressNotFound) }

// fakeEgressReset clears the shared fake-egress state (tests only).
func fakeEgressReset() {
	fakeEgMu.Lock()
	fakeEgSeq = 0
	fakeEgLive = map[string]*fakeEgress{}
	fakeEgMu.Unlock()
}

// ---- tiny MP4 ----

// TinyMP4 returns a structurally valid, zero-sample MP4 (ftyp + moov with one empty
// audio track) that a browser can open and http.ServeContent can range over. Original
// bytes, built here (invariant 10).
func TinyMP4() []byte { return bytes.Clone(tinyMP4) }

// TinyMP4Len is the exact size of TinyMP4()'s output.
var TinyMP4Len = len(tinyMP4)

var tinyMP4 = buildTinyMP4()

func buildTinyMP4() []byte {
	u32 := func(v uint32) []byte { b := make([]byte, 4); binary.BigEndian.PutUint32(b, v); return b }
	u16 := func(v uint16) []byte { b := make([]byte, 2); binary.BigEndian.PutUint16(b, v); return b }
	box := func(typ string, payload ...[]byte) []byte {
		var p []byte
		for _, q := range payload {
			p = append(p, q...)
		}
		out := u32(uint32(len(p) + 8))
		out = append(out, typ...)
		return append(out, p...)
	}
	matrix := func() (m []byte) {
		for _, v := range []uint32{0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000} {
			m = append(m, u32(v)...)
		}
		return m
	}

	ftyp := box("ftyp", []byte("isom"), u32(512), []byte("isomiso2mp41"))

	var mv []byte
	mv = append(mv, u32(0)...)          // version + flags
	mv = append(mv, u32(0)...)          // creation
	mv = append(mv, u32(0)...)          // modification
	mv = append(mv, u32(1000)...)       // timescale
	mv = append(mv, u32(0)...)          // duration
	mv = append(mv, u32(0x10000)...)    // rate (1.0)
	mv = append(mv, u16(0x100)...)      // volume
	mv = append(mv, u16(0)...)          // reserved
	mv = append(mv, make([]byte, 8)...) // reserved
	mv = append(mv, matrix()...)
	mv = append(mv, make([]byte, 24)...) // pre_defined
	mv = append(mv, u32(2)...)           // next_track_id

	var tk []byte
	tk = append(tk, u32(7)...)          // flags: enabled | in_movie | in_preview
	tk = append(tk, u32(0)...)          // creation
	tk = append(tk, u32(0)...)          // modification
	tk = append(tk, u32(1)...)          // track_id
	tk = append(tk, u32(0)...)          // duration
	tk = append(tk, make([]byte, 8)...) // reserved
	tk = append(tk, u16(0)...)          // layer
	tk = append(tk, u16(0)...)          // alternate group
	tk = append(tk, u16(0x100)...)      // volume (an audio track)
	tk = append(tk, u16(0)...)          // reserved
	tk = append(tk, matrix()...)
	tk = append(tk, u32(0)...) // width
	tk = append(tk, u32(0)...) // height

	var md []byte
	md = append(md, u32(0)...)      // version + flags
	md = append(md, u32(0)...)      // creation
	md = append(md, u32(0)...)      // modification
	md = append(md, u32(44100)...)  // timescale
	md = append(md, u32(0)...)      // duration
	md = append(md, u16(0x55C4)...) // language "und"
	md = append(md, u16(0)...)      // pre_defined

	hdlr := box("hdlr", u32(0), []byte("soun"), make([]byte, 12), []byte("SoundHandler\x00"))
	smhd := box("smhd", u32(0), u16(0), u16(0))
	dref := box("dref", u32(0), u32(1), box("url ", u32(1)))

	var ma []byte                       // mp4a sample entry
	ma = append(ma, make([]byte, 6)...) // reserved
	ma = append(ma, u16(1)...)          // data_reference_index
	ma = append(ma, u32(0)...)          // version + revision
	ma = append(ma, u32(0)...)          // vendor
	ma = append(ma, u16(1)...)          // channel count (mono)
	ma = append(ma, u16(16)...)         // sample size
	ma = append(ma, u16(0)...)          // compression id
	ma = append(ma, u16(0)...)          // packet size
	ma = append(ma, u32(44100<<16)...)  // sample rate, 16.16 fixed point

	stsd := box("stsd", u32(0), u32(1), box("mp4a", ma))
	stbl := box("stbl", stsd,
		box("stts", u32(0), u32(0)),
		box("stsc", u32(0), u32(0)),
		box("stsz", u32(0), u32(0), u32(0)),
		box("stco", u32(0), u32(0)))
	mdia := box("mdia", box("mdhd", md), hdlr, box("minf", smhd, box("dinf", dref), stbl))
	moov := box("moov", box("mvhd", mv), box("trak", box("tkhd", tk), mdia))

	return append(ftyp, moov...)
}
