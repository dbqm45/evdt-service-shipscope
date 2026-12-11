# One image for both processes (compose.yaml): the web service (default command) and the worker
# (`node server/worker.js`); migrations run from it once before either starts (`node server/scripts/migrate.js`).
# Built from the repo root like render.yaml, because the server reads ../docs (dashboard pages and the release model)
# and ../adapters/flags (the flags file readers). server/test/container.test.js checks it against render.yaml.
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app

COPY server/package.json server/package-lock.json ./server/
RUN npm ci --prefix server --omit=dev --no-audit --no-fund && npm cache clean --force

COPY adapters/flags/*.js ./adapters/flags/
COPY docs/*.html docs/*.css docs/*.js docs/*.svg ./docs/
# The suite's look (a pinned copy, scripts/sync-design.js): the app switcher's stylesheet and the marks.
COPY docs/design ./docs/design
COPY server ./server

USER node
ENV PORT=3000
EXPOSE 3000
CMD ["node", "server/web.js"]
