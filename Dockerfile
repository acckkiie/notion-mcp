ARG NODE_VERSION=22.11.0

# ---- build stage: compile TypeScript with the locked dependency tree ----
FROM node:${NODE_VERSION}-slim AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ---- runtime stage: production dependencies only ----
FROM node:${NODE_VERSION}-slim AS runtime

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY --from=build /app/build ./build
COPY config ./config

# Create log and workspace directories (node user: UID 1000)
RUN mkdir -p /app/log /workspace && \
    chown -R node:node /app/log /workspace

# Streamable HTTP listen address (published only through the ingress container)
ENV MCP_HOST=0.0.0.0 \
    MCP_PORT=8000

EXPOSE 8000

USER node

CMD ["node", "build/index.js"]
