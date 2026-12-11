# Agent Wallet MCP server over HTTP. Built from the bundle `just -f mcp/Justfile
# docker-build` assembles in mcp/.deploy (the server, and the SDK with the
# blueprint and the Settings already inside: no Aiken needed here).
FROM node:22-slim

WORKDIR /app
COPY package.json ./
COPY vendor ./vendor
RUN npm install --omit=dev --no-fund --no-audit --loglevel=error
COPY dist ./dist

# The agent's key, its chosen wallet and the access token live in /data:
# mount a volume there or they are lost with the container.
RUN mkdir -p /data && chown node:node /data
VOLUME /data
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 AGENT_WALLET_MCP_HOME=/data
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/http-main.js"]
