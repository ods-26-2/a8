FROM node:22-alpine

WORKDIR /app

COPY package*.json ./

RUN npm ci

COPY . .

EXPOSE 3000

# Pasta das imagens (mosaicos) que o I7 envia. Criada aqui, com dono "node", ANTES do USER node:
# o volume nomeado "mosaicos" do compose nasce com o dono desta pasta (sem isto, seria do root
# e o backend não conseguiria gravar: EACCES)
RUN mkdir -p /app/mosaicos && chown node:node /app/mosaicos

# Roda sem root: o backend só lê os arquivos da imagem; grava apenas em /app/mosaicos
USER node

CMD ["npm", "start"]