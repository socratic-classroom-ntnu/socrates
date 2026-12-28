FROM node:22-slim
WORKDIR /app
# 用映像內建的 node 使用者（1000）執行；Vite 會寫 node_modules/.vite，所以 /app 要歸它。
# compose 掛進來的 src 只需要讀，與主機使用者的 UID 不同也沒關係。
RUN chown node:node /app
USER node
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci
COPY --chown=node:node . .
