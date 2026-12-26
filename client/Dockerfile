# WispShare frontend: build with Vite, serve with nginx.
FROM node:20-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Vite bakes these in at build time.
ARG VITE_API_URL=http://localhost:4000
ARG VITE_SITE_URL=
ARG VITE_POSTHOG_KEY=
ENV VITE_API_URL=$VITE_API_URL VITE_SITE_URL=$VITE_SITE_URL VITE_POSTHOG_KEY=$VITE_POSTHOG_KEY
RUN npm run build

FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=15s --timeout=3s CMD wget -qO- http://127.0.0.1/ > /dev/null || exit 1
