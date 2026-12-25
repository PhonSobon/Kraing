# Next.js web app of the Kraing.
#   docker build -t kraing-frontend --build-arg API_URL=http://backend:5100 frontend
# API_URL and HANDWRITING_URL (where the other two parts are) are fixed at build time: Next.js writes the rewrites into the build.
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-alpine AS build
WORKDIR /app
ARG API_URL=http://backend:5100
ARG HANDWRITING_URL=http://handwriting:5200
ENV API_URL=${API_URL} \
    HANDWRITING_URL=${HANDWRITING_URL} \
    NEXT_OUTPUT=standalone \
    NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
USER node
EXPOSE 3000
CMD ["node", "server.js"]
