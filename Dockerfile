FROM node:24-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY public ./public
COPY server.js runtime.js storage.js arena.js players.js identity.js ./
ENV HOST=0.0.0.0 PORT=4173
EXPOSE 4173
USER node
HEALTHCHECK --interval=15s --retries=4 CMD node -e "fetch('http://127.0.0.1:4173/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node","server.js"]
