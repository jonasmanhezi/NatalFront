FROM node:22-slim
ENV NODE_ENV=production DATA_DIR=/data HOST=0.0.0.0
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server server
COPY public public
RUN mkdir /data && chown node /data
VOLUME /data
USER node
EXPOSE 4000
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
