package httpapi

import (
	"net"
	"strings"
	"testing"
)

func TestIPFromRequest(t *testing.T) {
	cidr := func(s string) *net.IPNet {
		_, n, _ := net.ParseCIDR(s)
		return n
	}
	trusted := []*net.IPNet{cidr("10.0.0.0/8")}
	cases := []struct {
		name   string
		remote string
		xff    string
		want   string
	}{
		{"untrusted peer, no XFF", "1.2.3.4:5", "", "1.2.3.4"},
		{"forged XFF from untrusted peer is ignored", "1.2.3.4:5", "9.9.9.9", "1.2.3.4"},
		{"one trusted proxy: rightmost entry is the client", "10.0.0.9:5", "9.9.9.9", "9.9.9.9"},
		{"trusted chain: walk past trusted hops", "10.0.0.9:5", "9.9.9.9, 10.0.0.2", "9.9.9.9"},
		{"all hops trusted: fall back to the peer (fail closed)", "10.0.0.9:5", "10.0.0.2, 10.0.0.3", "10.0.0.9"},
		{"trusted proxy, empty XFF", "10.0.0.9:5", "", "10.0.0.9"},
		{"RemoteAddr without port", "10.0.0.9", "9.9.9.9", "10.0.0.9"},
		{"XFF entry with port", "10.0.0.9:5", "9.9.9.9:443", "9.9.9.9"},
		{"IPv6 peer", "[::1]:5", "", "::1"},
		{"unparseable XFF entry is skipped", "10.0.0.9:5", "garbage", "10.0.0.9"},
		{"no trust configured ignores XFF", "10.0.0.9:5", "9.9.9.9", "10.0.0.9"},
	}
	for _, c := range cases {
		var nets []*net.IPNet
		if !strings.Contains(c.name, "no trust") {
			nets = trusted
		}
		if got := ipFromRequest(c.remote, c.xff, nets); got != c.want {
			t.Errorf("%s: got %q want %q", c.name, got, c.want)
		}
	}
}
