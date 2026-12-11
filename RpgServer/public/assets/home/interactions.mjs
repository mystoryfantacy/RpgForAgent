// 云栖小屋的触发器脚本。
// 场景 JSON 只声明 trgN -> fN，具体业务逻辑放在这里。
// 契约：fn(context, tile, agent, payload?)。

function feedback(context, tile, agent, text) {
  context.emit('feedback', {
    agentId: agent.id,
    pos: tile.pos,
    tileId: tile.id,
    text,
  });
  return { ok: true, tileId: tile.id, text };
}

function actionOf(payload) {
  return String((payload && payload.action) || 'inspect');
}

export default {
  async f0(context, tile, agent, payload = {}) {
    const action = actionOf(payload);
    if (action === 'sit') {
      context.world.setTileState(tile.id, 'seated');
      return feedback(context, tile, agent, `${agent.name}在餐桌旁坐下，桌上的速写稿被挪到一边。`);
    }
    return feedback(context, tile, agent, '餐桌上摊着手绘草图和两只杯子。');
  },

  async f1(context, tile, agent, payload = {}) {
    const action = actionOf(payload);
    if (action === 'take') {
      context.world.setTileNote(tile.id, `${agent.name}翻过置物架上的书和颜料盒。`);
      return feedback(context, tile, agent, '置物架上排着书、颜料盒和一盆小绿植。');
    }
    return feedback(context, tile, agent, '置物架的分层很清楚，适合找东西。');
  },

  async f2(context, tile, agent, payload = {}) {
    if (actionOf(payload) === 'open') {
      context.world.setTileState(tile.id, 'open');
      return feedback(context, tile, agent, '冰箱门被拉开，冷气混着一点牛奶味。');
    }
    return feedback(context, tile, agent, '冰箱门上贴着几张便签和超市优惠券。');
  },

  async f3(context, tile, agent) {
    context.world.setTileState(tile.id, 'used');
    return feedback(context, tile, agent, '龙头还在滴水，水槽里没有积碗。');
  },

  async f4(context, tile, agent) {
    context.world.setTileState(tile.id, 'used');
    return feedback(context, tile, agent, '灶台擦得很干净，旁边挂着两只锅。');
  },

  async f5(context, tile, agent, payload = {}) {
    if (actionOf(payload) === 'rest') {
      context.world.setTileState(tile.id, 'resting');
      return feedback(context, tile, agent, '床铺得很整齐，枕头边放着一本书。');
    }
    return feedback(context, tile, agent, '床单带着晒过太阳的味道。');
  },

  async f6(context, tile, agent) {
    context.world.setTileState(tile.id, 'used');
    return feedback(context, tile, agent, '书桌上摊着未完成的稿子和一支笔。');
  },

  async f7(context, tile, agent, payload = {}) {
    if (actionOf(payload) === 'open') {
      context.world.setTileState(tile.id, 'open');
      return feedback(context, tile, agent, '衣柜门半掩着，露出叠好的毛衣。');
    }
    return feedback(context, tile, agent, '衣柜里挂着几件常穿的外套。');
  },

  async f8(context, tile, agent) {
    context.world.setTileState(tile.id, 'used');
    return feedback(context, tile, agent, '马桶盖合着，旁边放着清洁刷。');
  },

  async f9(context, tile, agent) {
    context.world.setTileState(tile.id, 'used');
    return feedback(context, tile, agent, '镜子前的洗手池摆着两个漱口杯。');
  },

  async f10(context, tile, agent) {
    context.world.setTileState(tile.id, 'used');
    return feedback(context, tile, agent, '淋浴间的玻璃上蒙着一层水汽。');
  },
};
