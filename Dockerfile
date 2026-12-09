# Holy AI: no npm dependencies, so the image is Node plus unzip (it reads the books' EPUBs).
# Mount Quiet Time's content at /content and a lasting volume at /data (indexes and books/).
FROM node:26-slim
RUN apt-get update && apt-get install -y --no-install-recommends unzip && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json ./
COPY src src
COPY prompts prompts
ENV HOST=0.0.0.0 PORT=8790 QT_CONTENT=/content DATA_DIR=/data NODE_ENV=production
EXPOSE 8790
HEALTHCHECK --interval=30s --timeout=5s --start-period=10m \
  CMD node -e "fetch('http://127.0.0.1:8790/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
USER node
CMD ["node", "src/main.ts"]
