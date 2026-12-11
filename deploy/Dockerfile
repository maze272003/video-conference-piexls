# Multi-stage build: web bundle + static Go binary in a distroless image.
# Multi-arch (linux/amd64, linux/arm64): the web bundle and the Go cross-compile run on the build host,
# only the final distroless layer is per-architecture, so no emulation is needed.
FROM --platform=$BUILDPLATFORM node:24-alpine AS web
WORKDIR /w
RUN corepack enable
COPY web/package.json web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY web/ ./
RUN pnpm build

FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS server
# golang:1.27-alpine floats within the minor; server/go.mod pins toolchain go1.27.4 as
# the exact floor (the govulncheck-clean stdlib), and Go auto-switches to it if needed.
ARG TARGETOS=linux
ARG TARGETARCH
# Build stamp: pass --build-arg TILEWORK_VERSION=$(git rev-parse --short HEAD). Empty keeps it off the wire.
ARG TILEWORK_VERSION=
WORKDIR /s
COPY server/go.mod server/go.sum ./
RUN go mod download
COPY server/ ./
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w -X tilework/internal/config.Version=${TILEWORK_VERSION}" -o /out/tilework ./cmd/tilework \
 && mkdir /data

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=server /out/tilework /app/tilework
COPY --from=web /w/dist /app/web
COPY --from=server --chown=65532:65532 /data /data
ENV TILEWORK_STATIC_DIR=/app/web TILEWORK_DB=/data/tilework.db TILEWORK_ADDR=:8080
VOLUME /data
EXPOSE 8080
USER nonroot
ENTRYPOINT ["/app/tilework"]
