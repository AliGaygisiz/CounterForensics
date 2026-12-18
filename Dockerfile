FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

ARG VITE_UMAMI_URL=""
ARG VITE_UMAMI_ID=""
ENV VITE_UMAMI_URL=$VITE_UMAMI_URL
ENV VITE_UMAMI_ID=$VITE_UMAMI_ID

RUN npm run build

FROM nginx:alpine

COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
