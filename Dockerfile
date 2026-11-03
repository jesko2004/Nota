FROM node:24-slim

# 记忆靠 Git 保存，备份可能用 SSH 推送。
RUN apt-get update \
	&& apt-get install -y --no-install-recommends git ca-certificates openssh-client \
	&& rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
# 国内服务器可以换成镜像源，下载依赖快一些。
ARG NPM_REGISTRY=https://registry.npmjs.org
RUN npm ci --omit=dev --ignore-scripts --registry="$NPM_REGISTRY"
COPY src ./src
COPY defaults ./defaults

# 代码版本，/status 里显示，用来确认部署上去的是哪一版。
ARG APP_VERSION=
ENV PA_VERSION=$APP_VERSION \
	NODE_ENV=production \
	PA_DATA_DIR=/data \
	PA_WEB_HOST=0.0.0.0 \
	PA_WEB_PORT=8765 \
	PA_WEB_OPEN=0

RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8765

HEALTHCHECK --interval=1m --timeout=5s --start-period=30s \
	CMD node -e "fetch('http://127.0.0.1:8765/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

# 直接用 node 运行：退出信号直接到程序，来得及整理记忆。
CMD ["node", "src/web.ts"]
