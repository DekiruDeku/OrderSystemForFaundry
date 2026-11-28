/* Астральное (духовное) здоровье: оформление вне листа.
   Механика (предел, подмена Health, перенаправление урона) — в OrderActor (_prepareAstralHealth,
   _osRedirectAstralHealthUpdate). Здесь: полоса здоровья токена тускло-жёлтая, пока астрал активен. */

const ASTRAL_BAR = { empty: 0x3a3218, full: 0xb9a556 };

export function isActorAstral(actor) {
  return !!actor?.system?.AstralHealth?.active && ["Player", "NPC"].includes(actor?.type);
}

export function registerOrderAstralHealth() {
  const TokenCls = foundry.canvas?.placeables?.Token;
  const proto = TokenCls?.prototype;
  if (!proto || typeof proto._getBarColors !== "function" || proto._osAstralBarPatched) return;
  const original = proto._getBarColors;
  proto._getBarColors = function (index, data) {
    const colors = original.call(this, index, data);
    try {
      if (data?.attribute === "Health" && isActorAstral(this.actor)) {
        const Color = foundry.utils.Color;
        return { empty: Color.from(ASTRAL_BAR.empty), full: Color.from(ASTRAL_BAR.full) };
      }
    } catch (err) {
      console.warn("Order | astral bar colors", err);
    }
    return colors;
  };
  proto._osAstralBarPatched = true;
}
