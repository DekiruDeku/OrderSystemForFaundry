/* «Академия»: вид мастера создания персонажа, мастера повышения ранга и листов класса и расы
   в дизайн-системе листа персонажа X и TokenHUD (фоновое движение, переходы между шагами, тихие звуки окон).
   Механика остаётся в OrderCharacterCreationWizard, OrderRankUpWizard, OrderClassSheet и OrderRaceSheet:
   здесь меняются только разметка, подача и звук. Если разметка не собралась, окно открывается в прежнем шаблоне.
   Выключается клиентской настройкой «Новый вид мастеров и кодексов» — тогда открываются прежние окна. */

import { patchCreationWizard } from "./creation.js";
import { patchRankUpWizard } from "./rankup.js";
import { registerCodexSheets, SHELL } from "./codex.js";
import { patchSfxToggle, ambienceChanged, AMBIENCE_SETTING } from "./sfx.js";

const SETTING = "enableAcademyUi";

Hooks.once("init", () => {
  game.settings.register("Order", SETTING, {
    name: "Новый вид мастеров и кодексов",
    hint: "Мастер создания персонажа, мастер повышения ранга и листы класса и расы в стиле листа персонажа. Выключите, чтобы вернуть прежний вид.",
    scope: "client",
    config: true,
    type: Boolean,
    default: true,
    requiresReload: true
  });
  game.settings.register("Order", AMBIENCE_SETTING, {
    name: "Громкость фона Академии",
    hint: "Тихий фон мастеров создания персонажа и повышения ранга: воздух зала и редкие мягкие ноты. 0 — без фона; звуки кнопок не меняются.",
    scope: "client",
    config: true,
    type: Number,
    range: { min: 0, max: 1, step: 0.05 },
    default: 0.5,
    onChange: () => ambienceChanged()
  });
  if (!game.settings.get("Order", SETTING)) return;

  // Order.js регистрирует листы раньше (этот файл идёт в system.json после него), поэтому кодексы становятся листами по умолчанию,
  // а прежние «OrderClassSheet» / «OrderRaceSheet» остаются в выборе листа (шапка → Sheet)
  const step = (label, fn) => {
    try { fn(); } catch (err) { console.error(`[Академия] ${label}: не подключено, остаётся прежний вид`, err); }
  };
  step("мастер создания", () => patchCreationWizard());
  step("мастер ранга", () => patchRankUpWizard());
  step("листы класса и расы", () => registerCodexSheets());
  step("кнопка звука", () => patchSfxToggle());

  const load = foundry.applications?.handlebars?.loadTemplates ?? globalThis.loadTemplates;
  load?.([SHELL]);
});
