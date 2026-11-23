FROM node:22-alpine

WORKDIR /app

# Copy application files
COPY package.json ./
COPY db.js tracker.js server.js ./
COPY public ./public

# Environment variables (Fly.io standard is port 8080)
ENV PORT=8080
ENV HOST=0.0.0.0
ENV DATABASE_PATH=/data/pump_tracker.db

# Expose ports
EXPOSE 8080
EXPOSE 3000
VOLUME ["/data"]

CMD ["node", "server.js"]
