FROM node:24-alpine
WORKDIR /app
COPY cloud.mjs health.mjs mcp.mjs metrics.mjs ./
USER node
CMD ["node", "cloud.mjs"]
