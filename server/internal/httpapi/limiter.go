package httpapi

import (
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// limiter is a small per-key token bucket (used for HTTP endpoints).
type limiter struct {
	mu    sync.Mutex
	rate  float64
	burst float64
	m     map[string]*bucket
	last  time.Time
}

type bucket struct {
	tokens float64
	at     time.Time
}

func newLimiter(perSec, burst float64) *limiter {
	return &limiter{rate: perSec, burst: burst, m: map[string]*bucket{}}
}

func (l *limiter) Allow(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	if now.Sub(l.last) > time.Minute { // opportunistic cleanup
		for k, b := range l.m {
			if now.Sub(b.at) > time.Minute {
				delete(l.m, k)
			}
		}
		l.last = now
	}
	b := l.m[key]
	if b == nil {
		b = &bucket{tokens: l.burst, at: now}
		l.m[key] = b
	}
	b.tokens += now.Sub(b.at).Seconds() * l.rate
	if b.tokens > l.burst {
		b.tokens = l.burst
	}
	b.at = now
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

// ipFromRequest resolves the rate-limit key for one request. X-Forwarded-For is honored
// only when the direct peer is a trusted proxy (TILEWORK_TRUSTED_PROXIES): walk
// right-to-left past trusted proxy hops; the first untrusted entry is the client. A
// forged XFF from an untrusted peer is ignored entirely — it must not buy rate budget.
// When every hop is trusted (or the header is absent) the peer address itself is the
// key: fail closed to the proxy, never to a spoofed hop.
func ipFromRequest(remoteAddr, xff string, trusted []*net.IPNet) string {
	peer, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		// A real net/http peer always carries a port; a portless RemoteAddr is not a
		// proxy connection we can attribute. Fail closed to the peer and ignore XFF —
		// never activate forwarding trust on an address we cannot parse as host:port.
		return remoteAddr
	}
	pip := net.ParseIP(peer)
	if pip == nil || !ipInAny(pip, trusted) {
		return peer
	}
	entries := strings.Split(xff, ",")
	for i := len(entries) - 1; i >= 0; i-- {
		e := strings.TrimSpace(entries[i])
		if e == "" {
			continue
		}
		if h, _, err := net.SplitHostPort(e); err == nil {
			e = h
		}
		eip := net.ParseIP(e)
		if eip == nil || ipInAny(eip, trusted) {
			continue
		}
		return e
	}
	return peer
}

func ipInAny(ip net.IP, nets []*net.IPNet) bool {
	for _, n := range nets {
		if n.Contains(ip) {
			return true
		}
	}
	return false
}

func (s *Server) clientIP(r *http.Request) string {
	return ipFromRequest(r.RemoteAddr, r.Header.Get("X-Forwarded-For"), s.cfg.TrustedProxies)
}

// connBucket is a non-locking token bucket owned by one connection goroutine.
type connBucket struct {
	tokens, rate, burst float64
	at                  time.Time
}

func newConnBucket(rate, burst float64) *connBucket {
	return &connBucket{tokens: burst, rate: rate, burst: burst, at: time.Now()}
}

func (b *connBucket) allow(now time.Time) bool {
	b.tokens += now.Sub(b.at).Seconds() * b.rate
	if b.tokens > b.burst {
		b.tokens = b.burst
	}
	b.at = now
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}
