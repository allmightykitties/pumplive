FROM node:22-alpine

WORKDIR /app

# Install dependencies and build minified/obfuscated production frontend (zero source maps)
COPY package.json package-lock.json ./
RUN npm ci

COPY db.js tracker.js server.js build.js gemini.js ./
COPY public ./public
RUN npm run build && npm prune --omit=dev

ENV NODE_ENV=production
ENV PORT=8080
ENV HOST=0.0.0.0
ENV DATABASE_PATH=/data/pump_tracker.db

EXPOSE 8080
EXPOSE 3000
VOLUME ["/data"]

CMD ["node", "server.js"]
