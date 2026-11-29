FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY data ./data
RUN mkdir -p /app/var && chown node:node /app/var
USER node
ENV HOST=0.0.0.0 PORT=3000 DB_FILE=/app/var/draft.sqlite
EXPOSE 3000
VOLUME ["/app/var"]
CMD ["node", "src/server.js"]
