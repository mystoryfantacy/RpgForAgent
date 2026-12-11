// scenes/home_01/interactions.js
// 约定签名：fn(context, tile, agent, payload?)
export default {
  // 示例1：用锈蚀钥匙打开上锁的门/柜，并修改场景状态
  async func1(context, tile, agent, payload = {}) {
    const hasKey = context.agents.hasItem(agent.id, "itm_rusty_key");
    if (!hasKey) {
      context.emit("feedback", {
        agentId: agent.id,
        pos: tile.pos,
        text: "门锁锈住了，需要一把钥匙。"
      });
      return { ok: false, reason: "missing_key" };
    }

    // 通过 context 修改权威状态（自动更新 tile 运行时状态、物品归属与版本号 seq）
    context.world.setTileState(tile.id, "unlocked");
    context.world.setTileAttr(tile.id, "cln", false);
    context.agents.consumeItem(agent.id, "itm_rusty_key");

    // 也可查询或影响其他 tile / 场景其他 agent
    const chair = context.world.getTileById("tl_chair_bloody");
    if (chair) {
      context.world.setTileNote(chair.id, "钥匙孔旁留有擦拭痕迹");
    }

    context.emit("anim", {
      type: "unlock_door",
      targetTileId: tile.id,
      pos: tile.pos,
      actorId: agent.id
    });

    return { ok: true };
  },

  // 示例2：检查带血椅子，根据 Agent 感知等级返回不同线索
  async func2(context, tile, agent) {
    const detail = agent.plv >= 3
      ? "椅面血迹已干涸，边缘有拖拽划痕。"
      : "椅子看起来有些旧，颜色偏暗。";

    context.emit("clue", {
      agentId: agent.id,
      pos: tile.pos,
      text: detail
    });

    return { ok: true, detail };
  }
};
