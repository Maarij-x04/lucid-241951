FROM node:22-bookworm-slim AS build
WORKDIR /opt/lucid
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm test && npm prune --omit=dev

FROM node:22-bookworm-slim
WORKDIR /opt/lucid
COPY --from=build /opt/lucid/node_modules node_modules
COPY --from=build /opt/lucid/dist dist
COPY --from=build /opt/lucid/public public
COPY data data
COPY scripts scripts
ENV HOST=0.0.0.0
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=4s --retries=6 CMD ["node","-e","fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1))"]
CMD ["node","dist/main.js"]
