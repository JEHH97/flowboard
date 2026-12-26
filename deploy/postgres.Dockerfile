FROM postgres:17.12-alpine3.24@sha256:b1a82bbd00d3a590fa07ae000cf6043af30b41589fe4d1bfc758239d5ea610d7

# Keep Alpine 3.24 packages patched and drop gosu: Compose runs this container
# as the postgres UID, so the root-only privilege drop helper is not needed.
RUN apk upgrade --no-cache \
  && rm -f /usr/local/bin/gosu
