# Build the static SPA in a reproducible Node image.
FROM node:20-alpine AS build

WORKDIR /app
COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build

# Serve the static bundle with nginx. Cloud Run provides PORT at runtime;
# 8080 is the local/default value used by the template.
FROM nginx:alpine AS runtime

ENV PORT=8080
COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 8080
CMD ["nginx", "-g", "daemon off;"]
