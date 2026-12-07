export function createScene(host) {
  const persisted = host.storage.getSceneData(host.sceneId) ?? {};
  const state = {
    pickedCount: persisted.pickedCount ?? host.manifest.resources.initialData.pickedCount,
    animTime: 0,
    statusText: "森林中：可采集【月光草】或返回旅馆"
  };

  function syncLocal() {
    host.storage.setSceneData(host.sceneId, {
      pickedCount: state.pickedCount
    });
  }

  function updateAnimation(dt) {
    state.animTime += dt;
    const scale = 1 + Math.sin(state.animTime * 3) * 0.05;
    host.tree.patchNode("herb_spot.sprite", { scale: Math.round(scale * 100) / 100 });
    host.tree.patchNode("herb_spot.label", { text: state.statusText });
  }

  function handleInteract(payload) {
    const { inventory, quests } = host.shared;

    if (payload?.action === "pick_herb") {
      state.pickedCount += 1;
      inventory.moon_herb = (inventory.moon_herb ?? 0) + 1;
      const questTip = quests.herb_hunt?.status === "active" ? "（任务物品已集齐，可回旅馆交差）" : "";
      state.statusText = `采集了【月光草】！背包数量：${inventory.moon_herb}${questTip}`;
      syncLocal();
    } else if (payload?.action === "go_inn") {
      syncLocal();
      host.scene.goto("./scenes/inn", { from: host.sceneId });
    }
  }

  function onMount() {
    resetState();
    const questActive = host.shared.quests.herb_hunt?.status === "active";
    state.statusText = questActive
      ? "委托进行中：采集【月光草】后可返回旅馆"
      : "森林微风吹过，可采集【月光草】或返回旅馆";
    host.tree.patchNode("herb_spot.label", { text: state.statusText });
  }

  function onTick(dt) {
    updateAnimation(dt);
  }

  function onEvent(eventName, payload) {
    if (eventName === "interact") {
      handleInteract(payload);
    }
  }

  function onUnmount() {
    syncLocal();
  }

  function resetState() {
    state.talkCount = host.manifest.resources.initialData.talkCount;
    state.animTime = 0;
    state.lastMessage = "按 [E] 接取委托 / 买麦酒 / 前往迷雾森林";
    syncLocal();
    host.tree.patchNode("barkeep.bubble", { text: state.lastMessage });
  }

  return {
    onMount,
    onTick,
    onEvent,
    onUnmount,
    getSnapshot: () => ({
      sceneId: host.sceneId,
      state: { ...state },
      shared: structuredClone(host.shared),
      layout: host.tree.getTree()
    })
  };
}
