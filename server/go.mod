module tilework

go 1.26.5

// The stdlib is scanned by govulncheck (scripts/gauntlet.sh dep-govulncheck, CI fatal
// step): the toolchain pin is the vulnerability floor and tracks the newest Go patch,
// because the advisory DB moves — four more stdlib advisories (GO-2026-7038, -7049,
// -7051, -7052) landed 2026-12-12 against go1.27.4, all fixed in go1.27.5. Builders
// older than the pin automatically download it (GOTOOLCHAIN=auto since Go 1.21).
toolchain go1.27.5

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
