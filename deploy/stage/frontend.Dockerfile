FROM node:22-bookworm-slim AS build
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN node tools/fetch-avatar.mjs && npm run build
FROM nginx:1.28-alpine
COPY deploy/stage/nginx.conf.template /etc/nginx/templates/default.conf.template
# Service name of the backend this frontend proxies to; one namespace may host several.
ENV BACKEND_HOST=backend
COPY --from=build /src/frontend/dist /usr/share/nginx/html
ARG SOURCE_SHA=local
LABEL org.opencontainers.image.revision=${SOURCE_SHA}
# The backend reports its commit at /api/release; this is the frontend's, so a
# rollout can be confirmed on both halves (PR previews wait for it).
RUN printf '{"source_sha":"%s"}\n' "${SOURCE_SHA}" > /usr/share/nginx/html/revision.json
# 用映像內建的 nginx 使用者（101）執行。啟動時要寫的只有 conf.d（由 template 產生設定）、
# /var/cache/nginx 與 /tmp 的 pid。
# GCP 的啟動腳本會用 sed -i 改 templates/default.conf.template 的 `listen 80;`，所以 templates 目錄也要可寫，那一行的格式不能動。
# 先刪掉內建的 default.conf：設定產生失敗時會連不上，而不是用沒有 /api 的預設站台假裝正常。
# setcap 只給 nginx「開 1024 以下 port」這一項能力，開 80 才不必靠主機的設定。
RUN apk add --no-cache --virtual .setcap libcap-setcap \
    && setcap cap_net_bind_service=+ep /usr/sbin/nginx \
    && apk del .setcap \
    && rm /etc/nginx/conf.d/default.conf \
    && sed -i -e '/^user /d' -e 's,/run/nginx.pid,/tmp/nginx.pid,' /etc/nginx/nginx.conf \
    && chown -R 101:101 /etc/nginx/conf.d /etc/nginx/templates /var/cache/nginx
EXPOSE 80
USER 101:101
