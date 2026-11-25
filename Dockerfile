FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production TZ=Asia/Riyadh DB_FILE=/app/data/mawaeed.db
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src
# Keep /app/data on a persistent volume so appointments survive restarts
VOLUME ["/app/data"]
CMD ["node", "--no-warnings", "src/index.js"]
