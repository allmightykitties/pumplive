FROM node:22-alpine

WORKDIR /app

# Copy application files
COPY package.json ./
COPY db.js tracker.js server.js ./
COPY public ./public

# Environment variables
ENV PORT=3000
ENV HOST=0.0.0.0
ENV DATABASE_PATH=/data/pump_tracker.db

# Expose port and persistent volume for SQLite DB
EXPOSE 3000
VOLUME ["/data"]

CMD ["node", "server.js"]
