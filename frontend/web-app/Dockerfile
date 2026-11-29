FROM nginx:1.30.8-alpine@sha256:8eb04fe3b385090e9aa02961f77398ad09b6bf33ab07f6669a5bb7acce22c0d3

# The pinned base predates Alpine security fixes; scan the final image before delivery.
RUN apk upgrade --no-cache

COPY web-app/nginx.conf /etc/nginx/conf.d/default.conf
COPY web-app/dist /usr/share/nginx/html

EXPOSE 80
