FROM node:22-slim
RUN npm install -g @anthropic-ai/claude-code && npm cache clean --force \
 && useradd -m -u 1500 zentrale \
 && mkdir -p /home/zentrale/.claude && chown zentrale:zentrale /home/zentrale/.claude
WORKDIR /app
COPY package.json /app/package.json
RUN npm install --omit=dev && npm cache clean --force
COPY --chown=zentrale:zentrale . /app
USER zentrale
ENV HOST=0.0.0.0 PORT=4321 TZ=Europe/Vienna
EXPOSE 4321
CMD ["node", "server.js"]
