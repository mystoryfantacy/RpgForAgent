import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

function instantiateNode(nodeDef, prefabs, parentPath = "") {
  const currentPath = parentPath ? `${parentPath}.${nodeDef.id}` : nodeDef.id;
  let base = { ...nodeDef };

  if (nodeDef.prefab && prefabs[nodeDef.prefab]) {
    const tpl = structuredClone(prefabs[nodeDef.prefab]);
    base = {
      ...tpl,
      ...nodeDef,
      children: (tpl.children ?? []).map((child) =>
        instantiateNode({ ...child, id: child.id }, prefabs, currentPath)
      )
    };
  } else if (Array.isArray(nodeDef.children)) {
    base.children = nodeDef.children.map((child) =>
      instantiateNode(child, prefabs, currentPath)
    );
  }

  return { path: currentPath, ...base };
}

function findAndPatch(node, targetPath, patch) {
  if (node.path === targetPath) {
    Object.assign(node, patch);
    return true;
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      if (findAndPatch(child, targetPath, patch)) return true;
    }
  }
  return false;
}

export class RpgEngine {
  constructor(initialShared = {}) {
    // 跨场景共享状态容器：引擎只提供载体，不内置背包/任务规则
    this.sharedState = {
      inventory: { gold: 100, ale: 0, ...(initialShared.inventory ?? {}) },
      quests: { ...(initialShared.quests ?? {}) }
    };
    this.sceneDataStore = new Map();
    this.activeScene = null;
    this.pendingGoto = null;
    this.isDispatching = false;
  }

  requestGoto(sceneDir, enterParams = {}) {
    this.pendingGoto = { sceneDir, enterParams };
    if (!this.isDispatching) {
      return this.flushGoto();
    }
  }

  async flushGoto() {
    while (this.pendingGoto) {
      const next = this.pendingGoto;
      this.pendingGoto = null;
      await this.loadScene(next.sceneDir, next.enterParams);
    }
  }

  async loadScene(sceneDir, enterParams = {}) {
    await this.unloadScene();

    const absDir = path.resolve(sceneDir);
    const manifestPath = path.join(absDir, "scene.json");
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf-8"));

    const prefabs = manifest.resources?.prefabs ?? {};
    const tree = instantiateNode(manifest.layout, prefabs);

    const host = {
      sceneId: manifest.id,
      manifest,
      shared: this.sharedState,
      scene: {
        goto: (targetDir, params) => {
          this.pendingGoto = { sceneDir: targetDir, enterParams: params };
        }
      },
      storage: {
        getSceneData: (id) => this.sceneDataStore.get(id),
        setSceneData: (id, data) => this.sceneDataStore.set(id, data)
      },
      tree: {
        getTree: () => tree,
        patchNode: (targetPath, patch) => findAndPatch(tree, targetPath, patch)
      }
    };

    const scriptUrl = pathToFileURL(path.join(absDir, manifest.script)).href;
    const mod = await import(scriptUrl);
    if (typeof mod.createScene !== "function") {
      throw new Error(`场景脚本 ${manifest.script} 必须导出 createScene(host)`);
    }

    const controller = mod.createScene(host);
    this.activeScene = { id: manifest.id, controller, host };

    this.isDispatching = true;
    try {
      controller.onMount?.(enterParams);
    } finally {
      this.isDispatching = false;
    }
    await this.flushGoto();
  }

  async tick(dtSeconds) {
    if (!this.activeScene) return;
    this.isDispatching = true;
    try {
      this.activeScene.controller.onTick?.(dtSeconds);
    } finally {
      this.isDispatching = false;
    }
    await this.flushGoto();
  }

  async dispatchSceneEvent(eventName, payload) {
    if (!this.activeScene) return;
    this.isDispatching = true;
    try {
      this.activeScene.controller.onEvent?.(eventName, payload);
    } finally {
      this.isDispatching = false;
    }
    await this.flushGoto();
  }

  async unloadScene() {
    if (!this.activeScene) return;
    this.activeScene.controller.onUnmount?.();
    this.activeScene = null;
  }

  getSharedSnapshot() {
    return structuredClone(this.sharedState);
  }

  // 清空指定场景的本地持久化数据
  resetSceneData(sceneId) {
    this.sceneDataStore.delete(sceneId);
  }

  // 重置全局共享状态、所有场景本地存储，并重新挂载场景（默认回到初始旅馆场景）
  async resetAll(initialShared = { inventory: { gold: 100, ale: 0 }, quests: {} }, startSceneDir = "./scenes/inn") {
    this.pendingGoto = null;
    this.sceneDataStore.clear();
    this.sharedState = {
      inventory: { gold: 100, ale: 0, ...(initialShared.inventory ?? {}) },
      quests: { ...(initialShared.quests ?? {}) }
    };

    if (this.activeScene) {
      this.activeScene.controller.onReset?.();
    }
    await this.loadScene(startSceneDir, { reset: true });
  }

}

// --- 多场景与共享状态运行演示 ---
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const engine = new RpgEngine({ inventory: { gold: 100 } });

  await engine.loadScene("./scenes/inn");
  await engine.dispatchSceneEvent("interact", { action: "quest_herb" });
  await engine.dispatchSceneEvent("interact", { action: "buy_ale" });
  console.log("1. 旅馆接任务并买酒后共享状态:", engine.getSharedSnapshot());

  // 切换到森林场景
  await engine.dispatchSceneEvent("interact", { action: "go_forest" });
  console.log("2. 当前场景 ID:", engine.activeScene.id);

  // 在森林采集月光草
  await engine.dispatchSceneEvent("interact", { action: "pick_herb" });
  await engine.tick(0.2);
  console.log("3. 森林采集后共享背包:", engine.getSharedSnapshot().inventory);

  // 切回旅馆交付任务
  await engine.dispatchSceneEvent("interact", { action: "go_inn" });
  await engine.dispatchSceneEvent("interact", { action: "quest_herb" });
  console.log("4. 回旅馆交任务后最终共享状态:", engine.getSharedSnapshot());
}



