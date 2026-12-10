module tilework

go 1.26.5

// The stdlib is scanned by govulncheck (scripts/gauntlet.sh dep-govulncheck, CI fatal
// step): the toolchain pin is the vulnerability floor — go1.27.4 closes every open
// stdlib advisory at the time of writing (GO-2026-6859 needs .4; the rest need .2/.3).
// Builders older than this automatically download it (GOTOOLCHAIN=auto since Go 1.21).
toolchain go1.27.4

require (
	github.com/coder/websocket v1.8.15
	modernc.org/sqlite v1.60.1
)

require (
	github.com/dustin/go-humanize v1.0.1 // indirect
	github.com/google/uuid v1.6.0 // indirect
	github.com/mattn/go-isatty v0.0.24 // indirect
	github.com/ncruces/go-strftime v1.0.0 // indirect
	github.com/remyoudompheng/bigfft v0.0.0-20230129092748-24d4a6f8daec // indirect
	golang.org/x/sys v0.48.0 // indirect
	modernc.org/libc v1.77.1 // indirect
	modernc.org/mathutil v1.7.1 // indirect
	modernc.org/memory v1.12.1 // indirect
)
