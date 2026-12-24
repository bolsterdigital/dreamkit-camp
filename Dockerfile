# One stage: Node runs the .ts sources directly (type stripping), so there is no build.
# Rejected: a two-stage tsc build; nothing to compile.
# The SQLite database lives on a Coolify volume mounted at /data (SAMEN_DB), so a
# redeploy keeps it; the copy outside the box is pulled from GET /v1/backup (src/opslag/backup.ts).
# /health shows the commit: GIT_SHA when given, else Coolify's SOURCE_COMMIT (turn on
# "Include Source Commit in Build" for the app).
FROM node:22-alpine
WORKDIR /app
ARG GIT_SHA
ARG SOURCE_COMMIT=unknown
ENV NODE_ENV=production
ENV SAMEN_GIT_SHA=${GIT_SHA:-$SOURCE_COMMIT}
ENV HOST=0.0.0.0
ENV PORT=8793
ENV SAMEN_DB=/data/samen.db
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY migrations ./migrations
RUN mkdir -p /data && chown node:node /data
EXPOSE 8793
USER node
# node:sqlite still warns that it is experimental on Node 22; the warning is noise in the log.
CMD ["node", "--disable-warning=ExperimentalWarning", "src/index.ts"]
