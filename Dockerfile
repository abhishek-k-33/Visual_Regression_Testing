# ==============================================================================
# Visual Regression Testing & CI Tool - Standardized Container Environment
# Base Image: Microsoft Playwright Official Container (Chromium + Ubuntu Noble)
# Ensures 100% deterministic font kerning & sub-pixel rendering across macOS, Windows, Linux
# ==============================================================================

# Must match the exact "playwright" version in package.json / package-lock.json:
# each Playwright release only works with the browser builds bundled in its own image.
# tests/docker.test.js fails if they drift apart.
FROM mcr.microsoft.com/playwright:v1.64.1-noble

# Set working directory
WORKDIR /app

# Install standard Linux typography packages to guarantee cross-OS rendering consistency.
# Their versions are not pinned: Ubuntu removes superseded versions from noble-updates,
# so a pinned version would break the build later. Two builds on different days can
# therefore differ slightly; baselines should come from the same image the checks use
# (the published ghcr.io/abhishek-k-33/visual-ci:<version>, or the same local build).
RUN apt-get update && apt-get install -y --no-install-recommends \
    fonts-noto-color-emoji \
    fonts-liberation \
    fonts-dejavu-core \
    fonts-freefont-ttf \
    && rm -rf /var/lib/apt/lists/*

# Copy package manifests
COPY package.json package-lock.json ./

# Install runtime dependencies only. better-sqlite3 ships prebuilt N-API binaries,
# so no install scripts are needed (npm would otherwise try `node-gyp rebuild`,
# and this image has no compiler). The second line fails the build loudly if a
# dependency ever stops working without its install script.
RUN npm ci --omit=dev --ignore-scripts \
    && node -e "new (require('better-sqlite3'))(':memory:').prepare('select 1').get()"

# Copy application source code and configuration
COPY src/ ./src/
COPY visual.config.json ./

# Initialize storage directories
RUN mkdir -p /app/storage/baselines /app/storage/runs

# Environment defaults
ENV NODE_ENV=production
ENV PORT=4000
# Listen on all interfaces inside the container so the published port works
ENV HOST=0.0.0.0

# Expose Web Review Dashboard port
EXPOSE 4000

# Default action: start the Web Review Dashboard server
CMD ["node", "src/server/app.js"]
