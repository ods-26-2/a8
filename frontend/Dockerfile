FROM node:22-alpine

WORKDIR /app

# Roda sem root. A pasta /app é do usuário node antes da instalação, porque o "expo start" grava
# nela (.expo e cache). O chown vem antes do npm ci para não duplicar o node_modules numa camada nova.
RUN chown node:node /app
USER node

COPY --chown=node:node package*.json ./

RUN npm ci

COPY --chown=node:node . .

EXPOSE 8081

CMD ["npx", "expo", "start", "--host", "lan"]