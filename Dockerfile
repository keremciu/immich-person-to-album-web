FROM node:lts-alpine AS builder

USER node
WORKDIR /app
COPY --chown=node:node app/ ./

RUN npm ci \
    && npx tsc

FROM node:lts-alpine AS runner

RUN mkdir -p /data && chown node:node /data && chmod 700 /data
USER node
WORKDIR /app
COPY --from=builder --chown=node:node app/ ./

RUN npm ci --omit=dev

ARG PACKAGE_VERSION
ENV APP_VERSION=${PACKAGE_VERSION}
ENV NODE_ENV=production
EXPOSE 3000

CMD ["node", "dist/index.js" ]
