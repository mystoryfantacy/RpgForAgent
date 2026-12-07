export function createScene(host) {
  const persisted = host.storage.getSceneData(host.sceneId) ?? {};
  const state = {
    talkCount: persisted.talkCount ?? host.manifest.resources.initialData.talkCount,
    animTime: 0,
    lastMessage: "按 [E] 接取委托 / 买麦酒 / 前往迷雾森林"
  };

  function syncLocal() {
    host.storage.setSceneData(host.sceneId, {
      talkCount: state.talkCount
    });
  }

  function updateAnimation(dt) {
    state.animTime += dt;
    const y = Math.round(Math.sin(state.animTime * 4) * 3 * 100) / 100;
    host.tree.patchNode("barkeep.body", { y });
    host.tree.patchNode("barkeep.bubble", { text: state.lastMessage });
  }

  function handleInteract(payload) {
    state.talkCount += 1;
    const { inventory, quests } = host.shared;

    // 1. 接取或交付“森林草药”任务
    if (payload?.action === "quest_herb") {
      if (!quests.herb_hunt) {
        quests.herb_hunt = { status: "active", target: "moon_herb", count: 1 };
        state.lastMessage = "酒保委托：去森林采摘 1 株【月光草】回来！";
      } else if (quests.herb_hunt.status === "active" && (inventory.moon_herb ?? 0) >= 1) {
        inventory.moon_herb -= 1;
        inventory.gold = (inventory.gold ?? 0) + 50;
        quests.herb_hunt.status = "completed";
        state.lastMessage = "完成委托！交出月光草，获得 50 金币（当前金币：" + inventory.gold + "）";
      } else {
        state.lastMessage = `任务状态：${quests.herb_hunt.status}，背包月光草：${inventory.moon_herb ?? 0}`;
      }
    }
    // 2. 购买麦酒（读取并修改共享背包金币与物品）
    else if (payload?.action === "buy_ale") {
      if ((inventory.gold ?? 0) >= 20) {
        inventory.gold -= 20;
        inventory.ale = (inventory.ale ?? 0) + 1;
        state.lastMessage = `买下麦酒！金币：${inventory.gold}，麦酒：${inventory.ale}`;
      } else {
        state.lastMessage = `金币不足（当前金币：${inventory.gold ?? 0}）`;
      }
    }
    // 3. 切换至森林场景
    else if (payload?.action === "go_forest") {
      state.lastMessage = "推开旅馆后门，前往迷雾森林...";
      syncLocal();
      host.scene.goto("./scenes/forest", { from: host.sceneId });
      return;
    }
    // 4. 默认对话
    else {
      state.lastMessage = `酒保：第 ${state.talkCount} 次交谈 | 金币 ${inventory.gold ?? 0}`;
    }

    syncLocal();
  }

  function onMount(enterParams) {
    resetState();
    if (enterParams?.from === "forest_01") {
      state.lastMessage = `从迷雾森林归来！当前金币：${host.shared.inventory.gold ?? 0}`;
    }
    host.tree.patchNode("barkeep.bubble", { text: state.lastMessage });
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
