FROM node:22-alpine

WORKDIR /app

COPY package*.json ./

RUN npm ci

COPY . .

EXPOSE 3000

# Roda sem root: o backend só lê os arquivos da imagem (não grava nada em /app)
USER node

CMD ["npm", "start"]