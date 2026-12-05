# syntax=docker/dockerfile:1
FROM rust:1.91-slim AS worker
WORKDIR /src
RUN --mount=type=secret,id=build_ca \
    SSL_CERT_FILE=$(if test -f /run/secrets/build_ca; then echo /run/secrets/build_ca; else echo /etc/ssl/certs/ca-certificates.crt; fi) \
    rustup target add aarch64-unknown-linux-musl
COPY worker/ ./
ENV CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER=rust-lld
RUN cargo build --locked --release --target aarch64-unknown-linux-musl

FROM composer:2 AS laravel
WORKDIR /app
COPY backend/composer.* ./
RUN --mount=type=secret,id=build_ca \
    COMPOSER_CAFILE=$(if test -f /run/secrets/build_ca; then echo /run/secrets/build_ca; else echo /etc/ssl/certs/ca-certificates.crt; fi) \
    composer install --no-dev --prefer-dist --no-progress --no-scripts --no-interaction --ignore-platform-req=ext-pdo_sqlite
COPY backend/ ./
RUN composer dump-autoload --no-dev --no-scripts --classmap-authoritative

FROM alpine:3.24.4 AS image
RUN --mount=type=secret,id=build_ca \
    export SSL_CERT_FILE=$(if test -f /run/secrets/build_ca; then echo /run/secrets/build_ca; else echo /etc/ssl/certs/ca-certificates.crt; fi); \
    apk add --no-cache curl erofs-utils && \
    curl -fsSL --cacert "$SSL_CERT_FILE" https://dl-cdn.alpinelinux.org/alpine/v3.24/releases/aarch64/alpine-minirootfs-3.24.4-aarch64.tar.gz -o /tmp/rootfs.tgz && \
    echo '4b14c18f7e90a063b61462ea1462a5732c154bf6adad594974fe6487cd98a8de  /tmp/rootfs.tgz' | sha256sum -c - && \
    mkdir /rootfs && tar -xzf /tmp/rootfs.tgz -C /rootfs && \
    apk --root /rootfs --arch aarch64 --no-scripts --no-cache add \
      php84 php84-ctype php84-dom php84-fileinfo php84-iconv php84-mbstring php84-opcache \
      php84-openssl php84-posix php84-pdo_sqlite php84-phar php84-session php84-tokenizer \
      ca-certificates-bundle libgcc libstdc++ git
COPY --from=laravel /app /rootfs/opt/kodama
COPY --from=worker /src/target/aarch64-unknown-linux-musl/release/kodama-reply /rootfs/usr/local/bin/
COPY guest/inittab /rootfs/etc/inittab
COPY guest/start.sh /rootfs/usr/local/sbin/kodama-start
RUN mkdir -p /rootfs/data /rootfs/home/user /rootfs/opt/agents /out && \
    printf 'user:x:1000:1000:Kodama:/home/user:/bin/sh\n' >> /rootfs/etc/passwd && \
    printf 'kodama:x:1000:\n' >> /rootfs/etc/group && \
    chmod -R a+rX /rootfs/opt/kodama && \
    chown 1000:1000 /rootfs/home/user && chmod 755 /rootfs/usr/local/sbin/kodama-start && \
    echo alpine > /rootfs/usr/lib/kw-distro && echo kodama-v1 > /rootfs/usr/lib/kw-image && \
    mkfs.erofs --quiet -L kwroot /out/alpine.erofs /rootfs

FROM scratch
COPY --from=image /out/ /
