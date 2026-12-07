import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { RpgEngine } from "./engine.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const engine = new RpgEngine({ inventory: { gold: 100 } });
await engine.loadScene("./scenes/inn");

const server = http.createServer(async (req, res) => {
  if (req.url === "/" || req.url === "/index.html") {
    const html = await fs.readFile(path.join(__dirname, "public/index.html"), "utf-8");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(html);
    return;
  }
  res.writeHead(404);
  res.end("Not Found");
});

const wss = new WebSocketServer({ server });

function broadcastState() {
  if (!engine.activeScene) return;
  const payload = JSON.stringify({
    type: "frame",
    sceneId: engine.activeScene.id,
    title: engine.activeScene.host.manifest.title,
    tree: engine.activeScene.host.tree.getTree(),
    shared: engine.getSharedSnapshot()
  });
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(payload);
    }
  }
}

wss.on("connection", (ws) => {
  broadcastState();

  ws.on("message", async (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === "event") {
      await engine.dispatchSceneEvent(msg.eventName, msg.payload);
      broadcastState();
    } else if (msg.type === "reset") {
      await engine.resetAll({ inventory: { gold: 100 } }, "./scenes/inn");
      broadcastState();
    }
  });
});

// 30 FPS 驱动场景闭包动画与帧推送
const FPS = 30;
setInterval(async () => {
  await engine.tick(1 / FPS);
  broadcastState();
}, 1000 / FPS);

server.listen(3000, () => {
  console.log("打开浏览器访问 http://localhost:3000");
});
