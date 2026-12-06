# --- Stage 1: Build ---
FROM node:22-slim AS builder

WORKDIR /app

# Copy package manifests and install devDependencies for TypeScript compilation
COPY package.json package-lock.json ./
RUN npm ci

# Copy source and build server + browser client assets
COPY . .
RUN npm run build

# --- Stage 2: Production ---
FROM node:22-slim

WORKDIR /app
RUN chown node:node /app

# Run as non-root user
USER node

# Copy only compiled server and client assets (zero node_modules, zero package.json)
COPY --chown=node:node --from=builder /app/dist ./dist

EXPOSE 8080

# Node 22 auto-detects ESM in compiled .js files without package.json
CMD ["node", "dist/server/index.js"]
