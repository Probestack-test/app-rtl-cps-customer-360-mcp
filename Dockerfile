FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json .npmrc* ./
RUN npm install
COPY . .
RUN npm run build
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package*.json /app/.npmrc* ./
RUN npm install --omit=dev
COPY --from=build /app/dist ./dist
COPY --from=build /app/inspector ./inspector
EXPOSE 8080
CMD ["node","dist/http.js"]
