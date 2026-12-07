/* =========================================================================
   Order | Режим социалки: вход модуля.
   Режим включается кнопкой с планетой в инструментах сцены (группа токенов), как бой включается
   в трекере. Пока он включён, поверх любой сцены идёт социалка: фазы суток, выбор персонажа,
   точки мест, случайные встречи из колоды НПС, сцена локации и тренировка.
   Карточки (окно мастера с иконкой удостоверения рядом с планетой): показ карты всем игрокам на весь экран,
   объёмные карты, сведения на зонах карты. При встрече карточка НПС открывается у всех по «Открыть всем».
   API для макросов: game.modules.get("order-social").api
   ========================================================================= */

import { NS } from "./data.js";
import * as ST from "./state.js";
import * as SYS from "./system.js";
import * as HUD from "./hud.js";
import * as CARDS from "./cards/store.js";
import * as CARDMAN from "./cards/manager.js";

Hooks.once("init", () => {
  ST.registerSettings();
  CARDS.registerSettings();
  game.settings.register(NS, "motion", {
    name: "ORDER_SOCIAL.Settings.Motion.Name", hint: "ORDER_SOCIAL.Settings.Motion.Hint",
    scope: "client", config: true, type: Boolean, default: true, onChange: () => HUD.refresh()
  });
});

/* Кнопка режима: переключатель с планетой в группе токенов, видит только мастер */
Hooks.on("getSceneControlButtons", (controls) => {
  if (!game.user?.isGM) return;
  const group = controls.tokens ?? controls.token;
  if (!group?.tools) return;
  group.tools.orderSocial = {
    name: "orderSocial", title: "ORDER_SOCIAL.Control.Toggle", icon: "fa-solid fa-earth-europe",
    order: Object.keys(group.tools).length, toggle: true, active: !!ST.state().active, visible: true,
    onChange: (event, active) => ST.request("toggle", { active })
  };
  /* Карточки: список карт, сведения на зонах, показ игрокам. Работает и без режима социалки. */
  group.tools.orderCards = {
    name: "orderCards", title: "ORDER_SOCIAL.Control.Cards", icon: "fa-solid fa-id-card",
    order: Object.keys(group.tools).length, button: true, visible: true,
    onChange: () => CARDMAN.open()
  };
});

Hooks.once("ready", async () => {
  await SYS.init();
  ST.listen();
  CARDS.listen();
  HUD.init();
  const mod = game.modules.get(NS);
  if (mod) mod.api = {
    state: ST.state,
    request: ST.request,
    toggle: (on) => ST.request("toggle", { active: on ?? !ST.state().active }),
    createCity: ST.createCity,
    points: ST.pointsOf,
    /* карточки: api.cards.show("andreas") покажет карту всем игрокам, api.cards.manage() откроет окно мастера */
    cards: {
      manage: CARDMAN.open, list: CARDS.cardList, get: CARDS.card,
      view: CARDS.open, show: CARDS.showToAll, closeAll: CARDS.closeForAll,
      addPack: CARDS.addPack, addImage: CARDS.addImage, scan: CARDS.scan,
      ofActor: CARDS.cardOfActor, link: CARDS.linkActor, facts: CARDS.facts, saveFact: CARDS.saveFact
    }
  };
});
